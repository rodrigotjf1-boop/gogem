const BASE = 'https://api.mercadopago.com';

/** Status normalizado da cobrança no Point (agnóstico do wire do MP). */
export type PointStatus = 'pending' | 'approved' | 'cancelled' | 'error';

/**
 * Forma REAL do pagamento a partir do `payment_type_id` do MP — o cliente
 * escolhe crédito/débito/voucher na maquininha, então só sabemos depois de
 * aprovado. Serve pra relatório de taxas (crédito ≠ débito ≠ voucher).
 * ⚠️ VR/VA (Alelo/Sodexo/…) costumam vir como `debit_card`; distinguir a
 * bandeira exige o `payment_method_id` (coluna futura) — aqui fica 'debito'.
 */
export function normalizarTipoPagamento(paymentTypeId?: string): string {
  switch ((paymentTypeId ?? '').toLowerCase()) {
    case 'credit_card':
      return 'credito';
    case 'debit_card':
      return 'debito';
    case 'prepaid_card':
      return 'pre-pago';
    case 'voucher':
    case 'voucher_card': // nome na Orders API (payment_method.type)
    case 'ticket':
    case 'account_money':
      return 'voucher';
    default:
      return paymentTypeId ? String(paymentTypeId) : 'outro';
  }
}

/** Marcas de vale-refeição/alimentação (o cartão vem como debit_card no MP). */
const MARCAS_VOUCHER = [
  'alelo',
  'sodexo',
  'ticket',
  'refeic',
  'aliment',
  'vale',
  'greencard',
  'planvale',
  'vr',
  'ben',
];

/** `payment_method_id` do MP indica vale-refeição? (ex.: 'alelo', 'vr'). */
export function ehBandeiraVoucher(bandeira?: string): boolean {
  const b = (bandeira ?? '').toLowerCase();
  if (!b) return false;
  if (b === 'vr' || b === 'ben') return true; // exatos (evita casar 'verve' etc.)
  return MARCAS_VOUCHER.some((m) => m.length > 2 && b.includes(m));
}

/**
 * Classifica a forma real: `tipo` (credito|debito|voucher|…) + `bandeira`
 * (payment_method_id, ex.: visa|master|elo|alelo). Se o MP marcou a compra como
 * cartão mas a bandeira é de vale, reclassifica como 'voucher' (VR/Alelo vêm
 * como debit_card).
 */
export function classificarPagamento(
  paymentTypeId?: string,
  paymentMethodId?: string,
): { tipo: string; bandeira: string | null } {
  const bandeira = paymentMethodId
    ? String(paymentMethodId).toLowerCase()
    : null;
  let tipo = normalizarTipoPagamento(paymentTypeId);
  if (tipo !== 'voucher' && ehBandeiraVoucher(bandeira ?? undefined)) {
    tipo = 'voucher';
  }
  return { tipo, bandeira };
}

export interface CriarPointInput {
  amountCents: number;
  orderId: string;
  /** 'credit' | 'debit'. */
  tipo: string;
}

export interface PointIntentCriado {
  intentId: string;
  state: string;
}

/**
 * Gateway do Mercado Pago Point Smart em **modo PDV** (Payment Intents API).
 * O totem cria uma intent para o `deviceId` da loja → a maquininha acende e pede
 * o cartão → o resultado volta por webhook + polling. Reusa o access token do MP
 * (mesmo do PIX). Credencial só no backend.
 *
 * ⚠️ O MP está migrando payment-intents → Orders API. TODO o formato do fio
 * (endpoints/campos/estados) está ISOLADO aqui — migrar depois é trocar só este
 * arquivo, sem tocar no provider/tela.
 */
export class MercadoPagoPointGateway {
  constructor(
    private readonly accessToken: string,
    public readonly deviceId: string,
  ) {}

