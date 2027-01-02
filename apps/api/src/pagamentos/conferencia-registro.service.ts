import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Como a cobrança foi feita: cartão na maquininha ou PIX. */
export type MeioDaCobranca = 'point' | 'pix';

/** O destino do dinheiro (encerra a conferência). */
export type Desfecho =
  /** Virou venda no Regem. */
  | 'vendido'
  /** O Mercado Pago confirmou que ninguém pagou. */
  | 'sem_cobranca'
  /** O dinheiro voltou ao cliente, confirmado no Mercado Pago. */
  | 'estornado'
  /** Servidor da loja: a venda mora no Regem da loja, que a nuvem não enxerga. */
  | 'com_a_loja'
  /** Ficou com uma pessoa (com aviso): o GoGeM não decide sozinho. */
  | 'manual';

export type Conferencia = Prisma.PagamentoConferenciaGetPayload<object>;

/** O que acontece depois de uma recusa do Mercado Pago. */
export type DepoisDaRecusa =
  /** A rotina pede de novo mais tarde. */
  | 'recusado'
  /** Ela não pede mais: quem devolve é uma pessoa. */
  | 'com_uma_pessoa';

const SEG = 1_000;
const MIN = 60 * SEG;

/**
 * Quanto a rotina espera antes da primeira conferida: o tempo em que o TOTEM ainda acompanha a
 * cobrança (no cartão, 120 s mais 90 s para a pessoa cancelar na maquininha; no PIX, 300 s), com folga
 * para a última consulta e o cancelamento.
 */
export const ESPERA_DO_TOTEM_MS: Record<MeioDaCobranca, number> = {
  point: 5 * MIN,
  pix: 6.5 * MIN,
};

/**
 * O totem que reinicia pergunta pelos pagamentos que ficaram no meio. Passado este tempo sem a
 * venda chegar, o cliente já foi embora: o dinheiro volta, em vez de a cozinha fazer um pedido de
 * horas atrás para ninguém.
 */
export const LIMITE_DA_RECUPERACAO_MS = 30 * MIN;

/** Quando a rotina olha de novo o estorno que o Mercado Pago aceitou (minutos). */
const ESCADA_DO_ESTORNO_MIN = [2, 5, 15, 30, 60];

/** Depois de cada recusa do estorno, quanto a rotina espera para tentar de novo. */
const ESPERA_APOS_RECUSA_MIN: readonly [number, ...(number | undefined)[]] = [
  30,
  2 * 60,
  6 * 60,
  12 * 60,
  24 * 60,
];

export function proximaDoEstorno(consultas: number): Date {
  const i = Math.min(Math.max(consultas, 0), ESCADA_DO_ESTORNO_MIN.length - 1);
  return new Date(Date.now() + ESCADA_DO_ESTORNO_MIN[i] * MIN);
}

/**
 * O caderno do dinheiro do totem: cada cobrança abre uma linha, e ela só se encerra quando se sabe
 * o destino do valor. Aqui ficam as MARCAS (só banco, sem Mercado Pago); quem age é a
 * `ConferenciaService`.
 *
 * A regra que decide tudo é a corrida entre duas frases, e só uma pode ser dita:
 *  - "aprovado" ao totem (`avisar`) → a partir daí a venda é dele, e tem de chegar;
 *  - "o totem desistiu" (`desistir`) → pagamento que aparecer depois é DEVOLVIDO.
 * As duas são gravações condicionais na mesma linha: quem chega depois perde. Sem isso, o cliente
 * que pagava no segundo em que o totem desistia ficava sem o pedido e sem o dinheiro — ou recebia o
 * dinheiro de volta E o pedido.
 *
 * Multi-tenant pelo middleware do Prisma (nunca `tenantId` à mão).
 */
@Injectable()
export class ConferenciaRegistro {
  private readonly logger = new Logger(ConferenciaRegistro.name);

  constructor(private readonly prisma: PrismaService) {}

