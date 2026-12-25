import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { RegemConfigResolver } from '../integracoes/regem/regem-config.resolver';
import {
  ConferenciaRegistro,
  type Conferencia,
  type DepoisDaRecusa,
  type MeioDaCobranca,
} from './conferencia-registro.service';
import {
  PspRecusouError,
  PspSemRespostaError,
  situacaoDoEstorno,
  type PspGateway,
  type SituacaoDoEstorno,
} from './psp/psp-gateway';
import { PspResolver } from './psp/psp-resolver';

/** Detalhe do estorno (para o Regem imprimir a comanda / o admin exibir). */
export interface EstornoResultado {
  /**
   * true = o dinheiro volta pelo Mercado Pago (pedido aceito, ou sem resposta e o GoGeM o repete até
   * sair); false = dinheiro, sem pagamento eletrônico, ou recusado (ver `situacao`).
   */
  feito: boolean;
  /**
   * Em que pé está. Com `feito: false`: `negado` = o Mercado Pago recusou e quem devolve é o balcão;
   * `processando` = recusou agora e o GoGeM ainda tenta (só ao Regem): o balcão NÃO devolve.
   */
  situacao?: SituacaoDoEstorno;
  /** credito | debito | voucher | pix | dinheiro | desconhecido. */
  meio: string;
  valorCentavos: number;
  /** id do estorno no MP (quando eletrônico). */
  refundId?: string;
  mensagem: string;
}

export interface CancelamentoResultado {
  status: 'cancelado';
  /**
   * `null` = servidor da loja sem pagamento eletrônico na nuvem (nada a estornar nem a
   * registrar aqui).
   */
  pedidoId: string | null;
  estorno: EstornoResultado;
}

/** O painel do GoGeM pode cancelar os pedidos desta loja? */
export interface RegraCancelamento {
  noPainel: boolean;
  /** Por que não (vai na tela e na recusa da rota). */
  mensagem: string | null;
}

/**
 * Decisão do dono (25/09/2026): com a integração do Regem ATIVA, cancelamento é feito NO
 * REGEM. O Regem desfaz a venda (caixa, estoque, cozinha, nota) e avisa o GoGeM em
 * `POST /sync/regem/pedido-cancelado`, que estorna o cartão/PIX. Cancelar pelo painel do
 * GoGeM devolvia o dinheiro e deixava a venda valendo no Regem (ERR-016).
 */
export const MSG_CANCELAMENTO_NO_REGEM =
  'Loja integrada ao Regem: o cancelamento é feito no Regem, que avisa o GoGeM para estornar o cartão/PIX.';

/** De onde vem o cancelamento feito no Regem (`regem-fiscal`, a venda sem nota, é outro caso). */
const ORIGEM_REGEM = 'regem';
/** O gerente, no painel do GoGeM: é ele a pessoa que decide pedir de novo. */
const ORIGEM_PAINEL = 'admin';

const MSG_AINDA_TENTANDO =
  'O GoGeM continua tentando e avisa em Cupons — não devolva no caixa antes disso.';

function jaEstornado(meio: string, valorCentavos: number): EstornoResultado {
  return {
    feito: true,
    meio,
    valorCentavos,
    mensagem: 'Estorno já solicitado ao Mercado Pago anteriormente.',
  };
}

/**
 * Até quando, depois do pagamento, o TOTEM ainda pode pedir o estorno. O painel não tem prazo
 * (é o gerente, com login); o totem tem — o token do aparelho mora nele, e sem prazo quem o
 * extraísse poderia estornar o histórico inteiro de vendas. 72 h cobrem um fim de semana com
 * o servidor da loja fora (a fila do totem reenvia a venda e só então sabe da nota).
 */
export const PRAZO_ESTORNO_TOTEM_MS = 72 * 60 * 60 * 1000;