  /** Garante o device em modo PDV (integrado) — idempotente. */
  async garantirModoPdv(): Promise<void> {
    const res = await fetch(
      `${BASE}/point/integration-api/devices/${this.deviceId}`,
      {
        method: 'PATCH',
        headers: this._headers(),
        body: JSON.stringify({ operating_mode: 'PDV' }),
      },
    );
    if (!res.ok && res.status !== 409) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Point operating_mode ${res.status}: ${txt}`);
    }
  }

  async criarIntent(input: CriarPointInput): Promise<PointIntentCriado> {
    // NÃO forçamos `payment.type`: a maquininha pergunta crédito/débito/voucher
    // na tela dela. Forçar o tipo depende de o adquirente da conta habilitar
    // cada um — débito vinha recusado com "payment.type does not match
    // credit_card". Sem forçar, funciona pra qualquer configuração de conta.
    // (input.tipo segue guardado no PointPayment, só p/ relatório.)
    const res = await fetch(
      `${BASE}/point/integration-api/devices/${this.deviceId}/payment-intents`,
      {
        method: 'POST',
        headers: { ...this._headers(), 'X-Idempotency-Key': input.orderId },
        body: JSON.stringify({
          amount: input.amountCents, // Point API usa CENTAVOS (int)
          additional_info: {
            external_reference: input.orderId,
            print_on_terminal: true,
          },
        }),
      },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Point payment-intent ${res.status}: ${txt}`);
    }
    const b = (await res.json()) as { id?: string; state?: string };
    if (!b.id) throw new Error('Point não devolveu o id da intent.');
    return { intentId: String(b.id), state: String(b.state ?? 'OPEN') };
  }

  /** Status atual da intent (normalizado). */
  async consultar(
    intentId: string,
  ): Promise<{ status: PointStatus; paymentId?: string }> {
    const res = await fetch(
      `${BASE}/point/integration-api/payment-intents/${intentId}`,
      { headers: this._headers() },
    );
    if (!res.ok) return { status: 'error' };
    const b = (await res.json()) as {
      state?: string;
      payment?: { id?: string; status?: string };
    };
    return {
      status: this._mapState(b.state ?? '', b.payment?.status),
      paymentId: b.payment?.id ? String(b.payment.id) : undefined,
    };
  }

  /**
   * Detalhe do pagamento aprovado (GET /v1/payments/:id) — só pra descobrir a
   * forma REAL escolhida na maquininha. Chamado UMA vez, na virada pra aprovado.
   */
  async consultarPagamento(
    paymentId: string,
  ): Promise<{ tipo: string; bandeira: string | null }> {
    const res = await fetch(`${BASE}/v1/payments/${paymentId}`, {
      headers: this._headers(),
    });
    if (!res.ok) throw new Error(`Point payment ${res.status}`);
    const b = (await res.json()) as {
      payment_type_id?: string;
      payment_method_id?: string;
    };
    return classificarPagamento(b.payment_type_id, b.payment_method_id);
  }

  /** Cancela a intent (só enquanto não finalizada). */
  async cancelar(intentId: string): Promise<void> {
    await fetch(
      `${BASE}/point/integration-api/devices/${this.deviceId}/payment-intents/${intentId}`,
      { method: 'DELETE', headers: this._headers() },
    ).catch(() => undefined);
  }

  _headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.accessToken}`,
      'Content-Type': 'application/json',
    };
  }

  _mapState(state: string, paymentStatus?: string): PointStatus {
    switch (state.toUpperCase()) {
      case 'FINISHED':
        // Finalizada: o desfecho está no pagamento vinculado (quando presente).
        if (paymentStatus) {
          return paymentStatus === 'approved' ? 'approved' : 'error';
        }
        return 'approved';
      case 'CANCELED':
      case 'ABANDONED':
        return 'cancelled';
      case 'ERROR':
        return 'error';
      default: // OPEN | ON_TERMINAL | PROCESSING | …
        return 'pending';
    }
  }
}

/** Uma maquininha Point da conta (para o admin escolher o device_id). */
export interface PointDevice {
  id: string;
  posId?: number;
  operatingMode?: string;
}

/**
 * Lista as maquininhas Point da conta (GET /point/integration-api/devices) — só
 * precisa do access token (sem device_id), então serve pro admin descobrir o
 * device_id antes de salvá-lo. Não expõe credencial.
 */
export async function listarPointDevices(
  accessToken: string,
): Promise<PointDevice[]> {
  const res = await fetch(`${BASE}/point/integration-api/devices`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Point devices ${res.status}: ${txt}`);
  }
  const b = (await res.json()) as { devices?: any[] };
  return (b.devices ?? []).map((d) => ({
    id: String(d.id),
    posId: typeof d.pos_id === 'number' ? d.pos_id : undefined,
    operatingMode: d.operating_mode ? String(d.operating_mode) : undefined,
  }));
}

/**
 * Extrai o id da payment intent do webhook do Point (`point_integration_wh`).
 * Sem credencial (só lê o corpo/query), então o handler acha a cobrança antes de
 * resolver o gateway do tenant.
 */
