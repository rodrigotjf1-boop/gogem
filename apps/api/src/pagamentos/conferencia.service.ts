import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { paredeEm } from '../common/fuso-loja';
import { RegemSalesClient } from '../integracoes/regem/regem-sales.client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant-context';
import {
  CancelamentoService,
  emReais,
  type EstornoDaRotina,
  type EstornoPorOrderOpcoes,
  type EstornoResultado,
} from './cancelamento.service';
import {
  ConferenciaRegistro,
  proximaDoEstorno,
  type Conferencia,
} from './conferencia-registro.service';
import { PagamentosService } from './pagamentos.service';
import { PointService } from './point.service';

const SEG = 1_000;
const MIN = 60 * SEG;
const HORA = 60 * MIN;

const INTERVALO_PADRAO_SEG = 15;
const ATRASO_INICIAL_MS = 20 * SEG;
/** Quantas linhas por volta, e quantas ao mesmo tempo (cada uma é uma ida ao Mercado Pago). */
const POR_VOLTA = 50;
const AO_MESMO_TEMPO = 5;
/** Quanto a linha fica com a rotina antes de voltar sozinha à fila (ver `pegar`). */
const EMPRESTIMO_MS = 2 * MIN;

/** O totem soube do "aprovado" e a venda não apareceu: depois disto, alguém é avisado. */
const AVISAR_APOS_MS = 10 * MIN;
/** Até quando se espera a venda que o totem ainda pode mandar (a fila dele vive offline). */
const ESPERAR_VENDA_MS = 72 * HORA;
/** Cobrança que nem é paga nem cancela: para de perguntar (o aviso do Mercado Pago a reabre). */
const PERGUNTAR_ATE_MS = 48 * HORA;
/** O estorno que não sai, ou que o Mercado Pago aceita e não confirma: aí uma pessoa olha. */
const ESTORNO_ATE_MS = 72 * HORA;
/**
 * Aceito e NEGADO depois: até aqui a rotina pede de novo. Mais tarde (e no acerto do passado), a loja
 * pode já ter devolvido em dinheiro — quem decide é uma pessoa.
 */
const REPETIR_NEGADO_ATE_MS = 6 * HORA;
/**
 * Desistir de saber exige também ter perguntado várias vezes: a cobrança antiga (o acerto do
 * passado) já chega aqui com dias de idade, e um minuto ruim do Mercado Pago não pode encerrá-la.
 */
const PERGUNTAR_PELO_MENOS = 6;

const MOTIVO_SEM_ACOMPANHAR =
  'O totem parou de acompanhar a cobrança antes do pagamento';

/**
 * A rotina do dinheiro do totem: olha cada cobrança até saber o destino do valor.
 *
 * O que ela resolve sozinha: o cliente pagou depois de o totem desistir (ou o totem apagou no meio)
 * → cancela o que ainda está aberto, devolve o que foi pago e deixa o registro em "Cupons" no Regem,
 * para o balcão saber responder. O que ela NÃO faz: devolver o dinheiro de uma venda que existe, ou
 * que o totem ainda pode estar mandando — aí ela avisa e espera.
 *
 * Desligada em teste e com `PAGAMENTO_CONFERENCIA_SEG <= 0`.
 */
