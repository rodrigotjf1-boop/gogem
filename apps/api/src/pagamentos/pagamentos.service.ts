import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant-context';
import { ConferenciaRegistro } from './conferencia-registro.service';
import { CriarPixDto } from './dto/criar-pix.dto';
import { PspGateway, PspSemRespostaError } from './psp/psp-gateway';
import { PspResolver, type AvisoMercadoPago } from './psp/psp-resolver';
import { parseMercadoPagoWebhook } from './psp/mercadopago-psp.gateway';

/** Cobrança PIX como o totem enxerga (nunca expõe credencial/pspRef). */
export interface PixChargeView {
  id: string;
  status: string;
  copiaECola: string | null;
  qrImage: string | null;
  expiresAt: Date | null;
  amountCents: number;
}

type Cobranca = Prisma.PixChargeGetPayload<object>;

/**
 * PagamentosService — PIX via PSP (F8). Multi-tenant pelo middleware do Prisma
 * (as queries em modelo scoped já entram com o tenant do contexto — o device
 * abre o contexto pelo X-Device-Token). O webhook (sem contexto) roda em
 * runAsSystem e casa a cobrança pelo `pspRef` cross-tenant.
 *
 * O dinheiro é conferido até o fim (`ConferenciaRegistro`): o QR continua valendo no celular do
 * cliente depois de o totem desistir. Por isso "vencida" quem diz é o Mercado Pago, não o relógio,
 * e o pagamento que aparece depois é devolvido pela rotina.
 */