/** Opções do estorno por `orderId`. */
export interface EstornoPorOrderOpcoes {
  /** Prazo máximo desde o pagamento (só o caminho do totem passa). */
  prazoMs?: number;
  /** Etapa que falhou (vai para a auditoria). */
  etapa?: string;
  /**
   * Servidor da loja: a nuvem não tem o pedido (ele nasceu no Regem da loja). Estes dados
   * compõem o registro cancelado que o relatório do GoGeM mostra.
   */
  registro?: {
    dispositivoId?: string | null;
    senha?: number | null;
    itens?: unknown[];
  };
}

/** O pagamento eletrônico de um pedido (cartão na Point ou PIX), se houver. */
interface PagamentoDoPedido {
  meio: string;
  valorCentavos: number;
  criadoEm: Date;
}

/** O pagamento que pode voltar ao cliente: já aprovado (ou já devolvido) no Mercado Pago. */
interface AlvoDoEstorno {
  tabela: MeioDaCobranca;
  id: string;
  paymentId: string;
  status: string;
  /** credito | debito | voucher | pix. */
  meio: string;
  valorCentavos: number;
  /** QR de teste (sandbox): não há dinheiro nem o que acompanhar. */
  bancada: boolean;
}

/** Como o Mercado Pago recebeu o pedido de estorno. */
type TentativaDeEstorno =
  | { como: 'aceito'; refundId: string; situacao: SituacaoDoEstorno }
  | { como: 'sem_resposta'; motivo: string }
  | { como: 'recusado'; motivo: string };

/** Como terminou um pedido de estorno da rotina (`sem_resposta` = ela repete com a mesma chave). */
export type EstornoDaRotina = 'aceito' | 'sem_resposta' | DepoisDaRecusa;

/** O que a rotina encontrou ao tomar um pagamento sem venda para devolver. */
export type TomadaParaDevolver = 'tomado' | 'vendido' | 'em_andamento';

/** "R$ 103,00" para os avisos (o valor sai do inteiro em centavos). */
export function emReais(centavos: number): string {
  return `R$ ${Math.floor(centavos / 100)},${String(centavos % 100).padStart(2, '0')}`;
}

/**
 * Cancelamento de pedido do totem COM estorno eletrônico (só TOTAL).
 *
 * Fonte única usada pelos pontos de entrada:
 *  - Admin (relatórios): `POST /relatorios/pedidos/:id/cancelar` (JWT gerente).
 *  - Regem: `POST /sync/regem/pedido-cancelado` (X-Sync-Token).
 *  - Totem: `POST /pagamentos/estorno` (X-Device-Token) — a nota não saiu ou o cupom
 *    fiscal não imprimiu; no servidor da loja chega pelo repasse do Regem.
 *  - Venda na nuvem: o Regem respondeu `nao_emitida` (o `VendasService` estorna na hora).
 *
 * Cartão (Point) / PIX aprovados → estorna no Mercado Pago (`reembolsar`, o
 * GoGeM detém o token). Dinheiro (retirada a receber) → só marca cancelado (a
 * devolução é em espécie no balcão). Idempotente: pedido já cancelado não
 * re-estorna. O `X-Idempotency-Key` do refund evita estorno duplicado no MP.
 *
 * "Pedido" não é "devolvido": todo estorno entra na conferência, que consulta o Mercado Pago até
 * confirmar que o dinheiro voltou — e repete sozinha o pedido que ficou sem resposta.
 */
@Injectable()
export class CancelamentoService {
  private readonly logger = new Logger(CancelamentoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly psp: PspResolver,
    private readonly auditoria: AuditoriaService,
    private readonly regem: RegemConfigResolver,
    private readonly conferencia: ConferenciaRegistro,
  ) {}

  /** Cancela por id do Pedido (sem regra de integração — ver `cancelarPeloPainel`). */
  async cancelarPorId(
    id: string,
    motivo: string,
    origem: string,
  ): Promise<CancelamentoResultado> {
    const pedido = await this.prisma.pedido.findFirst({ where: { id } });
    if (!pedido) throw new NotFoundException('Pedido não encontrado.');
    return this.executar(pedido, motivo, origem);
  }

