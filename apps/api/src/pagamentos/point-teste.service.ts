import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant-context';
import {
  ErroOrdersPoint,
  MercadoPagoPointOrders,
  type OrderPoint,
  type TerminalPoint,
} from './psp/mercadopago-point.gateway';
import { PspResolver } from './psp/psp-resolver';

/** Toda cobrança de teste tem o `orderId` com este começo — é assim que se separa da venda. */
export const PREFIXO_TESTE = 'teste-';
/** O teste não segura a maquininha: sem pagar em 2 min, o MP expira a order. */
export const EXPIRACAO_TESTE = 'PT2M';
/** Os únicos valores que o teste aceita (R$ 1, 2 e 5). */
export const VALORES_TESTE = [100, 200, 500] as const;

/** Maquininha da conta + o totem da loja que a usa (se algum usa). */
export interface TerminalDoTeste extends TerminalPoint {
  totem: string | null;
}

/** A cobrança de teste como o admin enxerga (nunca o token nem a resposta crua do MP). */
export interface CobrancaTesteView {
  id: string;
  terminalId: string;
  valorCentavos: number;
  /** Situação da order no MP (created, at_terminal, processed, …) ou `nao_enviada`. */
  situacao: string;
  detalhe: string | null;
  forma: string | null;
  bandeira: string | null;
  criadoEm: string;
  mensagem?: string;
}

type Linha = Prisma.PointPaymentGetPayload<object>;

/** Situação da order → status gravado na `PointPayment` (o mesmo vocabulário do totem). */
export function statusDaOrder(situacao: string): string {
  switch (situacao) {
    case 'processed':
      return 'approved';
    case 'refunded':
      return 'refunded';
    case 'canceled':
    case 'expired':
      return 'cancelled';
    case 'failed':
      return 'error';
    default: // created | at_terminal | action_required
      return 'pending';
  }
}

/**
 * PointTesteService — a cobrança de TESTE do admin (Auto atendimentos › Testar
 * maquininha), pela Orders API: manda um valor pequeno para a maquininha
 * escolhida, acompanha, cancela e estorna. Serve para conferir uma maquininha
 * sem um totem — e para provar, em campo, que a cobrança chega sozinha.
 *
 * Não cria pedido nem vai ao Regem. A linha fica na `PointPayment` com o
 * `orderId` começando por `teste-` (journal e auditoria de cada passo) e SEM o
 * `paymentId`: o backfill da forma do cartão lê só as linhas com `paymentId`.
 */