  /** A cobrança nasceu. Repetir (mesma cobrança refeita) recomeça a contagem. */
  async abrir(c: {
    orderId: string;
    meio: MeioDaCobranca;
    amountCents: number;
    dispositivoId?: string | null;
  }): Promise<void> {
    const proximaEm = new Date(Date.now() + ESPERA_DO_TOTEM_MS[c.meio]);
    const dados = {
      meio: c.meio,
      amountCents: c.amountCents,
      dispositivoId: c.dispositivoId ?? null,
      proximaEm,
    };
    const criada = await this.criar({ orderId: c.orderId, ...dados });
    if (criada) return;
    // Já havia: a tentativa anterior com esta chave não cobrou nada (só se refaz a que falhou).
    await this.prisma.pagamentoConferencia.updateMany({
      where: { orderId: c.orderId, avisadoEm: null, estornoStatus: null },
      data: {
        ...dados,
        desistiuEm: null,
        desistiuMotivo: null,
        desfecho: null,
        encerradoEm: null,
        tentativas: 0,
      },
    });
  }

  /**
   * O totem PODE receber "aprovado"? `false` = já se desistiu desta cobrança (o dinheiro está
   * voltando): ele não pode vender. Cobrança sem linha aqui (anterior a esta versão) → `true`.
   */
  async avisar(orderId: string): Promise<boolean> {
    const agora = new Date();
    const r = await this.prisma.pagamentoConferencia.updateMany({
      where: { orderId, desistiuEm: null, avisadoEm: null },
      data: { avisadoEm: agora, aprovadoEm: agora },
    });
    if (r.count > 0) return true;
    const c = await this.prisma.pagamentoConferencia.findFirst({
      where: { orderId },
      select: { desistiuEm: true },
    });
    return !c?.desistiuEm;
  }

  /**
   * O mesmo, para o totem que acabou de reiniciar (ver `LIMITE_DA_RECUPERACAO_MS`). Ele só pergunta
   * pelo que ficou SEM resposta do pagamento: se nunca soube do "aprovado", a venda não foi enviada a
   * lugar nenhum — nem ao servidor da loja.
   *
   * Cobrança velha e sem linha aqui é de antes desta conferência (25/12/2026): também não vira
   * pedido. A linha nasce "avisada" para a rotina contar o caso a uma pessoa, sem devolver sozinha:
   * a loja pode já ter resolvido no balcão.
   */
  async avisarNaRecuperacao(
    meio: MeioDaCobranca,
    cobranca: { orderId: string; amountCents: number; createdAt: Date },
    totemId?: string,
  ): Promise<boolean> {
    const { orderId, amountCents, createdAt } = cobranca;
    const c = await this.prisma.pagamentoConferencia.findFirst({
      where: { orderId },
    });
    if (!c && Date.now() - createdAt.getTime() > LIMITE_DA_RECUPERACAO_MS) {
      await this.criar({
        orderId,
        meio,
        amountCents,
        dispositivoId: totemId ?? null,
        avisadoEm: createdAt,
        proximaEm: new Date(),
        createdAt,
      });
      return false;
    }
    if (
      c?.avisadoEm &&
      !c.desistiuEm &&
      c.desfecho !== 'vendido' &&
      Date.now() - c.avisadoEm.getTime() > LIMITE_DA_RECUPERACAO_MS
    ) {
      const pedido = await this.prisma.pedido.findFirst({
        where: { idempotencyKey: orderId },
        select: { id: true },
      });
      if (!pedido) {
        // Já com uma pessoa (`manual`), a desistência não pega: ninguém devolve sozinho, e o totem
        // também não vende.
        await this.desistir(
          orderId,
          'O totem reiniciou e a venda não chegou a tempo',
          { mesmoAvisado: true },
        );
        return false;
      }
    }
    return this.avisar(orderId);
  }

