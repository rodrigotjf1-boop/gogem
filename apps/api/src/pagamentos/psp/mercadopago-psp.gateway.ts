import {
  CriarPixInput,
  ehPassageiro,
  PixChargeCreated,
  PixStatus,
  PspGateway,
  PspRecusouError,
  PspSemRespostaError,
  RefundResult,
  situacaoDoEstorno,
  type SituacaoDoEstorno,
} from './psp-gateway';

const BASE = 'https://api.mercadopago.com';

/**
 * Prazos de cada chamada ao Mercado Pago. O totem espera 15 s pela criação e 12 s pela consulta:
 * aqui tem de ser menos, para a resposta (ou o motivo) chegar a ele.
 */
const PRAZO_CRIAR_MS = 10_000;
const PRAZO_CONSULTA_MS = 8_000;
const PRAZO_ESTORNO_MS = 15_000;

/**
 * Validade do QR Code no Mercado Pago. Sem `date_of_expiration` ele vale 24 HORAS: o totem espera
 * 5 minutos, desiste, e o QR continuava recebendo o dia inteiro. O mínimo que o Mercado Pago
 * garante é 30 minutos; o prazo curto quem cumpre é o cancelamento (`cancelarPix`), feito quando o
 * totem desiste.
 * Doc: https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/integration-configuration/integrate-pix
 */
export const VALIDADE_DO_PIX_MS = 35 * 60_000;

/** O Mercado Pago pede ISO 8601 COM o deslocamento do fuso (não aceita `Z`). */
export function dataParaOMercadoPago(d: Date): string {
  return d.toISOString().replace('Z', '+00:00');
}

/**
 * PSP Mercado Pago (F8). PIX por QR dinâmico. O access token (credencial) fica
 * no backend (env `MERCADOPAGO_ACCESS_TOKEN`) — o app nunca o vê. Idempotência
 * no MP pela `X-Idempotency-Key` = orderId.
 *
 * Docs: POST /v1/payments (payment_method_id=pix) devolve
 * point_of_interaction.transaction_data.{qr_code, qr_code_base64}. Status por
 * GET /v1/payments/:id. Webhook manda { type:'payment', data:{ id } }.
 */
export class MercadoPagoPspGateway implements PspGateway {
  readonly nome = 'mercadopago';

  constructor(
    private readonly accessToken: string,
    private readonly agoraMs: () => number = () => Date.now(),
  ) {}

