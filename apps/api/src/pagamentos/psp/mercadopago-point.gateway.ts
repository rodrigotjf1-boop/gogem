import {
  ehPassageiro,
  PspRecusouError,
  PspSemRespostaError,
} from './psp-gateway';

const BASE = 'https://api.mercadopago.com';

/**
 * Prazos das chamadas do TOTEM (Payment Intents). Ele espera 15 s para a maquininha acender e
 * 12 s por consulta ou cancelamento: a resposta daqui tem de caber nisso. Sem prazo, uma chamada
 * presa no Mercado Pago deixava o totem sem resposta e a maquininha com a cobrança acesa.
 */
const PRAZO_MODO_PDV_MS = 4_000;
const PRAZO_CRIAR_MS = 9_000;
const PRAZO_CONSULTA_MS = 5_000;
const PRAZO_CANCELAR_MS = 5_000;

/**
 * Status normalizado da cobrança no Point (agnóstico do wire do MP). `refunded` = o Mercado Pago
 * diz que o dinheiro já voltou (estorno ou contestação): não há venda a fazer com ela.
 */
export type PointStatus =
  'pending' | 'approved' | 'cancelled' | 'error' | 'refunded';

/** Como ficou o pedido de cancelamento da cobrança na maquininha. */
export type CancelamentoNaPoint = 'cancelada' | 'recusada' | 'sem_resposta';

/** A maquininha está com outra cobrança na tela e não aceita a nova. */
export class MaquininhaOcupadaError extends Error {
  constructor() {
    super(
      'A maquininha está com outra cobrança aberta. Cancele nela e tente de novo, ou chame um atendente.',
    );
    this.name = 'MaquininhaOcupadaError';
  }
}

/** O que a consulta da cobrança devolve. A forma real só vem com o pagamento lido. */
export interface ConsultaPoint {
  status: PointStatus;
  paymentId?: string;
  tipo?: string;
  bandeira?: string | null;
}

/** Um pagamento do Mercado Pago (`/v1/payments`), só com o que decide a venda. */
export interface PagamentoMp {
  id: string;
  status: string;
  tipo: string;
  bandeira: string | null;
}

/**
 * Forma REAL do pagamento a partir do `payment_type_id` do MP — o cliente
 * escolhe crédito/débito/voucher na maquininha, então só sabemos depois de
 * aprovado. Serve pra relatório de taxas (crédito ≠ débito ≠ voucher).
 * ⚠️ VR/VA (Alelo/Sodexo/…) costumam vir como `debit_card`; distinguir a
 * bandeira exige o `payment_method_id` — aqui fica 'debito'.
 *
 * O resultado vai ao Regem como a FORMA da venda, então só saem daqui rótulos que ele conhece:
 *  - pré-pago → 'credito': é cartão com bandeira, passado na função crédito. O Regem lê 'pre-pago'
 *    como "Pago online", e a venda sumia do total de cartões do turno;
 *  - `bank_transfer` (o PIX lido na tela da maquininha) → 'pix'. Cru, o Regem o mostrava como
 *    "A combinar": uma venda paga parecendo não paga.
 */