export function parsePointWebhook(
  body: unknown,
  query: Record<string, unknown>,
): { intentId: string } | null {
  const b = (body ?? {}) as Record<string, any>;
  const tipo = b.topic ?? b.type ?? query['topic'] ?? query['type'];
  if (tipo && !String(tipo).includes('point')) return null;
  const id =
    b?.data?.id ?? b?.id ?? query['data.id'] ?? query['id'] ?? b?.resource;
  if (!id) return null;
  return { intentId: String(id) };
}

// ─── Orders API (a nova, que substitui a Payment Intents) ────────────────────
// Doc: https://www.mercadopago.com.br/developers/pt/docs/mp-point/payment-processing
// Na Orders API a order "é enviada automaticamente ao terminal Point indicado"
// (modo PDV) — o "Atualizar" da maquininha fica só de reserva. Por enquanto SÓ a
// cobrança de TESTE do admin usa este caminho; o totem segue na Payment Intents
// (acima) até o teste em campo confirmar.

/** Erro devolvido pela Orders API, com o código do MP (ex.: `already_queued_order_for_terminal`). */
export class ErroOrdersPoint extends Error {
  constructor(
    readonly status: number,
    readonly codigo: string | null,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = 'ErroOrdersPoint';
  }
}

/** Uma maquininha da conta, como o `GET /terminals/v1/list` devolve. */
export interface TerminalPoint {
  /** `<modelo>__<serial>` — vai como `config.point.terminal_id`, exatamente assim. */
  id: string;
  posId: string | null;
  storeId: string | null;
  externalPosId: string | null;
  /** PDV | STANDALONE | UNDEFINED. */
  modo: string | null;
}

/** Order da Orders API, só com o que o GoGeM usa. */
export interface OrderPoint {
  /** `ORD…` */
  id: string;
  /** created | at_terminal | processed | action_required | failed | expired | refunded | canceled */
  status: string;
  statusDetail: string | null;
  /** Forma real (credito|debito|voucher|…) — só depois de paga. */
  forma: string | null;
  bandeira: string | null;
}

export interface CriarOrderInput {
  terminalId: string;
  valorCentavos: number;
  /** `external_reference` (até 64; letras, números, `-` e `_`) — também é a chave de idempotência. */
  referencia: string;
  /** Duração ISO 8601, de PT30S a PT3H (sem ela, o MP expira em 15 min). */
  expiracao: string;
}

/** Centavos (inteiro) → "15.00": a Orders API recebe o valor em TEXTO com 2 casas. Sem float. */
export function valorDaOrder(centavos: number): string {
  if (!Number.isInteger(centavos) || centavos <= 0) {
    throw new Error(`Valor inválido para a order: ${centavos}`);
  }
  const reais = Math.floor(centavos / 100);
  const resto = centavos % 100;
  return `${reais}.${String(resto).padStart(2, '0')}`;
}

/** Lê a order do MP (criar, consultar e estornar devolvem o mesmo formato). */
export function lerOrder(b: any): OrderPoint {
  const pag = b?.transactions?.payments?.[0];
  const pm = pag?.payment_method;
  const status = String(b?.status ?? '');
  // A forma só vale depois de paga (antes, é o que o vendedor pré-escolheu).
  const pago = status === 'processed' || status === 'refunded';
  const c =
    pago && pm && (pm.type || pm.id)
      ? classificarPagamento(pm.type, pm.id)
      : null;
  return {
    id: String(b?.id ?? ''),
    status,
    statusDetail: b?.status_detail ? String(b.status_detail) : null,
    forma: c?.tipo ?? null,
    bandeira: c?.bandeira ?? null,
  };
}

/** Lê o erro do MP sem supor um formato só (`errors[0].code`, `code` ou `error`). */
function lerErro(status: number, texto: string): ErroOrdersPoint {
  let codigo: string | null = null;
  let msg = '';
  try {
    const b = JSON.parse(texto) as Record<string, any>;
    const e0 = Array.isArray(b?.errors) ? b.errors[0] : undefined;
    codigo = e0?.code ?? b?.code ?? b?.error ?? null;
    msg = e0?.message ?? b?.message ?? '';
  } catch {
    msg = texto;
  }
  return new ErroOrdersPoint(
    status,
    codigo ? String(codigo) : null,
    `Orders API ${status}${codigo ? ` ${codigo}` : ''}: ${String(msg).slice(0, 300)}`,
  );
}

/** Prazo de cada chamada ao MP — quem espera é uma pessoa no admin. */
const PRAZO_MS = 10_000;

/**
 * Cliente da Orders API para a Point (modo PDV). Só precisa do access token da
 * loja; a maquininha vai no corpo de cada order (`config.point.terminal_id`).
 */
