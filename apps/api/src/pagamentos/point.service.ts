import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant-context';
import { ConferenciaRegistro } from './conferencia-registro.service';
import { CriarPointDto } from './dto/criar-point.dto';
import { PREFIXO_TESTE } from './point-teste.service';
import {
  listarPointDevices,
  MaquininhaOcupadaError,
  MercadoPagoPointGateway,
  parsePointWebhook,
  type CancelamentoNaPoint,
  type ConsultaPoint,
  type PointDevice,
} from './psp/mercadopago-point.gateway';
import { PspSemRespostaError } from './psp/psp-gateway';
import { PspResolver, type AvisoMercadoPago } from './psp/psp-resolver';

/** Cobrança Point como o totem enxerga (nunca expõe token/intentId). */
export interface PointView {
  id: string;
  status: string;
  amountCents: number;
  tipo: string;
  /** Não deu para cancelar de longe: o valor está na tela da maquininha, e só ela o tira de lá. */
  naMaquininha?: true;
}

/**
 * Cobrança aberta há mais do que isto na mesma maquininha foi abandonada: o totem espera 120 s pelo
 * pagamento e mais 90 s para a pessoa cancelar na maquininha.
 */
const ABANDONADA_APOS_MS = 5 * 60_000;
/** Quantas cobranças esquecidas se tenta tirar da maquininha antes de mandar a nova. */
const LIMPAR_ATE = 3;

const MSG_COBRANCA_NAO_ACEITA =
  'O Mercado Pago não aceitou a cobrança nesta maquininha. Escolha outra forma de pagamento ou chame um atendente.';

type Cobranca = Prisma.PointPaymentGetPayload<object>;

/**
 * PointService — cartão na maquininha Point Smart (modo PDV). Multi-tenant pelo
 * middleware do Prisma (o device abre o contexto pelo X-Device-Token). Espelha o
 * PixService: criar → polling do status → webhook re-consulta no contexto do
 * tenant da cobrança. Idempotente por orderId.
 *
 * O dinheiro é conferido até o fim (`ConferenciaRegistro`): "o totem desistiu" não é "ninguém
 * pagou" — a cobrança pode seguir na tela da maquininha. Por isso `cancelled` só é gravado quando o
 * Mercado Pago confirma, e o pagamento que aparece depois é devolvido pela rotina.
 */
@Injectable()
export class PointService {
  private readonly logger = new Logger(PointService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pspResolver: PspResolver,
    private readonly conferencia: ConferenciaRegistro,
  ) {}

  /** Lista as maquininhas Point da conta (admin escolhe o device_id). */
  async listarDevices(): Promise<PointDevice[]> {
    const token = await this.pspResolver.tokenMercadoPago();
    if (!token) {
      throw new BadRequestException(
        'Configure o Access Token do Mercado Pago antes de buscar maquininhas.',
      );
    }
    return listarPointDevices(token);
  }