  async criarPix(input: CriarPixInput): Promise<PixChargeCreated> {
    const corpo: Record<string, unknown> = {
      transaction_amount: Number((input.amountCents / 100).toFixed(2)),
      description: input.descricao ?? 'Pedido totem GoGeM',
      payment_method_id: 'pix',
      // Liga o pagamento ao pedido no painel do Mercado Pago (quem procura um estorno acha por aqui).
      external_reference: input.orderId,
      date_of_expiration: dataParaOMercadoPago(
        new Date(this.agoraMs() + VALIDADE_DO_PIX_MS),
      ),
      payer: {
        email: 'cliente-totem@gogem.com.br',
        first_name: 'Cliente',
        ...(input.cpfCnpj
          ? {
              identification: {
                type: input.cpfCnpj.length > 11 ? 'CNPJ' : 'CPF',
                number: input.cpfCnpj,
              },
            }
          : {}),
      },
    };
    let res = await this.postarPix(corpo, input.orderId);
    // Se ele recusar a data, cria sem ela (vale 24 h): não se perde a venda por isso, e a cobrança
    // é cancelada do mesmo jeito quando o totem desiste. Outra chave: a primeira ficou com a recusa.
    if (res.status === 400) {
      const semData = { ...corpo };
      delete semData.date_of_expiration;
      res = await this.postarPix(semData, `${input.orderId}-24h`);
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Mercado Pago ${res.status}: ${txt}`);
    }
    const b = (await res.json()) as any;
    const tx = b?.point_of_interaction?.transaction_data ?? {};
    const copiaECola = tx.qr_code as string | undefined;
    if (!copiaECola) {
      throw new Error('Mercado Pago não devolveu o QR (qr_code ausente).');
    }
    const base64 = tx.qr_code_base64 as string | undefined;
    return {
      pspRef: String(b.id),
      copiaECola,
      qrImage: base64 ? `data:image/png;base64,${base64}` : null,
      expiresAt: b.date_of_expiration ? new Date(b.date_of_expiration) : null,
    };
  }

  private postarPix(
    corpo: Record<string, unknown>,
    chave: string,
  ): Promise<Response> {
    return fetch(`${BASE}/v1/payments`, {
      method: 'POST',
      headers: { ...this._headers(), 'X-Idempotency-Key': chave },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(PRAZO_CRIAR_MS),
    });
  }

  async consultar(pspRef: string): Promise<PixStatus> {
    const b = await this.lerPagamento(pspRef);
    return this._mapStatus(String(b?.status), String(b?.status_detail ?? ''));
  }

  /**
   * `PUT /v1/payments/:id` com `status: cancelled` — só vale para cobrança `pending`/`in_process`.
   * Recusado (o cliente pagou no mesmo instante, ou já estava cancelada), a consulta diz como ficou.
   * Doc: https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/payment-management/cancellations-and-refunds
   */
  async cancelarPix(pspRef: string): Promise<PixStatus> {
    try {
      const res = await fetch(`${BASE}/v1/payments/${pspRef}`, {
        method: 'PUT',
        headers: this._headers(),
        body: JSON.stringify({ status: 'cancelled' }),
        signal: AbortSignal.timeout(PRAZO_CONSULTA_MS),
      });
      if (res.ok) {
        const b = (await res.json().catch(() => null)) as any;
        if (b?.status) {
          return this._mapStatus(
            String(b.status),
            String(b.status_detail ?? ''),
          );
        }
      }
    } catch {
      /* sem resposta: a consulta abaixo decide */
    }
    return this.consultar(pspRef);
  }

  /**
   * Estorno TOTAL (POST /v1/payments/:id/refunds sem `amount`). Vale para cartão
   * (Point) e PIX — o `paymentId` é sempre o id do pagamento em /v1/payments do
   * MP. `X-Idempotency-Key` evita estorno duplicado.
   *
   * `X-Render-In-Process-Refunds`: o estorno que o Mercado Pago ainda processa (PIX em
   * contingência do Banco Central) volta como `in_process`, com o id para acompanhar — sem o
   * cabeçalho ele responde 400, e o GoGeM dizia que o estorno tinha falhado.
   * Doc: https://www.mercadopago.com.br/developers/en/docs/checkout-api-payments/payment-management/cancellations-and-refunds/refund-pix
   */
  async reembolsar(
    paymentId: string,
    idempotencyKey?: string,
  ): Promise<RefundResult> {
    let res: Response;
    try {
      res = await fetch(`${BASE}/v1/payments/${paymentId}/refunds`, {
        method: 'POST',
        headers: {
          ...this._headers(),
          'X-Render-In-Process-Refunds': 'true',
          ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
        },
        body: JSON.stringify({}), // sem amount = estorno TOTAL
        signal: AbortSignal.timeout(PRAZO_ESTORNO_MS),
      });
    } catch (e) {
      // Pode ter chegado lá: repetir com a MESMA chave não estorna em dobro.
      throw new PspSemRespostaError(
        `Mercado Pago não respondeu ao pedido de estorno: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      const mensagem = `Mercado Pago refund ${res.status}: ${txt}`;
      throw ehPassageiro(res.status)
        ? new PspSemRespostaError(mensagem)
        : new PspRecusouError(res.status, mensagem);
    }
    const b = (await res.json()) as { id?: string | number; status?: string };
    return {
      refundId: b.id != null ? String(b.id) : '',
      status: String(b.status ?? 'approved'),
    };
  }