  /**
   * A regra do cancelamento pelo painel. "Integrada" é o mesmo critério da venda e da
   * publicação: a loja cujas vendas vão para o Regem (o resolver acha a configuração).
   */
  async regraCancelamento(): Promise<RegraCancelamento> {
    const integrada = await this.regem.resolve().then(
      () => true,
      () => false,
    );
    return integrada
      ? { noPainel: false, mensagem: MSG_CANCELAMENTO_NO_REGEM }
      : { noPainel: true, mensagem: null };
  }

  /**
   * Cancelamento pelo PAINEL (relatórios). Loja integrada ao Regem → 409: cancela-se no
   * Regem (ERR-016). A regra mora AQUI — o painel só esconde o botão.
   */
  async cancelarPeloPainel(
    id: string,
    motivo: string,
  ): Promise<CancelamentoResultado> {
    const regra = await this.regraCancelamento();
    if (!regra.noPainel) throw new ConflictException(regra.mensagem);
    return this.cancelarPorId(id, motivo, 'admin');
  }

  /**
   * Cancela por idempotencyKey (ou regemComandaId) — o cancelamento feito NO REGEM
   * (`POST /sync/regem/pedido-cancelado`).
   *
   * No servidor da loja a nuvem não tem o pedido (a venda mora no Regem da loja), só o
   * PAGAMENTO: aí o estorno vai pelo `orderId` (= idempotencyKey) e o pedido nasce aqui já
   * cancelado, para o relatório. Antes esse caso respondia 404 e o cartão não era estornado
   * (ERR-026). Sem pagamento eletrônico na nuvem, responde com `feito: false` — nada a
   * estornar aqui (dinheiro devolve-se no balcão).
   */
  async cancelarPorChave(
    chave: { idempotencyKey?: string; regemComandaId?: string },
    motivo: string,
    origem: string,
  ): Promise<CancelamentoResultado> {
    const where: Prisma.PedidoWhereInput | null = chave.idempotencyKey
      ? { idempotencyKey: chave.idempotencyKey }
      : chave.regemComandaId
        ? { regemComandaId: chave.regemComandaId }
        : null;
    if (!where) {
      throw new BadRequestException(
        'Informe idempotencyKey ou regemComandaId.',
      );
    }
    const pedido = await this.prisma.pedido.findFirst({ where });
    if (pedido) return this.executar(pedido, motivo, origem);
    // Só pela comanda do Regem não há como achar o pagamento: é a chave do totem que o liga.
    if (!chave.idempotencyKey) {
      throw new NotFoundException('Pedido não encontrado.');
    }
    const r = await this.estornarPorOrder(chave.idempotencyKey, motivo, origem);
    return { status: 'cancelado', pedidoId: r.pedidoId, estorno: r.estorno };
  }