  async criar(dto: CriarPointDto, totemId?: string): Promise<PointView> {
    // Multi-terminal: usa a maquininha vinculada AO totem que está cobrando
    // (fallback = device_id padrão da loja). Assim 4 totens cobram cada um na sua.
    let maquininha: string | null = null;
    if (totemId) {
      const totem = await this.prisma.dispositivo.findFirst({
        where: { id: totemId },
        select: { pointDeviceId: true },
      });
      maquininha = totem?.pointDeviceId ?? null;
    }
    const gw = await this.pspResolver.resolverPoint(maquininha);
    if (!gw) {
      throw new BadRequestException(
        'Point Smart não configurada: vincule a maquininha a este totem (ou defina o device_id padrão da loja).',
      );
    }

    const existente = await this.prisma.pointPayment.findFirst({
      where: { orderId: dto.orderId },
    });
    // Reaproveita: já aprovado (ou já devolvido), ou pendente (a maquininha já está com a intent).
    if (
      existente &&
      (existente.status === 'approved' ||
        existente.status === 'refunded' ||
        (existente.status === 'pending' && existente.intentId))
    ) {
      return this.paraOTotem(existente);
    }

    // As duas juntas: o totem espera só 15 s para a maquininha acender.
    await Promise.all([
      gw.garantirModoPdv().catch((e: unknown) => {
        this.logger.warn(
          `Maquininha ${gw.deviceId} fora do modo integrado: ${e instanceof Error ? e.message : String(e)}`,
        );
        throw new BadGatewayException(MSG_COBRANCA_NAO_ACEITA);
      }),
      this.liberarMaquininha(gw, dto.orderId, totemId),
    ]);

    // A linha nasce ANTES de falar com o Mercado Pago. Se a criação passar do prazo, a maquininha
    // pode acender mesmo assim: sem a linha, o cliente pagava uma cobrança que o GoGeM desconhecia.
    const tipo = dto.tipo ?? 'credit';
    const dados = {
      deviceId: gw.deviceId,
      intentId: null,
      amountCents: dto.amountCents,
      tipo,
      status: 'pending',
      paymentId: null,
    };
    const linha = existente
      ? await this.prisma.pointPayment.update({
          where: { id: existente.id },
          data: dados,
        })
      : await this.prisma.pointPayment.create({
          data: {
            orderId: dto.orderId,
            ...dados,
          } as Prisma.PointPaymentUncheckedCreateInput,
        });
    await this.conferencia.abrir({
      orderId: dto.orderId,
      meio: 'point',
      amountCents: dto.amountCents,
      dispositivoId: totemId,
    });

    let intentId: string;
    try {
      ({ intentId } = await gw.criarIntent({
        amountCents: dto.amountCents,
        orderId: dto.orderId,
        tipo,
        // A tentativa anterior terminou sem cobrar: com a mesma chave, o Mercado Pago poderia devolver
        // a resposta dela. Só a que ficou SEM resposta repete a chave, para não acender duas vezes.
        chave:
          existente && existente.status !== 'pending'
            ? `${dto.orderId}:${Date.now()}`
            : dto.orderId,
      }));
    } catch (e) {
      throw await this.naoAcionou(linha, e, existente?.status === 'error');
    }
    const criada = await this.prisma.pointPayment.update({
      where: { id: linha.id },
      data: { intentId },
    });
    await this.registrar(criada, existente ? 'reuso' : 'criar');
    return this._view(criada);
  }

  /**
   * A maquininha não foi acionada: guarda o que se sabe e devolve o erro para o totem. `deNovo`: o
   * totem repete a cada poucos segundos enquanto a maquininha está ocupada, e o diário só leva a 1ª.
   */
  private async naoAcionou(
    p: Cobranca,
    e: unknown,
    deNovo: boolean,
  ): Promise<Error> {
    const m = e instanceof Error ? e.message : String(e);
    this.logger.warn(`Maquininha não acionada (pedido ${p.orderId}): ${m}`);
    if (e instanceof PspSemRespostaError) {
      // Pode ter acendido: fica pendente, e a rotina procura o pagamento pelo número do pedido.
      await this.conferencia.desistir(
        p.orderId,
        'A maquininha não respondeu quando o totem a acionou',
      );
      await this.registrar(p, 'sem_resposta');
      return new ServiceUnavailableException(
        'A maquininha não respondeu. Se ela acendeu com o valor, cancele nela antes de tentar de novo.',
      );
    }
    // Respondeu que não: nada foi criado, e a rotina encerra na primeira conferida.
    const recusada = await this.prisma.pointPayment.update({
      where: { id: p.id },
      data: { status: 'error' },
    });
    await this.conferencia.desistir(p.orderId, 'A maquininha não foi acionada');
    if (!deNovo) await this.registrar(recusada, 'recusada');
    return e instanceof MaquininhaOcupadaError
      ? new ConflictException(e.message)
      : new BadGatewayException(MSG_COBRANCA_NAO_ACEITA);
  }