@Injectable()
export class PointTesteService {
  private readonly logger = new Logger(PointTesteService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pspResolver: PspResolver,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Maquininhas da conta do Mercado Pago da loja, com o totem que usa cada uma. */
  async terminais(): Promise<TerminalDoTeste[]> {
    const orders = await this.orders();
    const lista = await this.mp(() => orders.listarTerminais());
    const totens = await this.prisma.dispositivo.findMany({
      where: { ativo: true, NOT: { pointDeviceId: null } },
      select: { nome: true, pointDeviceId: true },
    });
    return lista.map((t) => ({
      ...t,
      totem: totens.find((d) => d.pointDeviceId === t.id)?.nome ?? null,
    }));
  }

  /** Passa a maquininha para o modo PDV (o MP pede reiniciar depois). */
  async modoPdv(terminalId: string): Promise<{ ok: true; mensagem: string }> {
    const orders = await this.orders();
    await this.mp(() => orders.colocarEmModoPdv(terminalId));
    await this.auditoria.registrar({
      acao: 'point.terminal.modo_pdv',
      recurso: 'point_terminal',
      recursoId: terminalId,
    });
    return {
      ok: true,
      mensagem:
        'Pronto: a maquininha foi para o modo PDV. Reinicie a maquininha e depois clique em "Atualizar a lista".',
    };
  }

  /** Manda a cobrança de teste para a maquininha. */
  async criar(dto: {
    terminalId: string;
    valorCentavos: number;
  }): Promise<CobrancaTesteView> {
    if (!(VALORES_TESTE as readonly number[]).includes(dto.valorCentavos)) {
      throw new BadRequestException(
        'O teste aceita só R$ 1,00, R$ 2,00 ou R$ 5,00.',
      );
    }
    const orders = await this.orders();
    const orderId = `${PREFIXO_TESTE}${randomUUID()}`;

    // Grava ANTES de mandar ao MP: se a resposta se perder, a linha existe e
    // dá para saber o que aconteceu (nada de cobrança sem registro).
    const data = {
      orderId,
      deviceId: dto.terminalId,
      amountCents: dto.valorCentavos,
      tipo: 'teste',
      status: 'pending',
    } satisfies Omit<Prisma.PointPaymentUncheckedCreateInput, 'tenantId'>;
    const linha = await this.prisma.pointPayment.create({
      data: data as Prisma.PointPaymentUncheckedCreateInput,
    });
    await this.journal(linha, 'teste-criar');
    await this.auditoria.registrar({
      acao: 'point.teste.criar',
      recurso: 'point_payment',
      recursoId: linha.id,
      detalhe: { terminalId: dto.terminalId, valorCentavos: dto.valorCentavos },
    });

    let order: OrderPoint;
    try {
      order = await this.criarComUmaRepeticao(orders, {
        terminalId: dto.terminalId,
        valorCentavos: dto.valorCentavos,
        referencia: orderId,
        expiracao: EXPIRACAO_TESTE,
      });
    } catch (err) {
      const falhou = await this.prisma.pointPayment.update({
        where: { id: linha.id },
        data: { status: 'error' },
      });
      await this.journal(falhou, 'teste-erro');
      if (
        !(err instanceof ErroOrdersPoint) &&
        !(err instanceof HttpException)
      ) {
        // Sem resposta nem na repetição: a order PODE ter chegado à maquininha.
        this.logger.warn(
          `Orders API sem resposta ao criar o teste (empresa ${TenantContext.getTenantId()}): ${(err as Error)?.message ?? err}`,
        );
        throw new ServiceUnavailableException(
          'Não deu para confirmar o envio ao Mercado Pago. Se a cobrança aparecer na maquininha, cancele por lá; ela expira sozinha em 2 minutos.',
        );
      }
      throw this.traduzir(err);
    }

    const enviada = await this.prisma.pointPayment.update({
      where: { id: linha.id },
      data: { intentId: order.id, status: statusDaOrder(order.status) },
    });
    await this.journal(enviada, 'teste-enviada');
    return this.view(enviada, order);
  }

  /** Situação atual (consulta o MP e grava o que mudou). */
  async consultar(id: string): Promise<CobrancaTesteView> {
    const linha = await this.linhaDeTeste(id);
    if (!linha.intentId) return this.view(linha, null);
    const orders = await this.orders();
    const order = await this.mp(() => orders.consultarOrder(linha.intentId!));
    return this.view(await this.gravar(linha, order, 'teste-consulta'), order);
  }

  /** Cancela a cobrança enquanto ela não foi paga. */
  async cancelar(id: string): Promise<CobrancaTesteView> {
    const linha = await this.linhaDeTeste(id);
    if (!linha.intentId) {
      throw new ConflictException(
        'Esta cobrança não chegou ao Mercado Pago — não há o que cancelar.',
      );
    }
    const orders = await this.orders();
    const antes = await this.mp(() => orders.consultarOrder(linha.intentId!));
    if (antes.status !== 'created' && antes.status !== 'at_terminal') {
      throw new ConflictException(
        'A cobrança já terminou — não dá mais para cancelar.',
      );
    }
    const r = await this.mp(() =>
      orders.cancelarOrder(linha.intentId!, `${linha.orderId}-cancelar`),
    );
    await this.auditoria.registrar({
      acao: 'point.teste.cancelar',
      recurso: 'point_payment',
      recursoId: linha.id,
      detalhe: { resultado: r },
    });
    const depois = await this.mp(() => orders.consultarOrder(linha.intentId!));
    const atual = await this.gravar(linha, depois, 'teste-cancelar');
    return {
      ...this.view(atual, depois),
      mensagem:
        r === 'pedido_aceito'
          ? 'A maquininha já tinha pego a cobrança: o cancelamento foi pedido e vale quando ela confirmar.'
          : 'Cobrança cancelada.',
    };
  }

  /** Estorna (devolve ao cartão) a cobrança de teste paga. */
  async estornar(id: string): Promise<CobrancaTesteView> {
    const linha = await this.linhaDeTeste(id);
    if (!linha.intentId) {
      throw new ConflictException(
        'Esta cobrança não chegou ao Mercado Pago — não há o que estornar.',
      );
    }
    const orders = await this.orders();
    const antes = await this.mp(() => orders.consultarOrder(linha.intentId!));
    if (antes.status !== 'processed') {
      throw new ConflictException('Só dá para estornar uma cobrança paga.');
    }
    const order = await this.mp(() =>
      orders.reembolsarOrder(linha.intentId!, `${linha.orderId}-estorno`),
    );
    await this.auditoria.registrar({
      acao: 'point.teste.estornar',
      recurso: 'point_payment',
      recursoId: linha.id,
      detalhe: { valorCentavos: linha.amountCents },
    });
    // O estorno devolve a order já `refunded`; se vier outra coisa, vale a consulta seguinte.
    const atual = await this.gravar(linha, order, 'teste-estorno');
    return {
      ...this.view(atual, order),
      mensagem:
        'Estorno pedido ao Mercado Pago. O valor volta ao cartão no prazo do banco.',
    };
  }

  // ── internos ──────────────────────────────────────────────────────────────

  private async orders(): Promise<MercadoPagoPointOrders> {
    const token = await this.pspResolver.tokenMercadoPago();
    if (!token) {
      throw new BadRequestException(
        'Configure o Access Token do Mercado Pago na integração antes de testar a maquininha.',
      );
    }
    return new MercadoPagoPointOrders(token);
  }

  /**
   * Criar a order com UMA repetição quando a chamada cai sem resposta (rede,
   * prazo): a chave de idempotência é a mesma, então o MP devolve a order já
   * criada em vez de criar outra. Resposta com erro do MP não se repete.
   */
  private async criarComUmaRepeticao(
    orders: MercadoPagoPointOrders,
    input: Parameters<MercadoPagoPointOrders['criarOrder']>[0],
  ): Promise<OrderPoint> {
    try {
      return await orders.criarOrder(input);
    } catch (err) {
      if (err instanceof ErroOrdersPoint) throw err;
      return orders.criarOrder(input);
    }
  }

  /** Só a linha de TESTE desta empresa (a venda do totem nunca passa por aqui). */
  private async linhaDeTeste(id: string): Promise<Linha> {
    const linha = await this.prisma.pointPayment.findFirst({
      where: { id, orderId: { startsWith: PREFIXO_TESTE } },
    });
    if (!linha)
      throw new NotFoundException('Cobrança de teste não encontrada.');
    return linha;
  }

  /** Grava a situação e a forma real quando mudam (com a linha no journal). */
  private async gravar(
    linha: Linha,
    order: OrderPoint,
    origem: string,
  ): Promise<Linha> {
    const status = statusDaOrder(order.status);
    const forma =
      order.forma && order.forma !== linha.tipo ? order.forma : null;
    if (status === linha.status && !forma) return linha;
    const atual = await this.prisma.pointPayment.update({
      where: { id: linha.id },
      data: {
        status,
        ...(forma ? { tipo: forma, bandeira: order.bandeira } : {}),
      },
    });
    await this.journal(atual, origem);
    return atual;
  }

  /** Journal append-only (best-effort, como o do totem). */
  private async journal(p: Linha, origem: string): Promise<void> {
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
      /* journal é best-effort — não derruba o teste */
    }
  }