  /**
   * Estorno pelo `orderId` do pagamento (= uuid do pedido no totem).
   *
   * É o caminho do resultado fiscal: pagamento aprovado, mas a nota não saiu (`nao_emitida`)
   * ou o cupom fiscal não imprimiu. O Regem já desfez a venda do lado dele; aqui o dinheiro
   * volta ao cliente e o motivo fica no relatório. Funciona nos DOIS modos:
   *  - nuvem: existe o `Pedido` → cancela com o motivo e estorna;
   *  - servidor da loja: a nuvem só conhece o PAGAMENTO (a venda mora no Regem da loja) →
   *    estorna e cria o pedido já cancelado, para o relatório do GoGeM registrar o motivo.
   * Idempotente: pedir de novo não estorna duas vezes nem duplica o registro.
   */
  async estornarPorOrder(
    orderId: string,
    motivo: string,
    origem: string,
    opcoes: EstornoPorOrderOpcoes = {},
  ): Promise<{ pedidoId: string | null; estorno: EstornoResultado }> {
    const pagamento = await this.pagamentoDe(orderId);
    if (
      opcoes.prazoMs &&
      pagamento &&
      Date.now() - pagamento.criadoEm.getTime() > opcoes.prazoMs
    ) {
      throw new UnprocessableEntityException(
        'Pagamento antigo demais para o estorno pelo totem — cancele pelo painel (Relatórios).',
      );
    }

    const pedido = await this.prisma.pedido.findFirst({
      where: { idempotencyKey: orderId },
    });
    if (pedido) {
      const r = await this.executar(pedido, motivo, origem, opcoes.etapa);
      return { pedidoId: r.pedidoId, estorno: r.estorno };
    }
    if (!pagamento) {
      // Nada foi cobrado na nuvem com este orderId (ex.: TEF direto no pinpad): o GoGeM não
      // tem como devolver. Sem registro — não há venda nem pagamento para contar.
      return {
        pedidoId: null,
        estorno: {
          feito: false,
          meio: 'desconhecido',
          valorCentavos: 0,
          mensagem:
            'Nenhum pagamento eletrônico do GoGeM encontrado para este pedido — estorno manual.',
        },
      };
    }

    const estorno = await this.estornar(
      orderId,
      pagamento.valorCentavos,
      origem,
    );
    const registrado = await this.registrarCancelado(
      orderId,
      motivo,
      pagamento,
      opcoes.registro,
    );
    await this.auditoria.registrar({
      acao: 'pedido.cancelar',
      recurso: 'pedido',
      recursoId: registrado?.id ?? orderId,
      detalhe: { motivo, origem, etapa: opcoes.etapa, orderId, estorno },
    });
    return { pedidoId: registrado?.id ?? null, estorno };
  }

  /** O pagamento eletrônico do pedido na nuvem (Point ou PIX), em qualquer status. */
  private async pagamentoDe(
    orderId: string,
  ): Promise<PagamentoDoPedido | null> {
    const point = await this.prisma.pointPayment.findFirst({
      where: { orderId },
    });
    if (point) {
      return {
        meio: point.tipo ?? 'credito',
        valorCentavos: point.amountCents,
        criadoEm: point.createdAt,
      };
    }
    const pix = await this.prisma.pixCharge.findFirst({ where: { orderId } });
    if (pix) {
      return {
        meio: 'pix',
        valorCentavos: pix.amountCents,
        criadoEm: pix.createdAt,
      };
    }
    return null;
  }