  /**
   * Tira da maquininha as cobranças que ninguém acompanha mais. Uma cobrança esquecida na tela dela
   * impede a próxima ("não foi possível acionar") — ou é paga pelo cliente seguinte. Só mexe no que
   * foi abandonado: desistência gravada, cobrança do MESMO totem (ele está pedindo outra) ou velha.
   * Nunca lança: é preparo, não condição da venda.
   */
  private async liberarMaquininha(
    gw: MercadoPagoPointGateway,
    orderId: string,
    totemId?: string,
  ): Promise<void> {
    try {
      const abertas = await this.prisma.pointPayment.findMany({
        where: {
          deviceId: gw.deviceId,
          status: 'pending',
          intentId: { not: null },
          orderId: { not: orderId },
          createdAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
          // A cobrança de teste do painel é de outra API do Mercado Pago e expira sozinha.
          NOT: { orderId: { startsWith: PREFIXO_TESTE } },
        },
        orderBy: { createdAt: 'desc' },
        take: LIMPAR_ATE,
      });
      await Promise.all(
        abertas.map(async (p) => {
          const c = await this.prisma.pagamentoConferencia.findFirst({
            where: { orderId: p.orderId },
          });
          const abandonada =
            !!c?.desistiuEm ||
            (!!totemId && c?.dispositivoId === totemId) ||
            Date.now() - p.createdAt.getTime() > ABANDONADA_APOS_MS;
          if (!abandonada) return; // outro totem está cobrando nela agora
          await this.conferencia.desistir(
            p.orderId,
            'O totem começou outra cobrança na mesma maquininha',
          );
          await this.cancelarNoMercadoPago(p, gw);
        }),
      );
    } catch (e) {
      this.logger.warn(
        `Limpeza da maquininha não concluída: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * F10 — grava um evento no journal append-only. Best-effort: NUNCA lança (o
   * journal é auditoria, não pode derrubar a cobrança). O tenantId é injetado
   * pelo middleware (o create roda no contexto do tenant da cobrança).
   */
  private async registrar(p: Cobranca, origem: string): Promise<void> {
    try {
      const data = {
        pointPaymentId: p.id,
        orderId: p.orderId,
        deviceId: p.deviceId,
        intentId: p.intentId,
        amountCents: p.amountCents,
        tipo: p.tipo,
        bandeira: p.bandeira,
        status: p.status,
        paymentId: p.paymentId,
        origem,
      } satisfies Omit<Prisma.PointJournalUncheckedCreateInput, 'tenantId'>;
      await this.prisma.pointJournal.create({
        data: data as Prisma.PointJournalUncheckedCreateInput,
      });
    } catch {
      /* journal é best-effort — não bloqueia o fluxo de pagamento */
    }
  }

  /** F10 — journal (append-only) das transações Point, p/ reconciliação. Por
   * orderId (ordem cronológica) ou os mais recentes da loja. */
  async journal(
    orderId?: string,
    limite = 200,
  ): Promise<Prisma.PointJournalGetPayload<object>[]> {
    return this.prisma.pointJournal.findMany({
      where: orderId ? { orderId } : {},
      orderBy: { createdAt: orderId ? 'asc' : 'desc' },
      take: Math.min(Math.max(limite, 1), 500),
    });
  }

  async status(id: string): Promise<PointView> {
    const p = await this.prisma.pointPayment.findFirst({ where: { id } });
    if (!p) throw new NotFoundException('Cobrança Point não encontrada.');
    // Gateway com a maquininha DA cobrança (não a padrão da loja).
    const gw = await this.pspResolver.resolverPoint(p.deviceId);
    return this.paraOTotem(await this._reconciliar(p, gw));
  }

  /** F10: status por orderId (recuperação no boot). null = não há cobrança. */
  async statusPorOrder(
    orderId: string,
    totemId?: string,
  ): Promise<PointView | null> {
    const p = await this.prisma.pointPayment.findFirst({ where: { orderId } });
    if (!p) return null;
    const gw = await this.pspResolver.resolverPoint(p.deviceId);
    const r = await this._reconciliar(p, gw);
    const vale =
      r.status !== 'approved' ||
      (await this.conferencia.avisarNaRecuperacao('point', r, totemId));
    return { ...this._view(r), ...(vale ? {} : { status: 'cancelled' }) };
  }

  /**
   * O totem desistiu (o cliente tocou em cancelar, ou o tempo acabou).
   *
   * Pergunta ao Mercado Pago ANTES de cancelar: o cliente pode ter pago nesse segundo. Aí o totem
   * que sabe ouvir (`aceitaAprovado`) conclui a venda; o que ignora esta resposta já disse
   * "cancelado" ao cliente, e o dinheiro volta sozinho.
   *
   * O Mercado Pago recusa o cancelamento quando a cobrança já está na tela da maquininha. O totem que
   * espera por ela (`esperaMaquininha`) ouve isso e segue acompanhando a MESMA cobrança: ninguém
   * desistiu ainda, e quem pagar leva o pedido. Ao totem que não espera, a resposta é sempre
   * "cancelada", mas no banco ela só vira `cancelled` com o Mercado Pago confirmando.
   */
  async cancelar(
    id: string,
    opcoes: { aceitaAprovado?: boolean; esperaMaquininha?: boolean } = {},
  ): Promise<PointView> {
    const p = await this.prisma.pointPayment.findFirst({ where: { id } });
    if (!p) throw new NotFoundException('Cobrança Point não encontrada.');
    const gw = await this.pspResolver.resolverPoint(p.deviceId);
    let atual = await this._reconciliar(p, gw);

    if (atual.status === 'approved' && opcoes.aceitaAprovado) {
      return this.paraOTotem(atual);
    }
    const jaPedido =
      atual.status === 'pending' && opcoes.esperaMaquininha
        ? await this.cancelarNoMercadoPago(atual, gw)
        : null;
    if (jaPedido === 'recusada') {
      await this.registrar(atual, 'cancelar');
      return { ...this._view(atual), naMaquininha: true };
    }
    const motivo =
      atual.status === 'approved'
        ? 'Pago no instante em que o totem cancelou'
        : 'O totem cancelou ou o tempo acabou';
    const desistiu = await this.conferencia.desistir(atual.orderId, motivo);
    if (atual.status === 'approved') {
      // Só não vale quando o totem já soube do "aprovado" por outra consulta: aí a venda é dele.
      if (!desistiu) return this.paraOTotem(atual);
    } else if (atual.status === 'pending') {
      const r = jaPedido ?? (await this.cancelarNoMercadoPago(atual, gw));
      if (r === 'cancelada') atual = { ...atual, status: 'cancelled' };
      else await this.registrar(atual, 'cancelar');
    }
    return { ...this._view(atual), status: 'cancelled' };
  }

  async webhook(
    body: unknown,
    query: Record<string, unknown>,
    cabecalhos: Omit<AvisoMercadoPago, 'query'> = {},
  ): Promise<{ ok: true }> {
    const parsed = parsePointWebhook(body, query);
    if (!parsed) return { ok: true };
    // Acha a cobrança em QUALQUER empresa e só então entra no contexto da dela — fora do de
    // sistema: dentro dele o filtro por empresa não vale, e a credencial e a assinatura lidas
    // podiam ser as de outra loja.
    const p = await TenantContext.runAsSystem(
      async () =>
        await this.prisma.pointPayment.findFirst({
          where: { intentId: parsed.intentId },
        }),
    );
    if (!p) return { ok: true };
    await TenantContext.run({ tenantId: p.tenantId }, async () => {
      // Assinatura ANTES de qualquer consulta ao Mercado Pago (401 se falhar).
      await this.pspResolver.conferirAviso(
        { ...cabecalhos, query },
        parsed.intentId,
      );
      const gw = await this.pspResolver.resolverPoint(p.deviceId);
      const r = await this._reconciliar(p, gw, { forcar: true });
      if (r.status === 'approved') {
        await this.conferencia.apareceuPaga(r.orderId);
      }
    });
    return { ok: true };
  }

  // ─── Para a rotina da conferência ──────────────────────────────────────────

  /**
   * Pergunta de novo ao Mercado Pago, mesmo com um fim já gravado aqui. `null` = sem resposta (ou a
   * loja está sem a maquininha configurada): não se sabe, tenta-se depois.
   */
  async reconsultar(orderId: string): Promise<string | null> {
    const p = await this.prisma.pointPayment.findFirst({ where: { orderId } });
    if (!p) return 'error';
    if (p.status === 'refunded') return p.status;
    const gw = await this.pspResolver.resolverPoint(p.deviceId);
    if (!gw) return null;
    try {
      const r = await this.consultarEGravar(p, gw);
      if (r.status === 'approved' && !r.paymentId) {
        await this.completarPagamento(r, gw);
      }
      return r.status;
    } catch (e) {
      if (e instanceof PspSemRespostaError) return null;
      throw e;
    }
  }

  /** Aprovada só pelo estado da cobrança, sem o pagamento: sem o id dele não há como estornar. */
  private async completarPagamento(
    p: Cobranca,
    gw: MercadoPagoPointGateway,
  ): Promise<void> {
    const pago = await gw.acharAprovadoPorPedido(p.orderId);
    if (!pago) return;
    const completa = await this.prisma.pointPayment.update({
      where: { id: p.id },
      data: { paymentId: pago.id, tipo: pago.tipo, bandeira: pago.bandeira },
    });
    await this.registrar(completa, 'reconciliacao');
  }

  /** Cancela na maquininha a cobrança abandonada (só vale enquanto ela não a pegou). */
  async cancelarAbandonada(orderId: string): Promise<CancelamentoNaPoint> {
    const p = await this.prisma.pointPayment.findFirst({ where: { orderId } });
    if (!p) return 'recusada';
    return this.cancelarNoMercadoPago(
      p,
      await this.pspResolver.resolverPoint(p.deviceId),
    );
  }

  private async cancelarNoMercadoPago(
    p: Cobranca,
    gw: MercadoPagoPointGateway | null,
  ): Promise<CancelamentoNaPoint> {
    if (!gw || !p.intentId) return 'sem_resposta';
    const r = await gw.cancelar(p.intentId);
    if (r === 'cancelada') {
      const cancelada = await this.prisma.pointPayment.update({
        where: { id: p.id },
        data: { status: 'cancelled' },
      });
      await this.registrar(cancelada, 'cancelar');
    }
    return r;
  }

  /** O mesmo que `consultarEGravar`, sem erro quando o Mercado Pago não responde (fica como está). */
  private async _reconciliar(
    p: Cobranca,
    gw: MercadoPagoPointGateway | null,
    opcoes: { forcar?: boolean } = {},
  ): Promise<Cobranca> {
    if (!gw || p.status === 'refunded') return p;
    if (p.status !== 'pending' && !opcoes.forcar) return p;
    try {
      return await this.consultarEGravar(p, gw);
    } catch (e) {
      if (e instanceof PspSemRespostaError) return p;
      throw e;
    }
  }

  private async consultarEGravar(
    p: Cobranca,
    gw: MercadoPagoPointGateway,
  ): Promise<Cobranca> {
    const r = p.intentId
      ? await gw.consultar(p.intentId)
      : await this.procurarPeloPedido(p.orderId, gw);
    if (!mudou(p.status, r.status)) return p;
    // Aprovado: o cliente escolheu a forma NA maquininha (crédito/débito/voucher). A consulta já
    // traz a forma REAL por cima do placeholder (relatório de taxas fiel); sem ela, fica o que havia.
    const atualizado = await this.prisma.pointPayment.update({
      where: { id: p.id },
      data: {
        status: r.status,
        paymentId: r.paymentId ?? p.paymentId,
        tipo: r.tipo ?? p.tipo,
        bandeira: r.bandeira ?? p.bandeira,
      },
    });
    await this.registrar(atualizado, 'reconciliacao');
    return atualizado;
  }

  /** A criação ficou sem resposta (não há o id da cobrança): procura um pagamento deste pedido. */
  private async procurarPeloPedido(
    orderId: string,
    gw: MercadoPagoPointGateway,
  ): Promise<ConsultaPoint> {
    const pago = await gw.acharAprovadoPorPedido(orderId);
    return pago
      ? {
          status: 'approved',
          paymentId: pago.id,
          tipo: pago.tipo,
          bandeira: pago.bandeira,
        }
      : { status: 'pending' };
  }

  /** O que o totem pode ouvir: "aprovado" só se ninguém desistiu desta cobrança antes. */
  private async paraOTotem(p: Cobranca): Promise<PointView> {
    if (
      p.status === 'approved' &&
      !(await this.conferencia.avisar(p.orderId))
    ) {
      return { ...this._view(p), status: 'cancelled' };
    }
    return this._view(p);
  }

  private _view(p: Cobranca): PointView {
    return {
      id: p.id,
      // O totem não conhece "refunded" (deixaria o pedido preso): para ele, não há venda.
      status: p.status === 'refunded' ? 'cancelled' : p.status,
      amountCents: p.amountCents,
      tipo: p.tipo,
    };
  }
}

/**
 * O que o Mercado Pago diz muda o que está gravado? A cobrança com fim gravado não volta a
 * "pendente", e a aprovada só muda para "devolvida".
 */
function mudou(atual: string, novo: string): boolean {
  if (novo === atual) return false;
  if (atual === 'pending') return true;
  if (atual === 'approved') return novo === 'refunded';
  return novo === 'approved' || novo === 'refunded';
}