@Injectable()
export class PagamentosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pspResolver: PspResolver,
    private readonly conferencia: ConferenciaRegistro,
  ) {}

  /** Cria (ou reaproveita) a cobrança do pedido. Idempotente por orderId. */
  async criarPix(dto: CriarPixDto, totemId?: string): Promise<PixChargeView> {
    const existente = await this.prisma.pixCharge.findFirst({
      where: { orderId: dto.orderId },
    });
    // Já aprovado (ou já devolvido), ou pendente e ainda válido → devolve o mesmo QR.
    if (
      existente &&
      (existente.status === 'approved' ||
        existente.status === 'refunded' ||
        (existente.status === 'pending' && !venceu(existente)))
    ) {
      return this.paraOTotem(existente);
    }

    const psp = await this.pspResolver.resolver();
    const criado = await psp.criarPix({
      amountCents: dto.amountCents,
      orderId: dto.orderId,
      descricao: dto.descricao,
      cpfCnpj: dto.cpfCnpj,
    });

    const dados = {
      amountCents: dto.amountCents,
      status: 'pending',
      psp: psp.nome,
      pspRef: criado.pspRef,
      copiaECola: criado.copiaECola,
      qrImage: criado.qrImage,
      expiresAt: criado.expiresAt,
    };
    const charge = existente
      ? await this.prisma.pixCharge.update({
          where: { id: existente.id },
          data: dados,
        })
      : await this.prisma.pixCharge.create({
          data: {
            orderId: dto.orderId,
            ...dados,
          } as Prisma.PixChargeUncheckedCreateInput,
        });
    // O QR de teste (sandbox) aprova sozinho: não há dinheiro a conferir.
    if (psp.nome !== 'sandbox') {
      await this.conferencia.abrir({
        orderId: dto.orderId,
        meio: 'pix',
        amountCents: dto.amountCents,
        dispositivoId: totemId,
      });
    }
    return this._view(charge);
  }

  /** Status atual (re-consulta o PSP se ainda pendente). */
  async statusPix(id: string): Promise<PixChargeView> {
    const charge = await this.prisma.pixCharge.findFirst({ where: { id } });
    if (!charge) throw new NotFoundException('Cobrança PIX não encontrada.');
    return this.paraOTotem(await this._reconciliar(charge));
  }

  /** F10: status PIX por orderId (recuperação no boot). null = não há. */
  async statusPixPorOrder(
    orderId: string,
    totemId?: string,
  ): Promise<PixChargeView | null> {
    const charge = await this.prisma.pixCharge.findFirst({
      where: { orderId },
    });
    if (!charge) return null;
    const c = await this._reconciliar(charge);
    const vale =
      c.status !== 'approved' ||
      c.psp === 'sandbox' || // o de teste não abre conferência
      (await this.conferencia.avisarNaRecuperacao('pix', c, totemId));
    return { ...this._view(c), ...(vale ? {} : { status: 'cancelled' }) };
  }

  /**
   * O totem desistiu do PIX (o cliente cancelou, ou o tempo acabou): o QR deixa de valer na hora.
   *
   * Quem responde "pago" ou "cancelado" é o Mercado Pago — pago no último segundo, o totem recebe
   * `approved` e conclui a venda. Sem resposta dele, conta como desistência: se o dinheiro aparecer,
   * a rotina devolve.
   */
  async cancelarPix(id: string): Promise<PixChargeView> {
    const charge = await this.prisma.pixCharge.findFirst({ where: { id } });
    if (!charge) throw new NotFoundException('Cobrança PIX não encontrada.');
    const c = await this.cancelarNoPsp(charge);
    if (c.status === 'approved') return this.paraOTotem(c);
    await this.conferencia.desistir(
      c.orderId,
      'O totem cancelou ou o tempo acabou',
    );
    return { ...this._view(c), status: 'cancelled' };
  }

  /**
   * Webhook do PSP: casa por pspRef (cross-tenant, runAsSystem) e re-consulta o
   * status DENTRO do contexto do tenant da cobrança (para usar as credenciais
   * dele). Nunca confia no corpo — só extrai a referência.
   */
  async webhook(
    body: unknown,
    query: Record<string, unknown>,
    cabecalhos: Omit<AvisoMercadoPago, 'query'> = {},
  ): Promise<{ ok: true }> {
    const parsed = parseMercadoPagoWebhook(body, query);
    if (!parsed) return { ok: true };
    // O contexto da empresa fica FORA do de sistema: dentro dele o filtro por empresa não vale, e
    // a credencial e a assinatura lidas podiam ser as de outra loja.
    const charge = await TenantContext.runAsSystem(
      async () =>
        await this.prisma.pixCharge.findFirst({
          where: { pspRef: parsed.pspRef },
        }),
    );
    if (!charge) return { ok: true };
    await TenantContext.run({ tenantId: charge.tenantId }, async () => {
      // Assinatura ANTES de qualquer consulta ao Mercado Pago (401 se falhar).
      await this.pspResolver.conferirAviso(
        { ...cabecalhos, query },
        parsed.pspRef,
      );
      const c = await this._reconciliar(charge, { forcar: true });
      if (c.status === 'approved') {
        await this.conferencia.apareceuPaga(c.orderId);
      }
    });
    return { ok: true };
  }

  // ─── Para a rotina da conferência ──────────────────────────────────────────

  /** Pergunta de novo ao PSP, mesmo com um fim já gravado aqui. `null` = sem resposta. */
  async reconsultar(orderId: string): Promise<string | null> {
    const c = await this.prisma.pixCharge.findFirst({ where: { orderId } });
    if (!c) return 'error';
    if (c.status === 'refunded') return c.status;
    try {
      return (await this.consultarEGravar(c)).status;
    } catch (e) {
      if (e instanceof PspSemRespostaError) return null;
      throw e;
    }
  }

  /** Cancela o QR abandonado e devolve a situação que ficou (`approved` = foi pago antes). */
  async cancelarAbandonada(orderId: string): Promise<string> {
    const c = await this.prisma.pixCharge.findFirst({ where: { orderId } });
    return c ? (await this.cancelarNoPsp(c)).status : 'cancelled';
  }

  private async cancelarNoPsp(c: Cobranca): Promise<Cobranca> {
    if (c.status !== 'pending' || !c.pspRef) return c;
    try {
      const psp = await this.pspDa(c);
      return await this.gravar(c, await psp.cancelarPix(c.pspRef));
    } catch (e) {
      if (e instanceof PspSemRespostaError) return c;
      throw e;
    }
  }

  /** O mesmo que `consultarEGravar`, sem erro quando o PSP não responde (fica como está). */
  private async _reconciliar(
    c: Cobranca,
    opcoes: { forcar?: boolean } = {},
  ): Promise<Cobranca> {
    if (c.status === 'refunded') return c;
    if (c.status !== 'pending' && !opcoes.forcar) return c;
    try {
      return await this.consultarEGravar(c);
    } catch (e) {
      if (e instanceof PspSemRespostaError) return c;
      throw e;
    }
  }

  private async consultarEGravar(c: Cobranca): Promise<Cobranca> {
    if (!c.pspRef) return c;
    const psp = await this.pspDa(c);
    return this.gravar(c, await psp.consultar(c.pspRef));
  }

  /**
   * O PSP DESTA cobrança. Com a conta do Mercado Pago desligada, o resolvedor cai no sandbox — que
   * não conhece a cobrança e a daria por perdida. Aí não se sabe: é "sem resposta".
   */
  private async pspDa(c: Cobranca): Promise<PspGateway> {
    const psp = await this.pspResolver.resolver();
    if (psp.nome === 'sandbox' && c.psp !== 'sandbox') {
      throw new PspSemRespostaError(
        'A conta do Mercado Pago desta cobrança não está ligada agora.',
      );
    }
    return psp;
  }

  /** Só grava o que muda: a cobrança com fim não volta a pendente; a aprovada só vira devolvida. */
  private async gravar(c: Cobranca, status: string): Promise<Cobranca> {
    const muda =
      c.status === 'pending'
        ? status !== 'pending'
        : c.status === 'approved'
          ? status === 'refunded'
          : status === 'approved' || status === 'refunded';
    if (!muda) return c;
    return this.prisma.pixCharge.update({
      where: { id: c.id },
      data: { status },
    });
  }

  /** O que o totem pode ouvir: "aprovado" só se ninguém desistiu desta cobrança antes. */
  private async paraOTotem(c: Cobranca): Promise<PixChargeView> {
    if (
      c.status === 'approved' &&
      !(await this.conferencia.avisar(c.orderId))
    ) {
      return { ...this._view(c), status: 'cancelled' };
    }
    return this._view(c);
  }

  private _view(c: Cobranca): PixChargeView {
    return {
      id: c.id,
      status: statusParaOTotem(c),
      copiaECola: c.copiaECola,
      qrImage: c.qrImage,
      expiresAt: c.expiresAt,
      amountCents: c.amountCents,
    };
  }
}

function venceu(c: { expiresAt: Date | null }): boolean {
  return !!c.expiresAt && c.expiresAt <= new Date();
}

/** O totem não conhece `refunded`; e o QR vencido, para ele, venceu — mesmo sem o fim confirmado. */
function statusParaOTotem(c: Cobranca): string {
  if (c.status === 'refunded') return 'cancelled';
  return c.status === 'pending' && venceu(c) ? 'expired' : c.status;
}