  /**
   * Servidor da loja: o pedido nasce na nuvem JÁ cancelado, com o motivo — é assim que o
   * estorno aparece no relatório do GoGeM (a venda em si mora no Regem da loja). Corrida com
   * outro pedido de estorno do mesmo `orderId`: a unique `(tenant, idempotencyKey)` barra o
   * segundo, que devolve o registro do primeiro.
   */
  private async registrarCancelado(
    orderId: string,
    motivo: string,
    pagamento: PagamentoDoPedido,
    registro?: EstornoPorOrderOpcoes['registro'],
  ): Promise<{ id: string } | null> {
    const data = {
      idempotencyKey: orderId,
      status: 'cancelado',
      canceladoEm: new Date(),
      canceladoMotivo: motivo,
      dispositivoId: registro?.dispositivoId ?? null,
      senhaLocal: registro?.senha ?? null,
      itens: (registro?.itens ?? []) as Prisma.InputJsonValue,
      pagamentos: [
        { forma: pagamento.meio, valor: pagamento.valorCentavos },
      ] as Prisma.InputJsonValue,
      totalCentavos: pagamento.valorCentavos,
    } satisfies Omit<Prisma.PedidoUncheckedCreateInput, 'tenantId'>;
    try {
      return await this.prisma.pedido.create({
        data: data as Prisma.PedidoUncheckedCreateInput,
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return this.prisma.pedido.findFirst({
          where: { idempotencyKey: orderId },
        });
      }
      throw err;
    }
  }

  private async executar(
    pedido: {
      id: string;
      idempotencyKey: string;
      status: string;
      totalCentavos: number;
    },
    motivo: string,
    origem: string,
    etapa?: string,
  ): Promise<CancelamentoResultado> {
    // Já cancelado: devolve o estado REAL do pagamento. Estornado → feito (sem chamar o MP);
    // aprovado com um estorno anterior que falhou → tenta de novo (o `X-Idempotency-Key`
    // do refund impede estorno em dobro). Antes respondia "já estava cancelado" com
    // feito=false, e quem pediu entendia que o dinheiro não tinha voltado.
    if (pedido.status === 'cancelado') {
      const estorno = await this.estornar(
        pedido.idempotencyKey,
        pedido.totalCentavos,
        origem,
      );
      if (estorno.refundId) {
        // O estorno saiu AGORA (o da primeira vez tinha falhado): fica na trilha.
        await this.auditoria.registrar({
          acao: 'pedido.estornar',
          recurso: 'pedido',
          recursoId: pedido.id,
          detalhe: { motivo, origem, etapa, estorno },
        });
      }
      return { status: 'cancelado', pedidoId: pedido.id, estorno };
    }

    const estorno = await this.estornar(
      pedido.idempotencyKey,
      pedido.totalCentavos,
      origem,
    );

    // Marca cancelado mesmo se o estorno falhar (o Regem já cancelou o lado dele;
    // o `estorno.feito=false` avisa que o refund não saiu, e a `situacao` diz quem resolve).
    await this.prisma.pedido.update({
      where: { id: pedido.id },
      data: {
        status: 'cancelado',
        canceladoEm: new Date(),
        canceladoMotivo: motivo,
      },
    });
    await this.auditoria.registrar({
      acao: 'pedido.cancelar',
      recurso: 'pedido',
      recursoId: pedido.id,
      detalhe: { motivo, origem, etapa, estorno },
    });
    return { status: 'cancelado', pedidoId: pedido.id, estorno };
  }

  // ─── O estorno ─────────────────────────────────────────────────────────────

  /**
   * Estorna o pagamento eletrônico aprovado (cartão Point ou PIX), só total, a pedido de uma pessoa
   * ou do totem. A resposta decide quem devolve:
   *  - aceito, ou SEM RESPOSTA → `feito: true`: volta pelo Mercado Pago (a rotina repete com a mesma
   *    chave até ele responder). Mandar o balcão devolver aqui pagaria duas vezes quando o pedido,
   *    na verdade, tinha chegado lá;
   *  - RECUSADO → `feito: false`: quem devolve é o balcão, e a rotina não tenta mais. No cancelamento
   *    feito no Regem é ao contrário: ele diz ao operador que o pedido se repete sozinho, então a rotina
   *    tenta de novo.
   * Os dois repetem o pedido quando a resposta se perde (o Regem, por dias): com o caso já nas mãos de uma
   * pessoa, só ouvem isso. Pedir outra vez ao Mercado Pago devolveria também o que o balcão já devolveu.
   */
  private async estornar(
    orderId: string,
    totalCentavos: number,
    origem: string,
  ): Promise<EstornoResultado> {
    const alvo = await this.alvoDoEstorno(orderId);
    if (!alvo) {
      // Dinheiro / sem pagamento eletrônico aprovado.
      return {
        feito: false,
        meio: 'dinheiro',
        valorCentavos: totalCentavos,
        mensagem:
          'Sem pagamento eletrônico a estornar (dinheiro/retirada — devolver no balcão).',
      };
    }
    // Já estornado (pelo totem, pelo admin ou pelo Regem): é SUCESSO, não "sem pagamento
    // eletrônico" — antes, pedir de novo dizia ao operador para devolver no balcão um
    // dinheiro que já tinha voltado para o cartão.
    if (alvo.status === 'refunded') {
      return jaEstornado(alvo.meio, alvo.valorCentavos);
    }

    const base = { meio: alvo.meio, valorCentavos: alvo.valorCentavos };
    const recusa =
      origem === ORIGEM_PAINEL
        ? null
        : await this.conferencia.recusaDoEstorno(orderId);
    if (recusa === 'com_uma_pessoa') {
      return {
        feito: false,
        situacao: 'negado',
        ...base,
        mensagem:
          'O Mercado Pago recusou o estorno — devolva ao cliente por outro meio.',
      };
    }
    if (recusa === 'recusado' && origem === ORIGEM_REGEM) {
      return {
        feito: false,
        situacao: 'processando',
        ...base,
        mensagem: `O Mercado Pago ainda não aceitou devolver. ${MSG_AINDA_TENTANDO}`,
      };
    }
    const t = await this.tentarRefund(alvo, `refund_${orderId}`);
    if (t.como === 'aceito') {
      await this.anotarAceito(orderId, alvo, t.refundId);
      return {
        feito: true,
        situacao: t.situacao,
        ...base,
        refundId: t.refundId,
        mensagem:
          'Estorno solicitado ao Mercado Pago (cai na fatura/conta em alguns dias).',
      };
    }
    if (t.como === 'sem_resposta') {
      // Sem a marca gravada ninguém repetiria: aqui o erro do banco sobe (quem pediu tenta de novo).
      await this.conferencia.estornoPedido({
        orderId,
        meio: alvo.tabela,
        amountCents: alvo.valorCentavos,
        aceito: false,
      });
      return {
        feito: true,
        situacao: 'processando',
        ...base,
        mensagem:
          'O Mercado Pago não respondeu agora — o GoGeM repete o pedido do estorno sozinho até sair.',
      };
    }
    if (origem === ORIGEM_REGEM) {
      await this.conferencia.estornoPedido({
        orderId,
        meio: alvo.tabela,
        amountCents: alvo.valorCentavos,
        aceito: false,
        recusado: true,
      });
      await this.conferencia.alertar({
        orderId,
        mensagem: `O Mercado Pago recusou o estorno de ${emReais(alvo.valorCentavos)}, venda cancelada no Regem — o GoGeM tenta de novo`,
        detalhe: { motivo: t.motivo },
      });
      return {
        feito: false,
        situacao: 'processando',
        ...base,
        mensagem: `O Mercado Pago não aceitou devolver agora (${t.motivo}). ${MSG_AINDA_TENTANDO}`,
      };
    }
    await this.conferencia.estornoComOBalcao(orderId);
    await this.conferencia.alertar({
      orderId,
      mensagem: `O Mercado Pago recusou o estorno de ${emReais(alvo.valorCentavos)} — devolver no balcão`,
      detalhe: { motivo: t.motivo },
    });
    return {
      feito: false,
      situacao: 'negado',
      ...base,
      mensagem: `Cancelado, mas o estorno eletrônico falhou: ${t.motivo}`,
    };
  }

  /**
   * O pagamento aprovado (ou já devolvido) deste pedido. Um pedido do totem tem no máximo um. O
   * `paymentId` pode faltar (a maquininha disse "finalizada" sem ele): ainda é cartão pago, e não
   * "dinheiro, devolva no balcão" — a rotina busca o número e pede o estorno.
   */
  private async alvoDoEstorno(orderId: string): Promise<AlvoDoEstorno | null> {
    const point = await this.prisma.pointPayment.findFirst({
      where: { orderId },
    });
    if (point && ['approved', 'refunded'].includes(point.status)) {
      return {
        tabela: 'point',
        id: point.id,
        paymentId: point.paymentId ?? '',
        status: point.status,
        meio: point.tipo ?? 'credito',
        valorCentavos: point.amountCents,
        bancada: false,
      };
    }
    const pix = await this.prisma.pixCharge.findFirst({ where: { orderId } });
    if (pix && ['approved', 'refunded'].includes(pix.status)) {
      return {
        tabela: 'pix',
        id: pix.id,
        paymentId: pix.pspRef ?? '',
        status: pix.status,
        meio: 'pix',
        valorCentavos: pix.amountCents,
        bancada: pix.psp === 'sandbox',
      };
    }
    return null;
  }

  private async tentarRefund(
    alvo: AlvoDoEstorno,
    chave: string,
  ): Promise<TentativaDeEstorno> {
    if (!alvo.paymentId) {
      return {
        como: 'sem_resposta',
        motivo: 'o Mercado Pago ainda não informou o número do pagamento',
      };
    }
    try {
      const gw = await this.gatewayDo(alvo);
      const r = await gw.reembolsar(alvo.paymentId, chave);
      const situacao = situacaoDoEstorno(r.status);
      return situacao === 'negado'
        ? {
            como: 'recusado',
            motivo: `o Mercado Pago negou o estorno (${r.status})`,
          }
        : { como: 'aceito', refundId: r.refundId, situacao };
    } catch (err) {
      const motivo = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Estorno não saiu (payment ${alvo.paymentId}): ${motivo}`,
      );
      if (!(err instanceof PspRecusouError)) {
        return { como: 'sem_resposta', motivo };
      }
      // Recusou — mas pode ser porque o dinheiro JÁ voltou (estorno feito no app do Mercado Pago).
      return (await this.situacaoNoMercadoPago(alvo, null)) === 'feito'
        ? { como: 'aceito', refundId: '', situacao: 'feito' }
        : { como: 'recusado', motivo };
    }
  }

  /**
   * O gateway que responde por este pagamento. Com a conta do Mercado Pago desligada, o resolvedor
   * cai no sandbox, que "aprova" qualquer estorno: o GoGeM diria que devolveu um dinheiro que não
   * saiu do lugar.
   */
  private async gatewayDo(alvo: AlvoDoEstorno): Promise<PspGateway> {
    const gw = await this.psp.resolver();
    if (gw.nome === 'sandbox' && !alvo.bancada) {
      throw new PspSemRespostaError(
        'A conta do Mercado Pago deste pagamento não está ligada agora.',
      );
    }
    return gw;
  }

  /** O dinheiro voltou de verdade? `null` = não deu para saber agora. */
  private async situacaoNoMercadoPago(
    alvo: AlvoDoEstorno,
    refundId: string | null,
  ): Promise<SituacaoDoEstorno | null> {
    if (!alvo.paymentId) return null;
    try {
      const gw = await this.gatewayDo(alvo);
      return await gw.consultarEstorno(alvo.paymentId, refundId);
    } catch {
      return null;
    }
  }

  private async marcarPagamento(
    alvo: AlvoDoEstorno,
    status: 'refunded' | 'approved',
  ): Promise<void> {
    const args = { where: { id: alvo.id }, data: { status } };
    if (alvo.tabela === 'point') await this.prisma.pointPayment.update(args);
    else await this.prisma.pixCharge.update(args);
  }

  /** O Mercado Pago aceitou: o pagamento fica "devolvido" e a conferência confirma depois. */
  private async anotarAceito(
    orderId: string,
    alvo: AlvoDoEstorno,
    refundId: string,
  ): Promise<void> {
    await this.marcarPagamento(alvo, 'refunded');
    if (alvo.bancada) return;
    try {
      await this.conferencia.estornoPedido({
        orderId,
        meio: alvo.tabela,
        amountCents: alvo.valorCentavos,
        aceito: true,
        refundId,
      });
    } catch (e) {
      // O dinheiro já está voltando: perder só o acompanhamento não pode virar erro para quem pediu.
      this.logger.error(
        `Estorno do pedido ${orderId} aceito, sem acompanhamento: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  // ─── Para a rotina da conferência ──────────────────────────────────────────

  /**
   * Pagamento sem venda: o pedido passa a "cancelado" ANTES de o dinheiro voltar — é o que impede a
   * venda atrasada de entrar no Regem depois da devolução. Gravação condicional: se a venda chegou
   * (ou está chegando) agora, vale a venda.
   */
  async tomarParaDevolver(
    orderId: string,
    motivo: string,
    dispositivoId: string | null,
  ): Promise<TomadaParaDevolver> {
    for (let volta = 0; volta < 3; volta++) {
      const pedido = await this.prisma.pedido.findFirst({
        where: { idempotencyKey: orderId },
        select: { id: true, status: true },
      });
      if (!pedido) {
        const pagamento = await this.pagamentoDe(orderId);
        if (!pagamento) return 'tomado';
        // Se a venda nascer neste instante, a chave única barra este registro: a volta seguinte lê o
        // que ficou.
        const criado = await this.registrarCancelado(
          orderId,
          motivo,
          pagamento,
          { dispositivoId },
        );
        await this.auditarTomada(criado?.id ?? orderId, orderId, motivo);
        continue;
      }
      if (pedido.status === 'cancelado') return 'tomado';
      if (pedido.status === 'enviado') return 'vendido';
      if (pedido.status !== 'falha') return 'em_andamento';
      const r = await this.prisma.pedido.updateMany({
        where: { id: pedido.id, status: 'falha' },
        data: {
          status: 'cancelado',
          canceladoEm: new Date(),
          canceladoMotivo: motivo,
        },
      });
      if (r.count > 0) {
        await this.auditarTomada(pedido.id, orderId, motivo);
        return 'tomado';
      }
    }
    return 'em_andamento';
  }

  private auditarTomada(
    pedidoId: string,
    orderId: string,
    motivo: string,
  ): Promise<void> {
    return this.auditoria.registrar({
      acao: 'pedido.cancelar',
      recurso: 'pedido',
      recursoId: pedidoId,
      detalhe: { motivo, origem: 'conferencia', orderId },
    });
  }

  /**
   * O estorno que a ROTINA pede (ninguém está esperando a resposta). Recusado, tenta de novo mais
   * tarde com outra chave — a causa comum é falta de saldo na conta do Mercado Pago — e, esgotadas
   * as tentativas, fica com uma pessoa.
   */
  async estornarPelaRotina(c: Conferencia): Promise<EstornoDaRotina> {
    const alvo = await this.alvoDoEstorno(c.orderId);
    if (!alvo) {
      // Não está (mais) como aprovado aqui: a próxima consulta diz o que houve.
      await this.conferencia.repetirEstorno(c);
      return 'sem_resposta';
    }
    if (alvo.status === 'refunded') {
      await this.anotarAceito(c.orderId, alvo, c.estornoId ?? '');
      return 'aceito';
    }
    const n = c.estornoTentativas;
    const t = await this.tentarRefund(
      alvo,
      `refund_${c.orderId}${n > 0 ? `_${n + 1}` : ''}`,
    );
    if (t.como === 'aceito') {
      await this.anotarAceito(c.orderId, alvo, t.refundId);
      await this.auditoria.registrar({
        acao: 'pedido.estornar',
        recurso: 'pagamento',
        recursoId: c.orderId,
        detalhe: {
          origem: 'conferencia',
          motivo: c.desistiuMotivo,
          valorCentavos: alvo.valorCentavos,
          refundId: t.refundId,
        },
      });
      return 'aceito';
    }
    if (t.como === 'sem_resposta') {
      await this.conferencia.repetirEstorno(c);
      return 'sem_resposta';
    }
    return this.conferencia.estornoRecusado(c, {
      mensagem: `O Mercado Pago recusou o estorno automático de ${emReais(alvo.valorCentavos)}`,
      motivo: t.motivo,
    });
  }

  /**
   * O estorno aceito já voltou ao cliente? `null` = sem resposta agora. Negado depois de aceito (PIX
   * em processamento), o pagamento volta a "aprovado": o dinheiro continua na loja.
   */
  async conferirEstorno(c: Conferencia): Promise<SituacaoDoEstorno | null> {
    const alvo = await this.alvoDoEstorno(c.orderId);
    if (!alvo) return null;
    const s = await this.situacaoNoMercadoPago(alvo, c.estornoId);
    if (s === 'negado' && alvo.status === 'refunded') {
      await this.marcarPagamento(alvo, 'approved');
    }
    return s;
  }
}