@Injectable()
export class ConferenciaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ConferenciaService.name);
  private timer?: ReturnType<typeof setInterval>;
  private rodando = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly registro: ConferenciaRegistro,
    private readonly point: PointService,
    private readonly pix: PagamentosService,
    private readonly cancelamento: CancelamentoService,
    private readonly regem: RegemSalesClient,
  ) {}

  onModuleInit(): void {
    const seg = Number(
      this.config.get<string>('PAGAMENTO_CONFERENCIA_SEG') ??
        INTERVALO_PADRAO_SEG,
    );
    if (!Number.isFinite(seg) || seg <= 0 || process.env.NODE_ENV === 'test') {
      return;
    }
    this.timer = setInterval(() => void this.tick(), seg * SEG);
    setTimeout(() => void this.tick(), ATRASO_INICIAL_MS).unref?.();
    this.logger.log(`Conferência dos pagamentos ligada (a cada ${seg} s).`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Uma volta. A falha de uma cobrança não atrapalha as outras, e nada escapa do `setInterval`. */
  async tick(): Promise<void> {
    if (this.rodando) return;
    this.rodando = true;
    try {
      const fila = await TenantContext.runAsSystem(
        async () =>
          await this.prisma.pagamentoConferencia.findMany({
            where: { desfecho: null, proximaEm: { lte: new Date() } },
            orderBy: { proximaEm: 'asc' },
            take: POR_VOLTA,
          }),
      );
      for (let i = 0; i < fila.length; i += AO_MESMO_TEMPO) {
        await Promise.all(
          fila.slice(i, i + AO_MESMO_TEMPO).map((c) =>
            // FORA do contexto de sistema: dentro dele o filtro por empresa não vale.
            TenantContext.run({ tenantId: c.tenantId }, () => this.olhar(c)),
          ),
        );
      }
    } catch (err) {
      this.logger.error(
        `Conferência dos pagamentos falhou (ignorado): ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.rodando = false;
    }
  }

  private async olhar(linha: Conferencia): Promise<void> {
    try {
      const c = await this.registro.pegar(linha, EMPRESTIMO_MS);
      if (c) await this.conferir(c);
    } catch (err) {
      // A linha volta à fila quando o empréstimo vencer.
      this.logger.warn(
        `Conferência do pedido ${linha.orderId} não concluída: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Confere UMA cobrança (no contexto da empresa dela). */
  async conferir(c: Conferencia): Promise<void> {
    if (c.estornoStatus === 'pedir') return this.repetirEstorno(c);
    if (c.estornoStatus === 'pedido') return this.confirmarEstorno(c);

    const pedido = await this.prisma.pedido.findFirst({
      where: { idempotencyKey: c.orderId },
      select: { status: true },
    });
    if (pedido?.status === 'enviado') {
      return this.registro.encerrar(c, 'vendido');
    }

    switch (await this.reconsultar(c)) {
      case null:
        return this.semResposta(c);
      case 'approved':
        return this.paga(c);
      case 'refunded':
        return this.voltouPorFora(c);
      case 'pending':
        return this.aberta(c);
      default: // cancelled | error | expired: o Mercado Pago deu por encerrada, sem pagamento
        return this.registro.encerrar(c, 'sem_cobranca');
    }
  }

  // ─── A cobrança ───────────────────────────────────────────────────────────

  /** O que o Mercado Pago diz AGORA. `null` = não respondeu. */
  private reconsultar(c: Conferencia): Promise<string | null> {
    return c.meio === 'pix'
      ? this.pix.reconsultar(c.orderId)
      : this.point.reconsultar(c.orderId);
  }

  private async semResposta(c: Conferencia): Promise<void> {
    if (idade(c) > ESPERAR_VENDA_MS && c.tentativas >= PERGUNTAR_PELO_MENOS) {
      await this.registro.alertar({
        orderId: c.orderId,
        dispositivoId: c.dispositivoId,
        mensagem: `Não foi possível conferir no Mercado Pago uma cobrança de ${emReais(c.amountCents)} do totem`,
      });
      return this.registro.encerrar(c, 'manual');
    }
    return this.registro.adiar(
      c,
      Math.min(30 * SEG * 2 ** Math.min(c.tentativas, 5), 10 * MIN),
    );
  }

  /** Ninguém pagou ainda, e ainda dá para pagar: na tela da maquininha ou com o QR no celular. */
  private async aberta(c: Conferencia): Promise<void> {
    // Só o acerto do passado traz "avisado" com a cobrança ainda aberta: nada a cancelar nem a avisar.
    if (c.avisadoEm) return this.registro.encerrar(c, 'sem_cobranca');

    if (!c.desistiuEm) {
      // O totem não chegou a cancelar (apagou, ou perdeu a rede). Daqui em diante, se for pago, volta.
      await this.registro.desistir(c.orderId, MOTIVO_SEM_ACOMPANHAR, {
        daRotina: true,
      });
    }
    const fim =
      c.meio === 'pix'
        ? await this.pix.cancelarAbandonada(c.orderId)
        : await this.point.cancelarAbandonada(c.orderId);
    if (fim === 'approved') return this.registro.adiar(c, 0);
    if (fim === 'cancelada' || fim === 'cancelled' || fim === 'expired') {
      return this.registro.encerrar(c, 'sem_cobranca');
    }
    // A maquininha já está com ela: só se cancela lá. Continua de olho, cada vez mais espaçado.
    if (idade(c) > PERGUNTAR_ATE_MS) {
      return this.registro.encerrar(c, 'sem_cobranca');
    }
    return this.registro.adiar(
      c,
      idade(c) < 30 * MIN ? MIN : idade(c) < 6 * HORA ? 10 * MIN : HORA,
    );
  }

  /** O dinheiro ENTROU e não há venda. */
  private async paga(c: Conferencia): Promise<void> {
    const desistiu =
      !!c.desistiuEm ||
      (!c.avisadoEm &&
        (await this.registro.desistir(c.orderId, MOTIVO_SEM_ACOMPANHAR, {
          daRotina: true,
        })));
    if (desistiu) return this.devolver(c);

    // O totem recebeu o "aprovado": a venda é dele, e ainda pode chegar.
    if (await this.vendeNoServidorDaLoja(c)) {
      return this.registro.encerrar(c, 'com_a_loja');
    }

    const desde = Date.now() - (c.avisadoEm ?? c.createdAt).getTime();
    if (desde < AVISAR_APOS_MS) {
      return this.registro.adiar(c, AVISAR_APOS_MS - desde + SEG);
    }
    const jaAvisou = c.alertadoEm != null;
    if (!jaAvisou) await this.avisarPagoSemVenda(c, desde);
    const alertadoEm = c.alertadoEm ?? new Date();
    return desde > ESPERAR_VENDA_MS
      ? this.registro.encerrar(c, 'manual', { alertadoEm })
      : this.registro.adiar(c, desde < 2 * HORA ? 10 * MIN : HORA, {
          alertadoEm,
        });
  }

  /** A venda deste totem mora no Regem da loja, que a nuvem não enxerga? */
  private async vendeNoServidorDaLoja(c: Conferencia): Promise<boolean> {
    if (!c.dispositivoId) return false;
    const totem = await this.prisma.dispositivo.findFirst({
      where: { id: c.dispositivoId },
      select: { apiBase: true },
    });
    return !!totem?.apiBase;
  }

  private async avisarPagoSemVenda(
    c: Conferencia,
    desdeMs: number,
  ): Promise<void> {
    const valor = emReais(c.amountCents);
    await this.registro.alertar({
      orderId: c.orderId,
      dispositivoId: c.dispositivoId,
      mensagem: `Pagamento de ${valor} aprovado no totem e a venda não chegou — confira com o cliente`,
      detalhe: { meio: c.meio, pagoEm: c.avisadoEm ?? c.createdAt },
    });
    // O balcão só ajuda quem ainda está na loja: o acerto do passado fica no console.
    if (desdeMs < 6 * HORA) {
      await this.contarAoBalcao(
        c,
        'conferir',
        `Pago no totem (${valor}) e o pedido não chegou. Confira com o cliente antes de devolver.`,
      );
    }
  }

  /** O cliente pagou o que o totem já tinha dado por encerrado: o valor volta, sem ninguém pedir. */
  private async devolver(c: Conferencia): Promise<void> {
    const motivo = c.desistiuMotivo ?? MOTIVO_SEM_ACOMPANHAR;
    const r = await this.cancelamento.tomarParaDevolver(
      c.orderId,
      `Pago sem pedido: ${motivo}`,
      c.dispositivoId,
    );
    if (r === 'vendido') return this.registro.encerrar(c, 'vendido');
    if (r === 'em_andamento') return this.vendaEmAndamento(c);
    const e = await this.cancelamento.estornarPelaRotina(c);
    return e === 'aceito'
      ? this.contarDevolucao(c, motivo)
      : this.contarRecusa(c, e);
  }

  /** A venda está sendo enviada agora: vale a venda. Parada há tempo demais, alguém é avisado. */
  private async vendaEmAndamento(c: Conferencia): Promise<void> {
    if (idade(c) > 30 * MIN && !c.alertadoEm) {
      await this.avisarPagoSemVenda(c, idade(c));
      return this.registro.adiar(c, 10 * MIN, { alertadoEm: new Date() });
    }
    return idade(c) > ESPERAR_VENDA_MS
      ? this.registro.encerrar(c, 'manual')
      : this.registro.adiar(c, idade(c) < 30 * MIN ? 30 * SEG : 10 * MIN);
  }

  /**
   * Sem venda, e o dinheiro já voltou sem o GoGeM pedir (a loja estornou no app do Mercado Pago). O
   * pedido fica cancelado: a venda que ainda estivesse na fila do totem entraria no Regem horas
   * depois, com o cliente já reembolsado.
   */
  private async voltouPorFora(c: Conferencia): Promise<void> {
    const r = await this.cancelamento.tomarParaDevolver(
      c.orderId,
      'O valor já tinha voltado ao cliente pelo Mercado Pago',
      c.dispositivoId,
    );
    if (r === 'vendido') return this.registro.encerrar(c, 'vendido');
    if (r === 'em_andamento') return this.vendaEmAndamento(c);
    return this.registro.encerrar(c, 'estornado', { estornoStatus: 'feito' });
  }

  private async contarDevolucao(c: Conferencia, motivo: string): Promise<void> {
    await this.registro.alertar({
      orderId: c.orderId,
      dispositivoId: c.dispositivoId,
      nivel: 'aviso',
      mensagem: `Pagamento de ${emReais(c.amountCents)} sem pedido no totem: devolvido ao cliente pelo Mercado Pago`,
      detalhe: { meio: c.meio, motivo },
    });
    await this.contarAoBalcaoQueVolta(c, motivo);
  }

  private async contarAoBalcaoQueVolta(
    c: Conferencia,
    motivo: string,
  ): Promise<void> {
    await this.contarAoBalcao(
      c,
      'devolvido',
      `Pago no totem (${emReais(c.amountCents)}) e sem pedido: ${motivo}. O valor volta ao cliente pelo Mercado Pago — não devolva no caixa.`.slice(
        0,
        500,
      ),
    );
  }

  /**
   * O Mercado Pago não aceitou devolver. Sem saber disto, o balcão devolveria em dinheiro o que o
   * GoGeM ainda tenta mandar de volta — ou diria ao cliente que já voltou.
   */
  private async contarRecusa(
    c: Conferencia,
    como: EstornoDaRotina,
  ): Promise<void> {
    const pago = `${emReais(c.amountCents)}, pago no totem em ${diaDaLoja(c.createdAt)}`;
    if (como === 'com_uma_pessoa') {
      await this.contarAoBalcao(
        c,
        'devolver',
        `O Mercado Pago não devolveu ${pago}. Confira com o cliente e devolva por outro meio.`,
      );
    } else if (como === 'recusado' && c.estornoTentativas === 0) {
      await this.contarAoBalcao(
        c,
        'recusado',
        `O Mercado Pago ainda não aceitou devolver ${pago}. O GoGeM continua tentando: antes de devolver por outro meio, confira no Mercado Pago.`,
      );
    }
  }

  /**
   * Aparece em "Cupons" no Regem, que o atendente já usa. Chave própria: não se confunde com a
   * falha que o totem relata do mesmo pedido, e repetir não duplica. Nunca lança.
   */
  private async contarAoBalcao(
    c: Conferencia,
    assunto: 'devolvido' | 'conferir' | 'recusado' | 'devolver',
    motivo: string,
  ): Promise<void> {
    const pedido = await this.prisma.pedido.findFirst({
      where: { idempotencyKey: c.orderId },
      select: { itens: true, senhaLocal: true },
    });
    await this.regem.relatarFalha({
      idempotencyKey: `${c.orderId}:${assunto}`,
      itens: itensDo(pedido?.itens),
      formaTentada: c.meio === 'pix' ? 'pix' : 'cartao',
      totalCentavos: c.amountCents,
      senhaPlataforma:
        pedido?.senhaLocal != null ? String(pedido.senhaLocal) : undefined,
      motivo,
    });
  }

  // ─── O estorno ────────────────────────────────────────────────────────────

  /**
   * O TOTEM pede de volta o dinheiro da compra que não se concluiu, com o cliente na frente dele. A
   * venda que o Regem recusou não existe lá: sem o aviso em "Cupons", o cliente chega ao balcão com o
   * papel na mão e ninguém acha o pedido.
   */
  async estornarPeloTotem(
    orderId: string,
    motivo: string,
    opcoes: EstornoPorOrderOpcoes = {},
  ): Promise<{ pedidoId: string | null; estorno: EstornoResultado }> {
    const r = await this.cancelamento.estornarPorOrder(
      orderId,
      motivo,
      'totem',
      opcoes,
    );
    // A tela do cliente não espera o aviso.
    void this.contarEstornoDoTotem(orderId, motivo, r.estorno).catch(
      (e: unknown) =>
        this.logger.warn(
          `Estorno do pedido ${orderId} sem aviso ao balcão: ${e instanceof Error ? e.message : String(e)}`,
        ),
    );
    return r;
  }

  private async contarEstornoDoTotem(
    orderId: string,
    motivo: string,
    estorno: EstornoResultado,
  ): Promise<void> {
    // Nada foi cobrado por aqui: não há o que contar.
    if (!estorno.feito && estorno.situacao !== 'negado') return;
    const c = await this.prisma.pagamentoConferencia.findFirst({
      where: { orderId },
    });
    if (!c || (await this.vendeNoServidorDaLoja(c))) return;
    // Quem devolve é o balcão, tenha a venda existido no Regem ou não.
    if (!estorno.feito) return this.contarRecusa(c, 'com_uma_pessoa');
    const pedido = await this.prisma.pedido.findFirst({
      where: { idempotencyKey: orderId },
      select: { regemComandaId: true },
    });
    // A venda existe no Regem: é por ela que o balcão acha o cliente.
    if (pedido?.regemComandaId) return;
    return this.contarAoBalcaoQueVolta(c, c.desistiuMotivo ?? motivo);
  }

  private async repetirEstorno(c: Conferencia): Promise<void> {
    // Relê o pagamento antes: traz o número dele, se faltava, e vê se o dinheiro já voltou.
    await this.reconsultar(c);
    const e = await this.cancelamento.estornarPelaRotina(c);
    if (e === 'aceito') {
      // O estorno que uma pessoa pediu ela já viu; o que ninguém pediu, o balcão precisa saber.
      if (c.desistiuEm) {
        await this.contarDevolucao(
          c,
          c.desistiuMotivo ?? MOTIVO_SEM_ACOMPANHAR,
        );
      } else if (c.estornoTentativas > 0) {
        await this.contarAoBalcao(
          c,
          'devolvido',
          `O Mercado Pago aceitou devolver ${emReais(c.amountCents)}, pago no totem em ${diaDaLoja(c.createdAt)} — não devolva no caixa.`,
        );
      }
      return;
    }
    if (e !== 'sem_resposta') return this.contarRecusa(c, e);
    const desde = Date.now() - (c.estornoPedidoEm ?? new Date()).getTime();
    if (desde > ESTORNO_ATE_MS && c.tentativas >= PERGUNTAR_PELO_MENOS) {
      await this.registro.alertar({
        orderId: c.orderId,
        dispositivoId: c.dispositivoId,
        mensagem: `Estorno de ${emReais(c.amountCents)} não saiu em 3 dias de tentativas — devolver ao cliente por outro meio`,
      });
      await this.registro.desistirDoEstorno(c);
      await this.contarRecusa(c, 'com_uma_pessoa');
    }
  }

  /** "Pedido" não é "voltou": pergunta até o Mercado Pago confirmar, ou até uma pessoa ter de olhar. */
  private async confirmarEstorno(c: Conferencia): Promise<void> {
    const s = await this.cancelamento.conferirEstorno(c);
    if (s === 'feito') {
      return this.registro.encerrar(c, 'estornado', { estornoStatus: 'feito' });
    }
    const desde = Date.now() - (c.estornoPedidoEm ?? c.createdAt).getTime();
    if (s === 'negado') {
      const depois = await this.registro.estornoRecusado(c, {
        mensagem: `O Mercado Pago aceitou e depois negou o estorno de ${emReais(c.amountCents)}`,
        motivo: 'o estorno ficou em processamento e voltou negado',
        semRepetir: desde > REPETIR_NEGADO_ATE_MS,
      });
      return this.contarRecusa(c, depois);
    }
    if (desde > ESTORNO_ATE_MS && c.tentativas >= PERGUNTAR_PELO_MENOS) {
      await this.registro.alertar({
        orderId: c.orderId,
        dispositivoId: c.dispositivoId,
        mensagem: `Estorno de ${emReais(c.amountCents)} pedido há mais de 3 dias e não confirmado pelo Mercado Pago`,
        detalhe: { refundId: c.estornoId },
      });
      return this.registro.encerrar(c, 'manual');
    }
    return this.registro.adiar(
      c,
      proximaDoEstorno(c.tentativas).getTime() - Date.now(),
    );
  }
}

function idade(c: Conferencia): number {
  return Date.now() - c.createdAt.getTime();
}

/** "24/12", no relógio da loja. */
function diaDaLoja(quando: Date): string {
  const { dia, mes } = paredeEm(quando);
  return `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}`;
}

/** Os itens que o Regem mostra no cupom. Cobrança que nem chegou a virar pedido leva um só, genérico. */
function itensDo(
  bruto: unknown,
): Array<{ codigoPdv: string; quantidade: number }> {
  const itens = (Array.isArray(bruto) ? bruto : [])
    .map((i) => i as { codigoPdv?: unknown; quantidade?: unknown })
    .filter((i) => typeof i.codigoPdv === 'string' && i.codigoPdv !== '')
    .map((i) => ({
      codigoPdv: i.codigoPdv as string,
      quantidade: Number(i.quantidade) > 0 ? Number(i.quantidade) : 1,
    }));
  return itens.length > 0
    ? itens
    : [{ codigoPdv: 'Pedido do totem', quantidade: 1 }];
}
