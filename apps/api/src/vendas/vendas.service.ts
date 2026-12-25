import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CatalogoPublicacaoService } from '../catalogo/catalogo-publicacao.service';
import { RegemInboundService } from '../integracoes/regem/regem-inbound.service';
import {
  RegemErroNfce,
  RegemNfce,
  RegemRecusouError,
  RegemSalesClient,
  senhaComSerie,
  type RegemVendaExternaResposta,
} from '../integracoes/regem/regem-sales.client';
import {
  CancelamentoService,
  type EstornoResultado,
} from '../pagamentos/cancelamento.service';
import { ConferenciaRegistro } from '../pagamentos/conferencia-registro.service';
import {
  ConferirVendaDto,
  VendaFalhaTotemDto,
  VendaTotemDto,
} from './dto/venda-totem.dto';

/** Plataforma reportada ao Regem (origem da venda). */
const PLATAFORMA = 'GoGeM Totem';

/**
 * Converte centavos inteiros → reais decimais com 2 casas (formato do fio do
 * Regem, que compara `somaPag` com o total em reais). Ex.: 2990 → 29.9.
 */
function centavosParaReais(centavos: number): number {
  return Math.round(centavos) / 100;
}

/**
 * Contexto do dispositivo autenticado (do DeviceTokenGuard, via `@DeviceCtx()`).
 * Só usamos `deviceId` aqui; `tenantId` é aplicado pelo middleware do Prisma.
 */
export interface DeviceCtxInfo {
  tenantId: string;
  deviceId: string;
  unidadeId: string | null;
}

/** Resultado devolvido ao totem. */
export interface VendaTotemResultado {
  comandaId: string;
  /**
   * A senha que o cliente leva no papel e na tela, já com a série ("T-5"): o número sozinho se
   * repete com o do balcão no mesmo dia. Só o número quando o Regem não informa a série.
   */
  senha?: number | string | null;
  total?: number | null;
  /**
   * Resultado fiscal (contrato do Regem #574): `null` = não se espera nota; `autorizada` ou
   * `contingencia` com o `danfe` para imprimir; `nao_emitida` com o `erro` — a venda foi
   * desfeita no Regem e o pagamento, estornado aqui.
   */
  nfce?: RegemNfce | null;
  idempotente?: boolean;
  /** A venda NÃO vale (nota não emitida, ou cancelada pelo painel/Regem). */
  cancelado?: boolean;
  /** O estorno feito agora (nota não emitida) — o totem mostra ao cliente. */
  estorno?: EstornoResultado;
}

/** A resposta da conferência feita antes de cobrar. */
export interface ConferenciaDaVenda {
  /** false = NÃO cobre: a venda seria recusada depois de o cliente pagar. */
  confere: boolean;
  /** O texto para o cliente (só quando não confere). */
  motivo: string | null;
  /**
   * O impedimento é da loja, não do pedido (o Regem fora do ar, o cupom fiscal que não sai): vale
   * conferir de novo em segundos, e o pedido pago no caixa segue — nada se cobra no totem.
   */
  tentarDeNovo?: boolean;
}

const MSG_SEM_RESPOSTA =
  'O sistema da loja está sem resposta agora. Espere um minuto e tente de novo, ou peça no balcão — nada foi cobrado.';

/** O Regem só emite a nota junto com a venda: sem ela, a venda paga seria desfeita e estornada. */
const SEM_NOTA_FISCAL = 'NOTA_FISCAL_NAO_SAIRIA';
const MSG_SEM_NOTA_FISCAL =
  'Cartão e PIX estão indisponíveis agora: o cupom fiscal não está saindo. Peça para pagar no caixa ou chame um atendente — nada foi cobrado.';

/** De quanto em quanto a DMS é avisada de que o totem está sem cobrar (ele pergunta a cada 3 s). */
const AVISAR_SEM_COBRAR_MS = 5 * 60_000;
/**
 * O totem espera 15 s pela conferência e, sem resposta, COBRA. Com o DMS ID ou o Regem se arrastando,
 * quem responde é daqui, com folga para a rede da loja: "não cobre, tente de novo".
 */