  /**
   * O totem desistiu desta cobrança: se ela tiver sido (ou vier a ser) paga, o valor volta sozinho.
   *
   * `mesmoAvisado`: vale também depois de o totem saber do "aprovado" (e na loja com servidor, já
   * dada por entregue a ela) — só quando ELE diz que não concluiu a venda, ou quando o Regem a
   * recusou de vez. `false` = não valeu (o totem já tinha sido avisado, a venda já existe ou já se
   * tinha desistido).
   */
  async desistir(
    orderId: string,
    motivo: string,
    opcoes: {
      mesmoAvisado?: boolean;
      conferirEmMs?: number;
      /** Quem desiste é a rotina, que já está com a linha na mão: o horário é dela. */
      daRotina?: boolean;
    } = {},
  ): Promise<boolean> {
    const r = await this.prisma.pagamentoConferencia.updateMany({
      where: {
        orderId,
        desistiuEm: null,
        ...(opcoes.mesmoAvisado
          ? { OR: [{ desfecho: null }, { desfecho: 'com_a_loja' }] }
          : { desfecho: null, avisadoEm: null }),
      },
      data: {
        desistiuEm: new Date(),
        desistiuMotivo: motivo.slice(0, 300),
        desfecho: null,
        encerradoEm: null,
        ...(opcoes.daRotina
          ? {}
          : {
              proximaEm: new Date(
                Date.now() + (opcoes.conferirEmMs ?? 5 * SEG),
              ),
            }),
      },
    });
    return r.count > 0;
  }

  /** A venda foi aceita pelo Regem: nada mais a conferir. */
  async vendida(orderId: string): Promise<void> {
    await this.prisma.pagamentoConferencia.updateMany({
      where: { orderId, desfecho: null, estornoStatus: null },
      data: { desfecho: 'vendido', encerradoEm: new Date() },
    });
  }

  /**
   * O Mercado Pago avisou (ou a consulta mostrou) que a cobrança foi PAGA. Se já se tinha desistido
   * dela — ou dado por não cobrada —, a rotina a retoma na hora.
   */
  async apareceuPaga(orderId: string): Promise<void> {
    const agora = new Date();
    await this.prisma.pagamentoConferencia.updateMany({
      where: {
        orderId,
        estornoStatus: null,
        OR: [
          { desfecho: null, desistiuEm: { not: null } },
          { desfecho: 'sem_cobranca' },
        ],
      },
      data: {
        aprovadoEm: agora,
        desfecho: null,
        encerradoEm: null,
        proximaEm: agora,
      },
    });
  }

  /**
   * O estorno foi pedido ao Mercado Pago. `aceito: false` = ele não respondeu, e a rotina repete o
   * pedido (com a mesma chave, que não estorna em dobro). Reabre a linha encerrada: a venda feita e
   * cancelada depois também tem o dinheiro acompanhado até voltar.
   */
  async estornoPedido(e: {
    orderId: string;
    meio: MeioDaCobranca;
    amountCents: number;
    aceito: boolean;
    refundId?: string | null;
    /** Ele respondeu que NÃO, e ninguém devolve no balcão: a rotina tenta mais tarde, com outra chave. */
    recusado?: boolean;
  }): Promise<void> {
    const agora = new Date();
    const dados = {
      estornoStatus: e.aceito ? 'pedido' : 'pedir',
      estornoPedidoEm: agora,
      ...(e.refundId ? { estornoId: e.refundId } : {}),
      ...(e.recusado ? { estornoTentativas: 1, alertadoEm: agora } : {}),
      proximaEm: e.aceito
        ? proximaDoEstorno(0)
        : new Date(
            agora.getTime() +
              (e.recusado ? ESPERA_APOS_RECUSA_MIN[0] * MIN : 20 * SEG),
          ),
      tentativas: 0,
      desfecho: null,
      encerradoEm: null,
    };
    const criada = await this.criar({
      orderId: e.orderId,
      meio: e.meio,
      amountCents: e.amountCents,
      avisadoEm: agora,
      aprovadoEm: agora,
      ...dados,
    });
    if (criada) return;
    await this.prisma.pagamentoConferencia.updateMany({
      where: { orderId: e.orderId },
      data: dados,
    });
  }

