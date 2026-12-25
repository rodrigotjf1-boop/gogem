/**
 * Status normalizado de uma cobrança PIX (agnóstico de PSP). `refunded` = o PSP diz que o
 * dinheiro voltou inteiro (estorno nosso, do lojista pelo app dele ou contestação).
 */
export type PixStatus =
  'pending' | 'approved' | 'expired' | 'cancelled' | 'error' | 'refunded';

/**
 * O PSP não respondeu (rede, prazo, 429, 5xx ou qualquer resposta fora de 2xx numa CONSULTA):
 * a situação da cobrança é DESCONHECIDA, nunca "erro". Antes uma falha de um segundo virava
 * `error` (final) e a cobrança paga logo depois não era mais vista por ninguém — nem pelo
 * totem, nem pelo aviso do Mercado Pago (que só olhava as pendentes).
 */
export class PspSemRespostaError extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'PspSemRespostaError';
  }
}

/**
 * O PSP respondeu e RECUSOU (4xx): repetir igual dá o mesmo. É diferente de não responder — aí o
 * GoGeM repete sozinho, sem mandar o balcão devolver um dinheiro que pode estar voltando.
 */
export class PspRecusouError extends Error {
  constructor(
    readonly status: number,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = 'PspRecusouError';
  }
}

/** Resposta fora de 2xx que passa sozinha: prazo do servidor, excesso de chamadas, 5xx. */
export function ehPassageiro(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/** Resultado da criação de uma cobrança no PSP. */
export interface PixChargeCreated {
  /** id do pagamento no PSP (para consultar/casar webhook). */
  pspRef: string;
  /** EMV "copia e cola". */
  copiaECola: string;
  /** Imagem do QR como data URI (base64) — opcional. */
  qrImage: string | null;
  expiresAt: Date | null;
}

export interface CriarPixInput {
  amountCents: number;
  /** UUID do pedido — idempotência no PSP. */
  orderId: string;
  descricao?: string;
  cpfCnpj?: string;
}

/** Resultado de um estorno (refund) no PSP. */
export interface RefundResult {
  /** id do estorno no PSP. */
  refundId: string;
  /** status do estorno como o PSP devolve ('approved' | 'in_process' | 'rejected' | …). */
  status: string;
}

/**
 * Em que pé está um estorno. "Pedido e aceito" não é "o dinheiro voltou": o PIX pode ficar em
 * processamento e ser NEGADO depois — e aí é a loja que tem de devolver.
 */
export type SituacaoDoEstorno = 'feito' | 'processando' | 'negado';

/** Traduz o status do estorno do PSP (o mesmo critério do Regem em produção). */
export function situacaoDoEstorno(
  status: string | null | undefined,
): SituacaoDoEstorno {
  switch (status) {
    case 'rejected':
    case 'cancelled':
      return 'negado';
    case 'in_process':
    case 'pending':
    case 'authorized':
      return 'processando';
    default:
      return 'feito';
  }
}

/**
 * Contrato do PSP de PIX. Cada PSP (Mercado Pago, Efí, Asaas…) é um adaptador;
 * o resto do backend só fala com esta interface. Credenciais ficam no adaptador,
 * nunca no app.
 */
export interface PspGateway {
  /** Nome do adaptador (gravado na cobrança: 'sandbox' | 'mercadopago'…). */
  readonly nome: string;

  criarPix(input: CriarPixInput): Promise<PixChargeCreated>;

  /**
   * Consulta o status atual no PSP. Sem resposta → `PspSemRespostaError` (quem chama mantém
   * a cobrança como estava e pergunta de novo).
   */
  consultar(pspRef: string): Promise<PixStatus>;

  /**
   * Cancela a cobrança que ninguém pagou (o QR deixa de valer) e devolve a situação que
   * ficou. Paga antes de o cancelamento chegar → devolve 'approved': o dinheiro entrou.
   */
  cancelarPix(pspRef: string): Promise<PixStatus>;

  /**
   * Estorno TOTAL de um pagamento aprovado (cartão/PIX), pelo id do pagamento no
   * PSP (`POST /v1/payments/:id/refunds` sem amount = valor total).
   * `idempotencyKey` evita estorno duplicado no PSP.
   */
  reembolsar(paymentId: string, idempotencyKey?: string): Promise<RefundResult>;

  /**
   * O dinheiro voltou de verdade? Lê o pagamento e, com o id do estorno, o próprio estorno.
   * Sem resposta → `PspSemRespostaError`.
   */
  consultarEstorno(
    paymentId: string,
    refundId?: string | null,
  ): Promise<SituacaoDoEstorno>;

  /**
   * Extrai do corpo/headers do webhook a referência do pagamento a re-consultar
   * (nunca confia no status do webhook cru — sempre re-consulta). null = ignora.
   */
  parseWebhook(
    body: unknown,
    query: Record<string, unknown>,
  ): { pspRef: string } | null;
}

/** Token de DI do gateway PSP ativo. */
export const PSP_GATEWAY = 'PSP_GATEWAY';