const RESPONDER_AO_TOTEM_MS = 10_000;
/** Quanto a conferência espera o cardápio novo: o cliente está na frente do totem. */
const ESPERAR_CARDAPIO_MS = 8_000;
/** Recusas seguidas valem uma busca só do cardápio. */
const REPETIR_CARDAPIO_MS = 30_000;

/**
 * O que o cliente lê quando a venda não passaria. O texto do Regem fala em código e em centavos: fica
 * para a DMS.
 */
function motivoParaOCliente(codigo: string | null): string {
  switch (codigo) {
    case 'TOTAL_DIFERENTE_DO_COBRADO':
      return 'O preço de um item mudou agora. Refaça o pedido, por favor — nada foi cobrado.';
    case 'CODIGO_NAO_ENCONTRADO':
      return 'Um item do pedido saiu do cardápio agora. Refaça o pedido, por favor — nada foi cobrado.';
    default:
      return 'Este pedido não pode ser concluído no totem agora. Chame um atendente — nada foi cobrado.';
  }
}

/** O que o cliente lê quando o que ele escolheu acabou enquanto montava o pedido. */
function motivoAcabou(nomes: string[]): string {
  const lista = [...new Set(nomes)].map((n) => `“${n}”`);
  const oQue =
    lista.length === 1
      ? `${lista[0]} acabou agora e saiu`
      : `${lista.join(', ')} acabaram agora e saíram`;
  return `${oQue} do cardápio. Refaça o pedido, por favor — nada foi cobrado.`;
}

/**
 * O motivo da venda desfeita por falta de nota, no MESMO formato que o Regem grava
 * (`motivoVendaDesfeita`): quem lê os dois relatórios vê o mesmo texto.
 */
export function motivoNotaNaoEmitida(erro?: RegemErroNfce | null): string {
  if (!erro) return 'NFC-e não emitida';
  const cod = erro.codigo ? ` ${erro.codigo}` : '';
  return `NFC-e não emitida (${erro.etapa}${cod}): ${erro.motivo}`.slice(
    0,
    500,
  );
}

/**
 * Traduz a falha do repasse ao Regem para o totem, preservando a CLASSE do erro:
 *  - recusa definitiva do Regem → 422 (reenviar dá o mesmo: o totem tira da fila e estorna);
 *  - rede, tempo esgotado, 5xx, integração sem configuração → 503 (o totem reenvia depois).
 * Antes tudo virava 500 genérico, e o totem insistia para sempre numa venda recusada — e
 * parava a fila inteira atrás dela.
 */
function erroParaTotem(err: unknown): Error {
  if (err instanceof RegemRecusouError) {
    return new UnprocessableEntityException({
      message: `O sistema da loja recusou a venda: ${err.motivo}`,
      motivo: err.motivo,
    });
  }
  const m = err instanceof Error ? err.message : String(err);
  return new ServiceUnavailableException(
    `Sistema da loja indisponível agora — a venda será reenviada: ${m}`.slice(
      0,
      500,
    ),
  );
}

/**
 * VendasService — repasse da venda de totem ao Regem (issue #12.2).
 *
 * O totem fala SÓ com o GoGeM. Este serviço grava o `Pedido` (tenant-scoped) e
 * lança a venda no Regem (`RegemSalesClient`), guardando o token da integração
 * no servidor — o token do Regem não se espalha por totem.
 *
 * Idempotência dupla (CLAUDE.md §1):
 *   - LOCAL: `Pedido` tem unique `(tenantId, idempotencyKey)`. Se já existe e
 *     está `enviado`, devolvemos o resultado guardado SEM repostar no Regem.
 *   - REMOTA: o próprio endpoint do Regem dedupe pela mesma `idempotencyKey`.
 *
 * Multi-tenant (§2): NUNCA passamos `tenantId` à mão — o `tenantScopeMiddleware`
 * injeta o tenant do contexto (aberto pelo TenantContextInterceptor a partir do
 * `req.user.tenantId` que o DeviceTokenGuard setou).
 */