  /**
   * O Mercado Pago RECUSOU o estorno e uma pessoa (ou o totem) soube na hora: a partir daqui quem
   * devolve é o balcão. A rotina não repete — repetir devolveria duas vezes.
   */
  async estornoComOBalcao(orderId: string): Promise<void> {
    const agora = new Date();
    await this.prisma.pagamentoConferencia.updateMany({
      where: { orderId },
      data: {
        estornoStatus: 'negado',
        alertadoEm: agora,
        desfecho: 'manual',
        encerradoEm: agora,
      },
    });
  }

  /** O Mercado Pago já recusou este estorno? Diz com quem ele ficou; `null` = sem recusa. */
  async recusaDoEstorno(orderId: string): Promise<DepoisDaRecusa | null> {
    const c = await this.prisma.pagamentoConferencia.findFirst({
      where: { orderId },
      select: { estornoStatus: true, estornoTentativas: true },
    });
    if (c?.estornoStatus === 'negado') return 'com_uma_pessoa';
    return c?.estornoStatus === 'pedir' && c.estornoTentativas > 0
      ? 'recusado'
      : null;
  }

  // ─── Para a rotina ─────────────────────────────────────────────────────────

  /**
   * Pega a linha para conferir agora; `null` = outra volta (ou outra instância) já a levou. O prazo
   * do empréstimo é a rede de segurança: se a conferida cair no meio, a linha volta sozinha à fila.
   *
   * O `proximaEm` devolvido é o recibo do empréstimo: `adiar` e `encerrar` só mexem no horário se
   * ele ainda for este. Se mudou, chegou notícia durante a conferida ("pago agora", "o totem
   * desistiu") — e ela não pode ser apagada por quem estava olhando o retrato de antes.
   */
  async pegar(
    c: Conferencia,
    emprestimoMs: number,
  ): Promise<Conferencia | null> {
    const proximaEm = new Date(Date.now() + emprestimoMs);
    const r = await this.prisma.pagamentoConferencia.updateMany({
      where: { id: c.id, desfecho: null, proximaEm: c.proximaEm },
      data: { proximaEm, tentativas: { increment: 1 } },
    });
    return r.count > 0
      ? { ...c, proximaEm, tentativas: c.tentativas + 1 }
      : null;
  }

  /** Volta a olhar daqui a `ms` (ver `pegar`: a notícia que chegou no meio manda no horário). */
  async adiar(
    c: Conferencia,
    ms: number,
    dados: Prisma.PagamentoConferenciaUncheckedUpdateManyInput = {},
  ): Promise<void> {
    const r = await this.prisma.pagamentoConferencia.updateMany({
      where: { id: c.id, desfecho: null, proximaEm: c.proximaEm },
      data: { ...dados, proximaEm: new Date(Date.now() + ms) },
    });
    if (r.count === 0 && Object.keys(dados).length > 0) {
      await this.prisma.pagamentoConferencia.updateMany({
        where: { id: c.id, desfecho: null },
        data: dados,
      });
    }
  }

  /** Encerra — se nada chegou durante a conferida; senão a linha segue aberta e é olhada de novo. */
  async encerrar(
    c: Conferencia,
    desfecho: Desfecho,
    dados: Prisma.PagamentoConferenciaUncheckedUpdateManyInput = {},
  ): Promise<void> {
    await this.prisma.pagamentoConferencia.updateMany({
      where: { id: c.id, desfecho: null, proximaEm: c.proximaEm },
      data: { ...dados, desfecho, encerradoEm: new Date() },
    });
  }

  /** O pedido de estorno da rotina ficou sem resposta: repete com a MESMA chave. */
  async repetirEstorno(c: Conferencia): Promise<void> {
    const espera = Math.min(
      30 * SEG * 2 ** Math.min(c.tentativas, 6),
      30 * MIN,
    );
    await this.adiar(c, espera, {
      estornoStatus: 'pedir',
      ...(c.estornoPedidoEm ? {} : { estornoPedidoEm: new Date() }),
    });
  }