export class MercadoPagoPointOrders {
  constructor(private readonly accessToken: string) {}

  /** `GET /terminals/v1/list` (paginado por offset, até 50 por página). */
  async listarTerminais(): Promise<TerminalPoint[]> {
    const todos: TerminalPoint[] = [];
    let offset = 0;
    for (let pagina = 0; pagina < 20; pagina++) {
      const b = await this.pedir(
        'GET',
        `/terminals/v1/list?limit=50&offset=${offset}`,
      );
      const lista = (b?.data?.terminals ?? []) as any[];
      for (const t of lista) {
        todos.push({
          id: String(t.id),
          posId: t.pos_id != null ? String(t.pos_id) : null,
          storeId: t.store_id != null ? String(t.store_id) : null,
          externalPosId: t.external_pos_id ? String(t.external_pos_id) : null,
          modo: t.operating_mode ? String(t.operating_mode) : null,
        });
      }
      offset += lista.length;
      const total = Number(b?.paging?.total ?? 0);
      if (lista.length === 0 || offset >= total) break;
    }
    return todos;
  }

  /** `PATCH /terminals/v1/setup` — só PDV é aceito; o MP pede reiniciar a maquininha depois. */
  async colocarEmModoPdv(terminalId: string): Promise<void> {
    await this.pedir('PATCH', '/terminals/v1/setup', {
      terminals: [{ id: terminalId, operating_mode: 'PDV' }],
    });
  }

  /** `POST /v1/orders` (type point). A chave de idempotência é a própria referência. */
  async criarOrder(i: CriarOrderInput): Promise<OrderPoint> {
    const b = await this.pedir(
      'POST',
      '/v1/orders',
      {
        type: 'point',
        external_reference: i.referencia,
        expiration_time: i.expiracao,
        transactions: { payments: [{ amount: valorDaOrder(i.valorCentavos) }] },
        config: { point: { terminal_id: i.terminalId } },
      },
      { 'X-Idempotency-Key': i.referencia },
    );
    return lerOrder(b);
  }

  /** `GET /v1/orders/{id}`. */
  async consultarOrder(id: string): Promise<OrderPoint> {
    return lerOrder(
      await this.pedir('GET', `/v1/orders/${encodeURIComponent(id)}`),
    );
  }

  /**
   * `POST /v1/orders/{id}/cancel`. 200 = cancelada na hora (`created`); 202 = a
   * maquininha já tinha pego (`at_terminal`): o MP só aceitou o pedido, e o
   * cancelamento vale quando ele confirmar. O cabeçalho `at_terminal` é ignorado
   * em `created`, então vai sempre.
   */
  async cancelarOrder(
    id: string,
    chave: string,
  ): Promise<'cancelada' | 'pedido_aceito'> {
    const res = await this.chamar(
      'POST',
      `/v1/orders/${encodeURIComponent(id)}/cancel`,
      undefined,
      {
        'X-Idempotency-Key': chave,
        'x-allow-cancelable-status': 'at_terminal',
      },
    );
    return res.status === 202 ? 'pedido_aceito' : 'cancelada';
  }

  /** `POST /v1/orders/{id}/refund` sem corpo = estorno total (só de order `processed`). */
  async reembolsarOrder(id: string, chave: string): Promise<OrderPoint> {
    return lerOrder(
      await this.pedir(
        'POST',
        `/v1/orders/${encodeURIComponent(id)}/refund`,
        undefined,
        { 'X-Idempotency-Key': chave },
      ),
    );
  }

  private async pedir(
    metodo: string,
    caminho: string,
    corpo?: unknown,
    extras: Record<string, string> = {},
  ): Promise<any> {
    const res = await this.chamar(metodo, caminho, corpo, extras);
    const texto = await res.text().catch(() => '');
    if (!texto) return {};
    try {
      return JSON.parse(texto);
    } catch {
      return {};
    }
  }

  /** Faz a chamada; resposta fora de 2xx vira `ErroOrdersPoint` com o código do MP. */
  private async chamar(
    metodo: string,
    caminho: string,
    corpo: unknown,
    extras: Record<string, string>,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.accessToken}`,
      ...extras,
    };
    if (corpo !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${BASE}${caminho}`, {
      method: metodo,
      headers,
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
      signal: AbortSignal.timeout(PRAZO_MS),
    });
    if (!res.ok) {
      const texto = await res.text().catch(() => '');
      throw lerErro(res.status, texto);
    }
    return res;
  }
}