@Injectable()
export class VendasService {
  private readonly logger = new Logger(VendasService.name);
  /** Por empresa: a última vez que se avisou de cada motivo de não cobrar, e a busca do cardápio em curso. */
  private readonly avisadoSemCobrar = new Map<string, number>();
  private readonly buscasDoCardapio = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly regem: RegemSalesClient,
    private readonly cancelamento: CancelamentoService,
    private readonly conferencia: ConferenciaRegistro,
    private readonly inbound: RegemInboundService,
    private readonly catalogo: CatalogoPublicacaoService,
  ) {}

  async registrarVendaTotem(
    ctx: DeviceCtxInfo,
    dto: VendaTotemDto,
  ): Promise<VendaTotemResultado> {
    // 1. Idempotência local: o middleware escopa por tenant (não adicionamos
    //    tenantId à mão). Se já foi enviado, devolvemos o guardado.
    const existente = await this.prisma.pedido.findFirst({
      where: { idempotencyKey: dto.idempotencyKey },
    });

    // Já concluído: devolve a MESMA resposta da primeira vez — com a nota. O totem reenvia
    // justamente quando a primeira resposta se perdeu; devolver só comanda e senha fazia o
    // cliente sair sem o DANFE de uma nota emitida (ERR-019).
    // CANCELADO não reabre nunca: reenviar ao Regem traria de volta ao faturamento uma venda
    // desfeita (nota não emitida) ou cancelada pelo painel.
    if (
      existente &&
      (existente.status === 'enviado' || existente.status === 'cancelado')
    ) {
      return respostaGuardada(existente);
    }

    // 2. Cria (ou reabre um pedido que falhou) em status `pendente`. O
    //    `tenantId` NÃO entra no data — o middleware injeta (§2); o cast segue
    //    o padrão do DispositivoService (satisfies Omit<...,'tenantId'>).
    // Forma REAL do cartão: o cliente escolhe crédito/débito/voucher NA
    // maquininha, então o totem manda 'credito' como placeholder. Corrige pela
    // forma real (do PointPayment) — vale pro relatório do GoGeM E pro Regem.
    const pagamentosReais = await this.corrigirFormaCartao(dto);
    const itens = dto.itens as unknown as Prisma.InputJsonValue;
    const pagamentos = pagamentosReais as unknown as Prisma.InputJsonValue;
    // Total do pedido (centavos) = soma dos pagamentos — base do faturamento.
    const totalCentavos = pagamentosReais.reduce(
      (s, p) => s + (p.valor || 0),
      0,
    );

    let pedido: { id: string };
    if (existente) {
      // Reabre SÓ o que não foi resolvido no meio-tempo: a conferência pode ter acabado de devolver
      // o dinheiro (pedido cancelado) — vendê-lo agora daria a comida e o valor de volta.
      const reaberto = await this.prisma.pedido.updateMany({
        where: { id: existente.id, status: { in: ['falha', 'pendente'] } },
        data: {
          status: 'pendente',
          erro: null,
          cpf: dto.cpf ?? null,
          cliente: dto.cliente ?? null,
          consumo: dto.consumo ?? 'local',
          dispositivoId: ctx.deviceId,
          itens,
          pagamentos,
          totalCentavos,
          taxaServicoPct: dto.taxaServicoPct ?? null,
          senhaLocal: dto.senhaLocal ?? null,
        },
      });
      if (reaberto.count === 0) {
        const agora = await this.prisma.pedido.findFirst({
          where: { id: existente.id },
        });
        return respostaGuardada(agora ?? existente);
      }
      pedido = { id: existente.id };
    } else {
      const data = {
        idempotencyKey: dto.idempotencyKey,
        status: 'pendente',
        cpf: dto.cpf ?? null,
        cliente: dto.cliente ?? null,
        consumo: dto.consumo ?? 'local',
        dispositivoId: ctx.deviceId,
        itens,
        pagamentos,
        totalCentavos,
        taxaServicoPct: dto.taxaServicoPct ?? null,
        senhaLocal: dto.senhaLocal ?? null,
      } satisfies Omit<Prisma.PedidoUncheckedCreateInput, 'tenantId'>;
      const criado = await this.criarPedido(data);
      // A mesma venda chegou outra vez neste instante, e a outra chamada a gravou primeiro: daqui em
      // diante esta é um reenvio (a leitura agora acha o pedido).
      if (!criado) return this.registrarVendaTotem(ctx, dto);
      pedido = criado;
    }

    // 2.5 DINHEIRO: NÃO é venda fechada. Vira RETIRADA "a receber" no Regem
    //     (/delivery/totem-dinheiro), cobrada no balcão. Relay best-effort — o
    //     cliente já tem o cupom "EFETUAR PAGAMENTO NO CAIXA".
    const ehDinheiro =
      pagamentosReais.length > 0 &&
      pagamentosReais.every(
        (p) => (p.forma ?? '').toLowerCase() === 'dinheiro',
      );
    if (ehDinheiro) {
      return this.relayDinheiro(pedido.id, dto, totalCentavos);
    }

    // 3. Repassa ao Regem. Falha → grava `falha` + erro e RELANÇA (o totem
    //    re-tenta depois com a MESMA idempotencyKey; o Regem também dedupe).
    let resposta: RegemVendaExternaResposta;
    try {
      resposta = await this.regem.lancarVendaExterna({
        idempotencyKey: dto.idempotencyKey,
        itens: dto.itens,
        // Borda de saída: o Regem espera REAIS decimais e senha em string
        // (o GoGeM guarda tudo em centavos/inteiro internamente).
        pagamentos: pagamentosReais.map((p) => ({
          forma: p.forma,
          valor: centavosParaReais(p.valor),
          nsu: p.nsu,
          autorizacao: p.autorizacao,
          formaPagamentoId: p.formaPagamentoId,
        })),
        cpf: dto.cpf,
        cliente: dto.cliente,
        taxaServicoPct: dto.taxaServicoPct,
        plataforma: PLATAFORMA,
        consumo: dto.consumo ?? 'local',
        senhaPlataforma:
          dto.senhaLocal != null ? String(dto.senhaLocal) : undefined,
      });
    } catch (err) {
      const motivo = err instanceof Error ? err.message : String(err);
      await this.gravarFalha(pedido.id, motivo);
      this.logger.warn(
        `Venda ${dto.idempotencyKey} falhou no Regem: ${motivo}`,
      );
      if (err instanceof RegemRecusouError) {
        // Não há venda, e não vai haver: o dinheiro volta. O totem pede o estorno já em seguida; se
        // ele não conseguir (apagou, sem rede), a rotina pede depois de um minuto.
        await this.marcar(() =>
          this.conferencia.desistir(
            dto.idempotencyKey,
            `O sistema da loja recusou a venda: ${err.motivo}`,
            { mesmoAvisado: true, conferirEmMs: 60_000 },
          ),
        );
      }
      throw erroParaTotem(err);
    }

    // 4. Sucesso: guarda o resultado do Regem.
    await this.prisma.pedido.update({
      where: { id: pedido.id },
      data: {
        status: 'enviado',
        erro: null,
        regemComandaId: resposta.comandaId,
        regemSenha: resposta.senha ?? null,
        regemResposta: resposta as unknown as Prisma.InputJsonValue,
      },
    });

    // 5. A NOTA NÃO SAIU (Regem #574): no totem, sem cupom fiscal não há compra — o Regem já
    //    desfez a venda. O pagamento é estornado AQUI, na hora, sem depender de o totem voltar
    //    a falar com a nuvem, e o pedido fica cancelado com o motivo fiscal (é o que o
    //    relatório mostra). Idempotente: o totem pedir o estorno de novo não estorna em dobro.
    if (resposta.nfce?.status === 'nao_emitida') {
      const motivo = motivoNotaNaoEmitida(resposta.nfce.erro);
      const r = await this.cancelamento.estornarPorOrder(
        dto.idempotencyKey,
        motivo,
        'regem-fiscal',
        { etapa: resposta.nfce.erro?.etapa },
      );
      this.logger.warn(
        `Venda ${dto.idempotencyKey} sem NFC-e — desfeita no Regem, estorno ${r.estorno.feito ? 'solicitado' : 'NÃO saiu'}: ${motivo}`,
      );
      return {
        comandaId: resposta.comandaId,
        senha: senhaComSerie(resposta.senha, resposta.senhaPrefixo),
        total: resposta.total,
        nfce: resposta.nfce,
        cancelado: true,
        estorno: r.estorno,
      };
    }
    await this.marcar(() => this.conferencia.vendida(dto.idempotencyKey));

    return {
      comandaId: resposta.comandaId,
      senha: senhaComSerie(resposta.senha, resposta.senhaPrefixo),
      total: resposta.total,
      nfce: resposta.nfce ?? null,
    };
  }

  /**
   * Antes de cobrar: a venda passaria no Regem? Não cobra o que ele recusaria, nem enquanto ele não
   * recebe pedidos — o cliente pagaria e a cozinha não saberia —, nem o que a loja já não tem. Sem como
   * conferir, a venda segue.
   */
  async conferirVendaTotem(
    ctx: DeviceCtxInfo,
    dto: ConferirVendaDto,
  ): Promise<ConferenciaDaVenda> {
    let prazo: NodeJS.Timeout | undefined;
    const passouDoPrazo = new Promise<null>((ok) => {
      prazo = setTimeout(() => ok(null), RESPONDER_AO_TOTEM_MS);
    });
    try {
      const r = await Promise.race([
        this.conferirNoRegem(ctx, dto),
        passouDoPrazo,
      ]);
      if (r) return r;
    } finally {
      clearTimeout(prazo);
    }
    void this.avisarSemCobrar(
      ctx,
      'a conferência no Regem passou do prazo.',
      'sem-resposta',
    );
    return { confere: false, motivo: MSG_SEM_RESPOSTA, tentarDeNovo: true };
  }

  private async conferirNoRegem(
    ctx: DeviceCtxInfo,
    dto: ConferirVendaDto,
  ): Promise<ConferenciaDaVenda> {
    const r = await this.regem.conferirVenda({
      itens: dto.itens,
      totalCentavos: dto.totalCentavos,
      taxaServicoPct: dto.taxaServicoPct,
    });
    if (r.situacao === 'indisponivel') {
      await this.avisarSemCobrar(
        ctx,
        `o Regem não receberia o pedido agora. ${r.mensagem}`,
        'sem-resposta',
      );
      return { confere: false, motivo: MSG_SEM_RESPOSTA, tentarDeNovo: true };
    }
    if (r.situacao !== 'nao_confere') {
      const motivo = await this.acabouAgora(
        ctx,
        dto,
        r.situacao === 'confere' ? r.pausados : [],
      );
      return { confere: motivo === null, motivo };
    }
    if (r.codigo === SEM_NOTA_FISCAL) {
      await this.avisarSemCobrar(
        ctx,
        `o cupom fiscal não sairia. ${r.mensagem ?? ''}`,
        'sem-nota',
      );
      return {
        confere: false,
        motivo: MSG_SEM_NOTA_FISCAL,
        tentarDeNovo: true,
      };
    }
    // O cardápio do totem está diferente do cadastro do Regem: a DMS precisa saber, a cada vez.
    await this.conferencia.alertar({
      orderId: 'antes de cobrar',
      dispositivoId: ctx.deviceId,
      nivel: 'aviso',
      mensagem: `Venda barrada antes de cobrar: ${r.mensagem ?? r.codigo ?? 'o Regem não aceitaria'}`,
      detalhe: {
        codigo: r.codigo,
        totalCentavos: dto.totalCentavos,
        itens: dto.itens.map((i) => `${i.quantidade}x ${i.codigoPdv}`),
      },
    });
    await this.buscarCardapioNovo(ctx.tenantId);
    return { confere: false, motivo: motivoParaOCliente(r.codigo) };
  }

  /**
   * Um item do pedido acabou, e o totem ainda o mostra (ele relê o cardápio de minuto em minuto): o
   * cliente pagaria pelo que a loja não tem. Devolve o que dizer a ele; nulo = pode cobrar.
   *
   * O GoGeM já sabe → barra na hora. Só o Regem sabe (`pausados`) → busca o cardápio, e barra se ele
   * confirmar: é por ele que o totem tira o item do pedido, e sem isso o cliente ficaria sem saída.
   */
  private async acabouAgora(
    ctx: DeviceCtxInfo,
    dto: ConferirVendaDto,
    pausados: string[],
  ): Promise<string | null> {
    try {
      const doRegem =
        pausados.length && (await this.inbound.disponibilidadeSegueRegem())
          ? pausados
          : [];
      const codigos = dto.itens.map((i) => i.codigoPdv);
      // Com o mesmo código à venda noutro lugar, só o Regem diz que é o deste pedido que saiu.
      const acabaram = async () =>
        (await this.catalogo.foraDaVenda(codigos)).filter(
          (x) => !x.aindaAVenda || doRegem.includes(x.codigo),
        );
      let fora = await acabaram();
      if (!fora.length && doRegem.length) {
        await this.buscarCardapioNovo(ctx.tenantId);
        fora = await acabaram();
      }
      if (fora.length) return motivoAcabou(fora.map((x) => x.nome));
    } catch (e) {
      // Falha daqui não impede a loja de vender.
      this.logger.warn(
        `Não deu para ver se algum item acabou: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return null;
  }

  private async avisarSemCobrar(
    ctx: DeviceCtxInfo,
    mensagem: string,
    assunto: string,
  ): Promise<void> {
    const chave = `${ctx.tenantId}:${assunto}`;
    const agora = Date.now();
    if (agora - (this.avisadoSemCobrar.get(chave) ?? 0) < AVISAR_SEM_COBRAR_MS)
      return;
    this.avisadoSemCobrar.set(chave, agora);
    await this.conferencia.alertar({
      orderId: 'antes de cobrar',
      dispositivoId: ctx.deviceId,
      nivel: 'aviso',
      mensagem: `O totem não cobrou: ${mensagem}`.trim(),
    });
  }

  /**
   * Traz a mudança do Regem agora, sem esperar a volta de 5 min: senão o cliente refaria o pedido com
   * o mesmo preço velho. Nunca lança, e não segura o totem além do prazo (a busca segue sozinha).
   */
  private async buscarCardapioNovo(tenantId: string): Promise<void> {
    let busca = this.buscasDoCardapio.get(tenantId);
    if (!busca) {
      busca = this.inbound
        .atualizarCardapio(tenantId)
        .then(
          () => undefined,
          (e: unknown) =>
            this.logger.warn(
              `Cardápio não atualizado depois da recusa: ${e instanceof Error ? e.message : String(e)}`,
            ),
        )
        .finally(() => {
          setTimeout(
            () => this.buscasDoCardapio.delete(tenantId),
            REPETIR_CARDAPIO_MS,
          ).unref();
        });
      this.buscasDoCardapio.set(tenantId, busca);
    }
    let prazo: NodeJS.Timeout | undefined;
    await Promise.race([
      busca,
      new Promise<void>((ok) => {
        prazo = setTimeout(ok, ESPERAR_CARDAPIO_MS);
      }),
    ]);
    clearTimeout(prazo);
  }

  /** Grava o pedido; `null` = outra chamada já gravou o mesmo (chave única por empresa). */
  private async criarPedido(
    data: Omit<Prisma.PedidoUncheckedCreateInput, 'tenantId'>,
  ): Promise<{ id: string } | null> {
    try {
      return await this.prisma.pedido.create({
        data: data as Prisma.PedidoUncheckedCreateInput,
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        return null;
      }
      throw e;
    }
  }

  /**
   * A falha só vale para o pedido que ainda está em andamento. O totem reenvia o que não respondeu
   * em 45 s, e as duas chamadas correm juntas: a que falhou não pode rebaixar o pedido que a outra
   * já concluiu no Regem.
   */
  private async gravarFalha(pedidoId: string, motivo: string): Promise<void> {
    await this.prisma.pedido.updateMany({
      where: { id: pedidoId, status: 'pendente' },
      data: { status: 'falha', erro: motivo },
    });
  }

  /**
   * Marca na conferência sem poder derrubar a resposta ao totem: a rotina relê o pedido e chega ao
   * mesmo lugar sozinha.
   */
  private async marcar(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      this.logger.warn(
        `Conferência do pagamento não marcada: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /**
   * Relay do pedido em DINHEIRO → RETIRADA "a receber" no Regem
   * (`/delivery/totem-dinheiro`), cobrada no balcão. Em falha grava `falha` + motivo e
   * DEVOLVE O ERRO ao totem (503 passageiro / 422 recusa): o totem imprime o cupom com a
   * senha local do mesmo jeito e a fila dele reenvia. Antes respondia 201 com a senha local
   * e ninguém reenviava — o pedido nunca chegava ao balcão (ERR-015).
   */
  private async relayDinheiro(
    pedidoId: string,
    dto: VendaTotemDto,
    totalCentavos: number,
  ): Promise<VendaTotemResultado> {
    try {
      const resp = await this.regem.lancarTotemDinheiro({
        idempotencyKey: dto.idempotencyKey,
        itens: dto.itens,
        cliente: dto.cliente ?? undefined,
        senhaPlataforma:
          dto.senhaLocal != null ? String(dto.senhaLocal) : undefined,
        totalCentavos,
        consumo: dto.consumo ?? 'local',
        cpf: dto.cpf || undefined,
      });
      await this.prisma.pedido.update({
        where: { id: pedidoId },
        data: {
          status: 'enviado',
          erro: null,
          regemComandaId: resp.comandaId ?? null,
          regemSenha: resp.senha ?? null,
          regemResposta: resp as unknown as Prisma.InputJsonValue,
        },
      });
      return {
        comandaId: resp.comandaId ?? '',
        senha:
          senhaComSerie(resp.senha, resp.senhaPrefixo) ??
          dto.senhaLocal ??
          null,
        total: resp.total,
      };
    } catch (err) {
      const motivo = err instanceof Error ? err.message : String(err);
      await this.gravarFalha(pedidoId, motivo);
      this.logger.warn(
        `Dinheiro ${dto.idempotencyKey} — relay /delivery/totem-dinheiro falhou: ${motivo}`,
      );
      throw erroParaTotem(err);
    }
  }

  /**
   * Reporta um pagamento que NÃO passou (erro/recusa/timeout/cancelamento).
   * Grava o `Pedido` local como `falha` + `motivo` (espelho p/ relatórios) e
   * relata ao Regem (cupom "não passou"). NUNCA relança — é best-effort: o
   * cliente já viu o erro na tela do totem. NÃO baixa estoque nem caixa.
   */
  async registrarFalhaTotem(
    ctx: DeviceCtxInfo,
    dto: VendaFalhaTotemDto,
  ): Promise<{ ok: boolean }> {
    const totalCentavos = dto.pagamentos.reduce(
      (s, p) => s + (p.valor || 0),
      0,
    );
    const formaTentada = dto.pagamentos[0]?.forma ?? 'desconhecida';
    const itens = dto.itens as unknown as Prisma.InputJsonValue;
    const pagamentos = dto.pagamentos as unknown as Prisma.InputJsonValue;

    // 0. O totem disse que não vai concluir: se este pagamento tiver entrado (ou entrar), volta.
    //    Vale mesmo com o "aprovado" já avisado — quem o recebeu é que está dizendo que não vendeu.
    await this.marcar(() =>
      this.conferencia.desistir(dto.idempotencyKey, dto.motivo, {
        mesmoAvisado: true,
      }),
    );

    // 1. Espelho local: grava/atualiza o Pedido como 'falha' + motivo. Nunca
    //    sobrescreve um pedido já 'enviado' (uma falha anterior à retentativa
    //    bem-sucedida não deve apagar a venda), um 'pendente' (a venda está sendo
    //    enviada agora: rebaixado, a rotina devolveria o dinheiro dela) nem um
    //    'cancelado' (o dinheiro já está voltando). Idempotente por idempotencyKey.
    try {
      const existente = await this.prisma.pedido.findFirst({
        where: { idempotencyKey: dto.idempotencyKey },
      });
      if (!existente || existente.status === 'falha') {
        const data = {
          status: 'falha',
          erro: dto.motivo,
          cpf: dto.cpf ?? null,
          cliente: dto.cliente ?? null,
          consumo: dto.consumo ?? 'local',
          dispositivoId: ctx.deviceId,
          itens,
          pagamentos,
          totalCentavos,
          senhaLocal: dto.senhaLocal ?? null,
        };
        if (existente) {
          await this.prisma.pedido.updateMany({
            where: { id: existente.id, status: 'falha' },
            data,
          });
        } else {
          await this.prisma.pedido.create({
            data: {
              idempotencyKey: dto.idempotencyKey,
              ...data,
            } as Prisma.PedidoUncheckedCreateInput,
          });
        }
      }
    } catch (err) {
      this.logger.warn(
        `Falha ao gravar Pedido 'falha' ${dto.idempotencyKey}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    // 2. Relata ao Regem (best-effort — cupom "não passou" + motivo).
    await this.regem.relatarFalha({
      idempotencyKey: dto.idempotencyKey,
      itens: dto.itens,
      formaTentada,
      totalCentavos,
      senhaPlataforma:
        dto.senhaLocal != null ? String(dto.senhaLocal) : undefined,
      motivo: dto.motivo,
    });

    return { ok: true };
  }

  /**
   * Troca o rótulo do pagamento de cartão pela forma REAL do MP Point. O totem
   * manda 'credito' como placeholder (o cliente só escolhe crédito/débito/
   * voucher NA maquininha). Se há um PointPayment aprovado deste pedido
   * (orderId = idempotencyKey), usa o `tipo` já enriquecido pelo backend
   * (credito|debito|voucher|…). PIX/dinheiro não mudam. Se não houver
   * PointPayment ou o `tipo` ainda for o placeholder inglês ('credit'/'debit',
   * = o enriquecimento no MP não rodou), mantém o que veio do totem.
   */
  private async corrigirFormaCartao(
    dto: VendaTotemDto,
  ): Promise<
    Array<VendaTotemDto['pagamentos'][number] & { bandeira?: string }>
  > {
    const pp = await this.prisma.pointPayment.findFirst({
      where: { orderId: dto.idempotencyKey },
    });
    const real = pp?.status === 'approved' ? pp.tipo : null;
    if (!real || real === 'credit' || real === 'debit') return dto.pagamentos;
    const bandeira = pp?.bandeira ?? undefined;
    return dto.pagamentos.map((p) =>
      ehCartao(p.forma)
        ? { ...p, forma: real, ...(bandeira ? { bandeira } : {}) }
        : p,
    );
  }
}

/**
 * A resposta guardada da primeira vez (idempotência). Pedido cancelado sem resposta do Regem (o
 * dinheiro voltou antes de a venda chegar lá) responde `cancelado: true`, e o totem diz ao cliente
 * que não se concluiu. Era 409 — que o totem lê como "já foi processado": imprimia a senha de um
 * pedido que não existia.
 */
function respostaGuardada(p: {
  status: string;
  regemComandaId: string | null;
  regemSenha: number | null;
  regemResposta: Prisma.JsonValue | null;
}): VendaTotemResultado {
  const r = (p.regemResposta ?? null) as RegemVendaExternaResposta | null;
  const cancelado = p.status === 'cancelado';
  return {
    comandaId: p.regemComandaId ?? r?.comandaId ?? '',
    senha: senhaComSerie(p.regemSenha ?? r?.senha, r?.senhaPrefixo),
    total: r?.total ?? null,
    nfce: r?.nfce ?? null,
    idempotente: true,
    ...(cancelado ? { cancelado: true } : {}),
  };
}

/** Rótulos que representam cartão (placeholder do totem) — não PIX/dinheiro. */
function ehCartao(forma: string): boolean {
  const f = (forma ?? '').toLowerCase();
  return f !== 'pix' && f !== 'dinheiro';
}