  /** Três dias de tentativas sem resposta: quem resolve é uma pessoa (o aviso sai antes daqui). */
  async desistirDoEstorno(c: Conferencia): Promise<void> {
    const agora = new Date();
    await this.prisma.pagamentoConferencia.updateMany({
      where: { id: c.id, desfecho: null, estornoStatus: 'pedir' },
      data: {
        estornoStatus: 'negado',
        alertadoEm: agora,
        desfecho: 'manual',
        encerradoEm: agora,
      },
    });
  }

  /**
   * O Mercado Pago recusou o estorno da rotina. Avisa na primeira recusa e tenta de novo (outra
   * chave) em 30 min, 2 h, 6 h, 12 h e 24 h; depois disso fica com uma pessoa. `semRepetir`: já não
   * se sabe se a loja devolveu por outro meio — pedir de novo pagaria duas vezes.
   */
  async estornoRecusado(
    c: Conferencia,
    recusa: { mensagem: string; motivo: string; semRepetir?: boolean },
  ): Promise<DepoisDaRecusa> {
    const feitas = c.estornoTentativas + 1;
    const espera = recusa.semRepetir
      ? undefined
      : ESPERA_APOS_RECUSA_MIN[c.estornoTentativas];
    const dados = {
      estornoStatus: 'pedir',
      estornoTentativas: feitas,
      alertadoEm: new Date(),
      ...(c.estornoPedidoEm ? {} : { estornoPedidoEm: new Date() }),
    };
    if (espera === undefined) {
      await this.encerrar(c, 'manual', { ...dados, estornoStatus: 'negado' });
    } else {
      await this.adiar(c, espera * MIN, dados);
    }
    if (feitas === 1 || espera === undefined) {
      const vezes = feitas > 1 ? ` ${feitas} vezes` : '';
      await this.alertar({
        orderId: c.orderId,
        dispositivoId: c.dispositivoId,
        mensagem:
          espera === undefined
            ? `${recusa.mensagem}${vezes} — confira com o cliente e devolva por outro meio`
            : `${recusa.mensagem} — o GoGeM tenta de novo`,
        detalhe: { motivo: recusa.motivo, tentativa: feitas },
      });
    }
    return espera === undefined ? 'com_uma_pessoa' : 'recusado';
  }

  /**
   * O que ninguém na loja está vendo: vai para a telemetria (Console da DMS) e para o log. Nunca
   * derruba quem chamou.
   */
  async alertar(a: {
    orderId: string;
    mensagem: string;
    dispositivoId?: string | null;
    nivel?: 'erro' | 'aviso' | 'info';
    detalhe?: Record<string, unknown>;
  }): Promise<void> {
    this.logger.warn(`${a.mensagem} (pedido ${a.orderId})`);
    try {
      const data = {
        dispositivoId: a.dispositivoId ?? 'conferencia-pagamento',
        nivel: a.nivel ?? 'erro',
        mensagem: a.mensagem.slice(0, 500),
        detalhe: JSON.stringify({ orderId: a.orderId, ...(a.detalhe ?? {}) }),
      } satisfies Omit<Prisma.TelemetriaEventoUncheckedCreateInput, 'tenantId'>;
      await this.prisma.telemetriaEvento.create({
        data: data as Prisma.TelemetriaEventoUncheckedCreateInput,
      });
    } catch (e) {
      this.logger.error(
        `Aviso da conferência não gravado (pedido ${a.orderId}): ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** Cria a linha; `false` = já existia (única por empresa e pedido). */
  private async criar(
    data: Omit<Prisma.PagamentoConferenciaUncheckedCreateInput, 'tenantId'>,
  ): Promise<boolean> {
    try {
      await this.prisma.pagamentoConferencia.create({
        data: data as Prisma.PagamentoConferenciaUncheckedCreateInput,
      });
      return true;
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        return false;
      }
      throw e;
    }
  }
}