  /** Chama o MP e devolve a recusa em português (sem o 401 cru, que desloga o admin). */
  private async mp<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw this.traduzir(err);
    }
  }

  private traduzir(err: unknown): HttpException {
    if (err instanceof HttpException) return err;
    const empresa = TenantContext.getTenantId();
    if (!(err instanceof ErroOrdersPoint)) {
      this.logger.warn(
        `Orders API sem resposta (empresa ${empresa}): ${(err as Error)?.message ?? err}`,
      );
      return new ServiceUnavailableException(
        'O Mercado Pago não respondeu. Tente de novo em instantes.',
      );
    }
    this.logger.warn(
      `Orders API recusou (empresa ${empresa}): ${err.status} ${err.codigo ?? '-'}`,
    );
    switch (err.codigo) {
      case 'already_queued_order_for_terminal':
        return new ConflictException(
          'Esta maquininha já tem uma cobrança esperando. Cancele na maquininha ou espere ela expirar (até 2 minutos) e tente de novo.',
        );
      case 'forbidden_checking_terminal_owner':
        return new BadRequestException(
          'Esta maquininha não é da conta do Mercado Pago ligada ao GoGeM.',
        );
      case 'minimum_amount_not_met':
        return new BadRequestException(
          'O Mercado Pago não aceita um valor tão baixo. Escolha um valor maior.',
        );
      case 'terminal_not_allowed_action':
        return new BadRequestException(
          'O Mercado Pago não deixa mudar o modo desta maquininha pela API. Mude na própria maquininha: Mais opções › Configurações › Modo de vinculação.',
        );
      case 'store_pos_not_found':
        return new BadRequestException(
          'A maquininha não está ligada a uma loja e a um caixa do Mercado Pago. Faça o login nela de novo, escolhendo a loja e o caixa.',
        );
      case 'cannot_cancel_order':
        return new ConflictException(
          'O Mercado Pago não deixou cancelar pela API (a maquininha já está processando, ou o software dela não é o mais novo). Cancele na própria maquininha.',
        );
      case 'order_already_canceled':
        return new ConflictException('A cobrança já estava cancelada.');
      case 'order_already_refunded':
      case 'refund_in_progress':
        return new ConflictException('O estorno desta cobrança já foi pedido.');
      case 'order_payment_not_yet_enabled_for_refund':
        return new ConflictException(
          'O Mercado Pago ainda não liberou o estorno deste pagamento. Tente de novo em alguns minutos.',
        );
      case 'insufficient_money_for_refund':
        return new ConflictException(
          'A conta do Mercado Pago não tem saldo para estornar agora.',
        );
      case 'order_not_found':
        return new NotFoundException('O Mercado Pago não achou esta cobrança.');
    }
    if (err.status === 412) {
      return new ConflictException(
        'Este caixa do Mercado Pago já tem outra maquininha no modo PDV. Ligue esta maquininha a outro caixa.',
      );
    }
    if (err.status === 401) {
      return new BadRequestException(
        'O Mercado Pago recusou o Access Token da loja. Confira a integração do Mercado Pago.',
      );
    }
    if (err.status >= 500) {
      return new ServiceUnavailableException(
        `O Mercado Pago está com erro agora (${err.status}). Tente de novo em instantes.`,
      );
    }
    return new BadRequestException(
      `O Mercado Pago recusou (${err.status}${err.codigo ? ` · ${err.codigo}` : ''}).`,
    );
  }

  private view(l: Linha, order: OrderPoint | null): CobrancaTesteView {
    return {
      id: l.id,
      terminalId: l.deviceId,
      valorCentavos: l.amountCents,
      situacao: order?.status || (l.intentId ? l.status : 'nao_enviada'),
      detalhe: order?.statusDetail ?? null,
      forma: order?.forma ?? (l.tipo !== 'teste' ? l.tipo : null),
      bandeira: order?.bandeira ?? l.bandeira,
      criadoEm: l.createdAt.toISOString(),
    };
  }
}