export function normalizarTipoPagamento(paymentTypeId?: string): string {
  switch ((paymentTypeId ?? '').toLowerCase()) {
    case 'credit_card':
      return 'credito';
    case 'debit_card':
      return 'debito';
    case 'prepaid_card':
      return 'credito';
    case 'bank_transfer':
      return 'pix';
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
  /** A chave de idempotência desta tentativa; sem ela, o número do pedido. */
  chave?: string;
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

  /**
   * Garante o device em modo PDV (integrado) — idempotente. Sem resposta (rede, prazo, 5xx) segue
   * adiante: a maquininha quase sempre já está em PDV, e quem decide se dá para cobrar é a criação.
   */
  async garantirModoPdv(): Promise<void> {
    let res: Response;
    try {
      res = await fetch(
        `${BASE}/point/integration-api/devices/${this.deviceId}`,
        {
          method: 'PATCH',
          headers: this._headers(),
          body: JSON.stringify({ operating_mode: 'PDV' }),
          signal: AbortSignal.timeout(PRAZO_MODO_PDV_MS),
        },
      );
    } catch {
      return;
    }
    if (!res.ok && res.status !== 409 && res.status < 500) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Point operating_mode ${res.status}: ${txt}`);
    }
  }

  /**
   * Manda a cobrança para a maquininha. Os erros dizem o que se sabe:
   *  - `MaquininhaOcupadaError` / `PspRecusouError`: respondeu que não — nada foi criado;
   *  - `PspSemRespostaError`: não respondeu — a maquininha PODE ter acendido, e alguém pode pagar.
   */
  async criarIntent(input: CriarPointInput): Promise<PointIntentCriado> {
    // NÃO forçamos `payment.type`: a maquininha pergunta crédito/débito/voucher
    // na tela dela. Forçar o tipo depende de o adquirente da conta habilitar
    // cada um — débito vinha recusado com "payment.type does not match
    // credit_card". Sem forçar, funciona pra qualquer configuração de conta.
    // (input.tipo segue guardado no PointPayment, só p/ relatório.)
    let res: Response;
    try {
      res = await fetch(
        `${BASE}/point/integration-api/devices/${this.deviceId}/payment-intents`,
        {
          method: 'POST',
          headers: {
            ...this._headers(),
            'X-Idempotency-Key': input.chave ?? input.orderId,
          },
          body: JSON.stringify({
            amount: input.amountCents, // Point API usa CENTAVOS (int)
            additional_info: {
              external_reference: input.orderId,
              print_on_terminal: true,
            },
          }),
          signal: AbortSignal.timeout(PRAZO_CRIAR_MS),
        },
      );
    } catch (e) {
      throw new PspSemRespostaError(
        `Mercado Pago não respondeu ao acionar a maquininha: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      // A documentação não dá o código deste caso; o que ele responde é 409 ou um texto que fala
      // da cobrança na fila ("queued").
      if (res.status === 409 || /queued/i.test(txt)) {
        throw new MaquininhaOcupadaError();
      }
      const mensagem = `Point payment-intent ${res.status}: ${txt}`;
      throw ehPassageiro(res.status)
        ? new PspSemRespostaError(mensagem)
        : new PspRecusouError(res.status, mensagem);
    }
    const b = (await res.json().catch(() => null)) as {
      id?: string;
      state?: string;
    } | null;
    if (!b?.id) {
      // Ele aceitou, e a resposta não chegou inteira: a maquininha pode ter acendido.
      throw new PspSemRespostaError(
        'O Mercado Pago aceitou a cobrança e não devolveu o número dela.',
      );
    }
    return { intentId: String(b.id), state: String(b.state ?? 'OPEN') };
  }

  /**
   * Situação da cobrança. Sem resposta do Mercado Pago → `PspSemRespostaError` (quem chama mantém
   * como estava e pergunta de novo); antes virava 'error' e a cobrança paga em seguida se perdia.
   *
   * Com pagamento vinculado, quem diz se o dinheiro entrou é o PAGAMENTO, não o estado da intent:
   * `CONFIRMATION_REQUIRED` é um estado FINAL que a documentação manda conferir assim, e uma
   * `FINISHED` pode ter pagamento recusado.
   * Doc: https://www.mercadopago.com.br/developers/en/docs/mp-point-legacy/integration-configuration/integrate-with-pdv/payment-processing.md
   */
  async consultar(intentId: string): Promise<ConsultaPoint> {
    const b = (await this.ler(
      `/point/integration-api/payment-intents/${encodeURIComponent(intentId)}`,
      'a cobrança na maquininha',
    )) as { state?: string; payment?: { id?: string; status?: string } };
    const estado = String(b.state ?? '').toUpperCase();
    const paymentId = b.payment?.id ? String(b.payment.id) : undefined;
    const pelaIntent = this._mapState(estado, b.payment?.status);
    if (!paymentId) return { status: pelaIntent };

    let pagamento: PagamentoMp;
    try {
      pagamento = await this.consultarPagamento(paymentId);
    } catch {
      // Só o pagamento não respondeu. Finalizada e sem nada contra, vale o que a maquininha diz (o
      // cliente está esperando); nos outros estados, pergunta-se de novo na próxima volta.
      return {
        status: estado === 'FINISHED' ? pelaIntent : 'pending',
        paymentId,
      };
    }
    return {
      status: this._mapPagamento(pagamento.status, estado),
      paymentId,
      tipo: pagamento.tipo,
      bandeira: pagamento.bandeira,
    };
  }

  /** O pagamento (`GET /v1/payments/:id`): se o dinheiro entrou e a forma REAL usada na maquininha. */
  async consultarPagamento(paymentId: string): Promise<PagamentoMp> {
    return lerPagamentoMp(
      await this.ler(
        `/v1/payments/${encodeURIComponent(paymentId)}`,
        'o pagamento',
      ),
    );
  }

  /**
   * O pagamento APROVADO deste pedido, achado pela referência (o `orderId` que vai na criação).
   *
   * Existe para a cobrança que ficou SEM o id da intent: a criação passou do prazo, o totem disse
   * "não foi possível acionar a maquininha" e a maquininha acendeu assim mesmo. Sem isto, o cliente
   * que pagasse ali ficava sem pedido e sem que ninguém soubesse.
   */
  async acharAprovadoPorPedido(orderId: string): Promise<PagamentoMp | null> {
    const b = (await this.ler(
      `/v1/payments/search?external_reference=${encodeURIComponent(orderId)}&sort=date_created&criteria=desc`,
      'os pagamentos do pedido',
    )) as { results?: unknown[] };
    for (const r of b.results ?? []) {
      const p = lerPagamentoMp(r);
      if (p.id && p.status === 'approved') return p;
    }
    return null;
  }

  /**
   * Cancela a cobrança. O Mercado Pago só aceita enquanto a maquininha não a pegou (`OPEN`): depois
   * disso, cancela-se nela. Por isso o resultado importa — "pedi para cancelar" não é "cancelou", e
   * a cobrança que segue na tela da maquininha ainda pode ser paga.
   */
  async cancelar(intentId: string): Promise<CancelamentoNaPoint> {
    try {
      const res = await fetch(
        `${BASE}/point/integration-api/devices/${this.deviceId}/payment-intents/${encodeURIComponent(intentId)}`,
        {
          method: 'DELETE',
          headers: this._headers(),
          signal: AbortSignal.timeout(PRAZO_CANCELAR_MS),
        },
      );
      if (res.ok) return 'cancelada';
      return res.status === 429 || res.status >= 500
        ? 'sem_resposta'
        : 'recusada';
    } catch {
      return 'sem_resposta';
    }
  }

  _headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.accessToken}`,
      'Content-Type': 'application/json',
    };
  }

  /** GET que ou devolve o corpo, ou lança `PspSemRespostaError` — nunca inventa uma situação. */
  private async ler(caminho: string, oQue: string): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(`${BASE}${caminho}`, {
        headers: this._headers(),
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
      default: // OPEN | ON_TERMINAL | PROCESSING | CONFIRMATION_REQUIRED | …
        return 'pending';
    }
  }

  /** O pagamento respondeu: é ele quem decide. Recusado só encerra se a cobrança também acabou. */
  _mapPagamento(status: string, estadoDaIntent: string): PointStatus {
    switch (status) {
      case 'approved':
        return 'approved';
      case 'refunded':
      case 'charged_back':
        return 'refunded';
      case 'rejected':
      case 'cancelled':
        // Com a cobrança ainda na maquininha o cliente pode passar outro cartão.
        return ESTADOS_FINAIS_DA_INTENT.has(estadoDaIntent)
          ? 'error'
          : 'pending';
      default: // pending | in_process | authorized
        return 'pending';
    }
  }
}

/** Estados da intent que não mudam mais (daqui em diante, a maquininha não cobra por ela). */
const ESTADOS_FINAIS_DA_INTENT = new Set([
  'FINISHED',
  'CONFIRMATION_REQUIRED',
  'CANCELED',
  'ABANDONED',
  'ERROR',
]);

/** Lê um pagamento de `/v1/payments` (consulta e busca devolvem o mesmo formato). */
function lerPagamentoMp(bruto: unknown): PagamentoMp {
  const b = (bruto ?? {}) as {
    id?: string | number;
    status?: string;
    payment_type_id?: string;
    payment_method_id?: string;
  };
  return {
    id: b.id != null ? String(b.id) : '',
    status: String(b.status ?? ''),
    ...classificarPagamento(b.payment_type_id, b.payment_method_id),
  };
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