  /**
   * O pagamento é a fonte de quanto voltou ao cliente (`transaction_amount_refunded`); enquanto ele
   * não mostra, vale a situação do próprio estorno (`GET /v1/payments/:id/refunds/:refund_id`).
   */
  async consultarEstorno(
    paymentId: string,
    refundId?: string | null,
  ): Promise<SituacaoDoEstorno> {
    const b = await this.lerPagamento(paymentId);
    const total = Number(b?.transaction_amount);
    const devolvido = Number(b?.transaction_amount_refunded) || 0;
    if (
      String(b?.status) === 'refunded' ||
      (total > 0 && devolvido >= total - 0.005)
    ) {
      return 'feito';
    }
    if (!refundId) return 'processando';
    const r = await this.ler(
      `/v1/payments/${encodeURIComponent(paymentId)}/refunds/${encodeURIComponent(refundId)}`,
      'o estorno',
    );
    // Sem a situação escrita não se afirma que o dinheiro voltou.
    return r?.status ? situacaoDoEstorno(String(r.status)) : 'processando';
  }

  parseWebhook(
    body: unknown,
    query: Record<string, unknown>,
  ): { pspRef: string } | null {
    return parseMercadoPagoWebhook(body, query);
  }

  _headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.accessToken}`,
      'Content-Type': 'application/json',
    };
  }

  private lerPagamento(id: string): Promise<any> {
    return this.ler(`/v1/payments/${encodeURIComponent(id)}`, 'o pagamento');
  }

  /** GET que ou devolve o corpo, ou lança `PspSemRespostaError` — nunca inventa uma situação. */
  private async ler(caminho: string, oQue: string): Promise<any> {
    let res: Response;
    try {
      res = await fetch(`${BASE}${caminho}`, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal: AbortSignal.timeout(PRAZO_CONSULTA_MS),
      });
    } catch (e) {
      throw new PspSemRespostaError(
        `Mercado Pago não respondeu ao consultar ${oQue}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (!res.ok) {
      throw new PspSemRespostaError(
        `Mercado Pago respondeu ${res.status} ao consultar ${oQue}.`,
      );
    }
    try {
      return await res.json();
    } catch {
      throw new PspSemRespostaError(
        `A resposta do Mercado Pago sobre ${oQue} chegou incompleta.`,
      );
    }
  }

  _mapStatus(status: string, detail: string): PixStatus {
    switch (status) {
      case 'approved':
        return 'approved';
      case 'pending':
      case 'in_process':
      case 'authorized':
        return 'pending';
      case 'cancelled':
        return detail.includes('expired') ? 'expired' : 'cancelled';
      case 'rejected':
        return 'error';
      // O dinheiro voltou ao cliente (estorno pelo painel do Mercado Pago ou contestação):
      // não há venda a fazer com ele. Antes caía no "pendente" e ficava aberto para sempre.
      case 'refunded':
      case 'charged_back':
        return 'refunded';
      default:
        return 'pending';
    }
  }
}

/**
 * Extrai do webhook do Mercado Pago o id do pagamento a re-consultar. Não usa
 * credencial (só lê o corpo/query), então o handler acha a cobrança pelo pspRef
 * ANTES de resolver o gateway do tenant. Formato novo `{type:'payment',
 * data:{id}}` ou legado `?type=payment&data.id=`.
 */
export function parseMercadoPagoWebhook(
  body: unknown,
  query: Record<string, unknown>,
): { pspRef: string } | null {
  const b = (body ?? {}) as any;
  const tipo = b.type ?? b.topic ?? query['type'] ?? query['topic'];
  if (tipo && String(tipo) !== 'payment') return null;
  const id = b?.data?.id ?? query['data.id'] ?? query['id'] ?? b?.resource;
  if (!id) return null;
  return { pspRef: String(id) };
}
