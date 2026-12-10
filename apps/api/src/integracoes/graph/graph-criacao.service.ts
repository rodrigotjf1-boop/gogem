import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, type GraphCriacao } from '@prisma/client';

import { ErroMcp } from '../../dms/integracao-dms';
import { MidiaService } from '../../midia/midia.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  baixarImagemPublica,
  ErroAoBaixar,
  tipoPelosBytes,
  type Baixador,
} from './baixar-imagem';
import {
  CRIANDO_VENCE_MS,
  DIAS_NA_LISTA,
  FOTO_MAX_BYTES,
  FOTOS_SOMA_MAX_BYTES,
  lerPedidoDeGif,
  lerPedidoDeImagem,
  resumoDoPedido,
  resumoDosBytes,
  tipoAceitoPeloGraph,
  urlsDoCarrossel,
  type ArquivoEnviado,
  type Formato,
  type TipoParaOGraph,
} from './graph-criacao.regras';
import { GraphPortaService } from './graph-porta.service';
import {
  franquiaDe,
  RECURSOS_DO_GRAPH,
  type ConfigDoGraph,
  type Franquia,
} from './graph.regras';

type Ligado = Extract<ConfigDoGraph, { ligado: true }>;

export interface QuemCria {
  userId: string;
  tenantId: string;
}

/** Uma criação como o painel mostra. Nunca o segredo nem a chave do armazenamento. */
export interface CriacaoNaTela {
  id: string;
  tipo: string;
  situacao: 'criando' | 'feita';
  url: string | null;
  formato: string | null;
  pedido: string | null;
  criadaEm: string;
  criadaPor: string | null;
}

export interface ResultadoDaCriacao {
  criacao: CriacaoNaTela;
  /** A franquia de imagem do mês depois desta (o Graph diz); null no GIF ou se não veio. */
  franquia: Franquia | null;
}

const PRAZO_DA_IMAGEM_MS = 90_000;
const PRAZO_DO_GIF_MS = 30_000;
const PRAZO_DA_FOTO_MS = 15_000;
const GIF_MAX_BYTES = 2 * 1024 * 1024;
const RESULTADO_MAX_BYTES = 25 * 1024 * 1024;
const LIMPEZA_POR_VEZ = 20;

const SEM_GRAPH =
  'Não deu para falar com o DMS Graph agora. Nada foi descontado da franquia. Tente de novo: com o mesmo pedido, se ficou pronto do outro lado, aparece aqui sem contar duas vezes.';
const NAO_LIGADO =
  'O DMS Graph ainda não está ligado ao GoGeM. O presidente liga em Integrações › DMS Graph.';
const NAO_DISPONIVEL =
  'O DMS Graph ainda não está disponível neste servidor. Avise o suporte do GoGeM.';

const EXTENSAO: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

/** Uma foto para o Graph: o formato que a porta pede. */
type FotoDoPedido = { mimeType: TipoParaOGraph; arquivoBase64: string };

/**
 * O "Criar com IA" do carrossel (G2): a imagem (editar a foto do catálogo, das fotos enviadas, ou
 * criar sem foto) e o movimento simples (GIF). A ordem de sempre:
 *   1. o pedido conferido na borda (as regras);
 *   2. a linha da tentativa reservada pela chave — repetir não cria outra nem cobra de novo (a
 *      chave que vai ao Graph é a da linha, e o Graph devolve a guardada por 24 h);
 *   3. as fotos baixadas com proteção (só https público) e o Graph chamado;
 *   4. o resultado copiado para o armazenamento do GoGeM (D8: o totem nunca lê do Graph) e a linha
 *      fechada `feita`, ou `falhou` com o motivo (a mesma chave pode tentar de novo).
 */
@Injectable()
export class GraphCriacaoService {
  private readonly logger = new Logger('DmsGraph');
  /** O download das fotos. O teste troca. */
  baixar: Baixador = baixarImagemPublica;

  constructor(
    private readonly prisma: PrismaService,
    private readonly porta: GraphPortaService,
    private readonly midia: MidiaService,
  ) {}

  // ───────────────────────────── a lista ─────────────────────────────

  /** As criações da empresa nos últimos 7 dias (as não descartadas), da mais nova para a mais velha. */
  async listar(quem: QuemCria): Promise<{ criacoes: CriacaoNaTela[] }> {
    await this.limpar(quem.tenantId).catch((e: unknown) =>
      this.logger.warn(`limpeza das criações: ${texto(e)}`),
    );
    const desde = new Date(Date.now() - DIAS_NA_LISTA * 24 * 3_600_000);
    const linhas = await this.prisma.graphCriacao.findMany({
      where: {
        tenantId: quem.tenantId,
        descartadaEm: null,
        criadaEm: { gte: desde },
        situacao: { in: ['criando', 'feita'] },
      },
      orderBy: { criadaEm: 'desc' },
      take: 60,
    });
    const agora = Date.now();
    return {
      criacoes: linhas
        .filter(
          (l) =>
            l.situacao === 'feita' ||
            agora - l.atualizadaEm.getTime() < CRIANDO_VENCE_MS,
        )
        .map(paraTela),
    };
  }

  // ───────────────────────────── a imagem ─────────────────────────────

  async criarImagem(
    quem: QuemCria,
    dados: unknown,
    arquivos: ArquivoEnviado[],
  ): Promise<ResultadoDaCriacao> {
    const p = lerPedidoDeImagem(dados, arquivos);
    const { cfg, ligacao, segredo } = await this.ligacao(quem.tenantId);

    const ferramenta = p.origem === 'sem' ? CRIAR_IMAGEM_F : EDITAR_IMAGEM_F;
    // As fontes, só pelo banco (sem rede): o produto tem foto; a referência está no carrossel.
    const produtos =
      p.origem === 'catalogo' ? await this.produtosComFoto(p.produtoIds) : [];
    if (p.referenciaUrl)
      await this.conferirReferencia(quem.tenantId, p.referenciaUrl);

    const pedidoHash = resumoDoPedido({
      ferramenta,
      pedido: p.pedido,
      formato: p.formato,
      fontes: [
        ...produtos.map((x) => `p:${x.id}`),
        ...arquivos.map((a) => `u:${resumoDosBytes(a.buffer)}`),
        ...(p.referenciaUrl ? [`r:${p.referenciaUrl}`] : []),
      ],
    });
    const reserva = await this.reservar(quem, p.chave, {
      tipo: 'imagem',
      ferramenta,
      pedido: p.pedido,
      pedidoHash,
      formato: p.formato,
    });
    if (reserva.pronta)
      return { criacao: paraTela(reserva.linha), franquia: null };
    const linha = reserva.linha;

    try {
      const fotos: FotoDoPedido[] = [];
      for (const x of produtos)
        fotos.push(
          await this.fotoDoEndereco(x.imagemUrl, `a foto de ${x.nome}`),
        );
      for (const a of arquivos) {
        const t = tipoPelosBytes(a.buffer);
        if (tipoAceitoPeloGraph(t))
          fotos.push({
            mimeType: t,
            arquivoBase64: a.buffer.toString('base64'),
          });
      }
      if (p.referenciaUrl)
        fotos.push(
          await this.fotoDoEndereco(p.referenciaUrl, 'a mídia de referência'),
        );
      const soma = fotos.reduce(
        (t, f) => t + (f.arquivoBase64.length * 3) / 4,
        0,
      );
      if (soma > FOTOS_SOMA_MAX_BYTES)
        throw new BadRequestException(
          'As fotos somadas passam de 12 MB. Escolha menos fotos.',
        );

      const argumentos =
        ferramenta === CRIAR_IMAGEM_F
          ? {
              descricao: p.pedido,
              proporcao: p.formato,
              tamanho: '2K',
              formato: 'jpeg',
              chaveIdempotencia: chaveDoGraph(linha.id),
            }
          : {
              fotos,
              instrucao: p.pedido,
              proporcao: p.formato,
              tamanho: '2K',
              formato: 'jpeg',
              chaveIdempotencia: chaveDoGraph(linha.id),
            };
      const dados = await this.porta
        .cliente(cfg, segredo, PRAZO_DA_IMAGEM_MS)
        .chamar(ferramenta, argumentos);
      const lida = lerArquivoDoGraph(dados, RESULTADO_MAX_BYTES);
      if (!lida || !['image/jpeg', 'image/png'].includes(lida.mimeType))
        throw new ErroDaResposta();
      const feita = await this.guardar(quem.tenantId, linha, lida);
      await this.marcarUso(quem.tenantId, ligacao.id);
      return {
        criacao: paraTela(feita),
        franquia: franquiaDe(
          (dados as { franquia?: unknown } | null)?.franquia,
        ),
      };
    } catch (e) {
      throw await this.falhou(quem.tenantId, linha, ligacao.id, e, 'imagem');
    }
  }

  // ───────────────────────────── o GIF ─────────────────────────────

  /** O movimento simples: uma imagem vira um GIF de 3 s (sem IA e sem franquia). */
  async criarGif(quem: QuemCria, corpo: unknown): Promise<ResultadoDaCriacao> {
    const p = lerPedidoDeGif(corpo);
    const { cfg, ligacao, segredo } = await this.ligacao(quem.tenantId);

    let url: string;
    let nome: string;
    let formato: string | null = null;
    if (p.base.tipo === 'produto') {
      const [x] = await this.produtosComFoto([p.base.id]);
      url = x.imagemUrl;
      nome = `a foto de ${x.nome}`;
    } else if (p.base.tipo === 'criacao') {
      const c = await this.prisma.graphCriacao.findFirst({
        where: {
          id: p.base.id,
          tenantId: quem.tenantId,
          tipo: 'imagem',
          situacao: 'feita',
          descartadaEm: null,
        },
      });
      if (!c?.url)
        throw new BadRequestException(
          'Esta imagem criada não está mais disponível. Escolha outra.',
        );
      url = c.url;
      nome = 'a imagem criada';
      formato = c.formato;
    } else {
      await this.conferirReferencia(quem.tenantId, p.base.url);
      url = p.base.url;
      nome = 'a mídia do carrossel';
    }

    const reserva = await this.reservar(quem, p.chave, {
      tipo: 'gif',
      ferramenta: ANIMAR_IMAGEM_F,
      pedido: null,
      pedidoHash: resumoDoPedido({ ferramenta: ANIMAR_IMAGEM_F, base: p.base }),
      formato,
    });
    if (reserva.pronta)
      return { criacao: paraTela(reserva.linha), franquia: null };
    const linha = reserva.linha;

    try {
      const foto = await this.fotoDoEndereco(url, nome);
      const dados = await this.porta
        .cliente(cfg, segredo, PRAZO_DO_GIF_MS)
        .chamar(ANIMAR_IMAGEM_F, { foto });
      const lida = lerArquivoDoGraph(dados, GIF_MAX_BYTES);
      if (!lida || lida.mimeType !== 'image/gif') throw new ErroDaResposta();
      const feita = await this.guardar(quem.tenantId, linha, lida);
      await this.marcarUso(quem.tenantId, ligacao.id);
      return { criacao: paraTela(feita), franquia: null };
    } catch (e) {
      throw await this.falhou(quem.tenantId, linha, ligacao.id, e, 'gif');
    }
  }

  // ───────────────────────────── descartar ─────────────────────────────

  /**
   * Descartar: some da lista e o arquivo sai do armazenamento. A linha fica (quem pediu o quê). A
   * que está no carrossel SALVO não se descarta: tirar do carrossel e salvar antes.
   */
  async descartar(quem: QuemCria, id: string): Promise<{ descartada: true }> {
    const c = await this.prisma.graphCriacao.findFirst({
      where: { id, tenantId: quem.tenantId, descartadaEm: null },
    });
    if (!c) throw new NotFoundException('Esta criação não existe mais.');
    if (c.url && (await this.urlsEmUso(quem.tenantId)).has(c.url))
      throw new ConflictException(
        'Esta mídia está no carrossel salvo. Tire do carrossel e salve a aparência antes de descartar.',
      );
    const feito = await this.prisma.graphCriacao.updateMany({
      where: { id: c.id, tenantId: quem.tenantId, descartadaEm: null },
      data: { descartadaEm: new Date() },
    });
    if (feito.count === 1 && c.chaveArmazenamento) {
      await this.apagarArquivo(quem.tenantId, c.id, c.chaveArmazenamento);
    }
    return { descartada: true };
  }

  // ───────────────────────────── a limpeza ─────────────────────────────

  /**
   * As descartadas e as vencidas (7 dias) que não estão no carrossel salvo perdem o arquivo; as que
   * estão ficam e vão para o fim da fila (a próxima limpeza olha as outras primeiro). Poucas por vez,
   * a cada leitura da lista: nada roda sozinho entre empresas.
   */
  async limpar(tenantId: string): Promise<void> {
    const vence = new Date(Date.now() - DIAS_NA_LISTA * 24 * 3_600_000);
    const candidatas = await this.prisma.graphCriacao.findMany({
      where: {
        tenantId,
        chaveArmazenamento: { not: null },
        OR: [{ descartadaEm: { not: null } }, { criadaEm: { lt: vence } }],
      },
      orderBy: [
        { conferidaEm: { sort: 'asc', nulls: 'first' } },
        { id: 'asc' },
      ],
      take: LIMPEZA_POR_VEZ,
      select: { id: true, url: true, chaveArmazenamento: true },
    });
    if (!candidatas.length) return;
    const emUso = await this.urlsEmUso(tenantId);
    for (const c of candidatas) {
      if (c.url && emUso.has(c.url)) {
        await this.prisma.graphCriacao.updateMany({
          where: { id: c.id, tenantId },
          data: { conferidaEm: new Date() },
        });
      } else if (c.chaveArmazenamento) {
        await this.apagarArquivo(tenantId, c.id, c.chaveArmazenamento);
      }
    }
  }

  // ───────────────────────────── o meio ─────────────────────────────

  private async ligacao(tenantId: string): Promise<{
    cfg: Ligado;
    ligacao: { id: string };
    segredo: string;
  }> {
    const cfg = this.porta.config();
    if (!cfg.ligado) throw new ConflictException(NAO_DISPONIVEL);
    const viva = await this.porta.ligacaoViva(tenantId);
    if (!viva) throw new ConflictException(NAO_LIGADO);
    const segredo = this.porta.abrirSegredo(tenantId, viva.segredoCifrado);
    if (!segredo)
      throw new ServiceUnavailableException(
        'Não deu para usar a ligação com o DMS Graph agora. Avise o suporte do GoGeM.',
      );
    return { cfg, ligacao: { id: viva.id }, segredo };
  }

  /** Os produtos pedidos, na ordem pedida, cada um com foto (o tenant pelo contexto). */
  private async produtosComFoto(
    ids: string[],
  ): Promise<{ id: string; nome: string; imagemUrl: string }[]> {
    const achados = await this.prisma.produto.findMany({
      where: { id: { in: ids } },
      select: { id: true, nome: true, imagemUrl: true },
    });
    return ids.map((id) => {
      const x = achados.find((a) => a.id === id);
      if (!x)
        throw new BadRequestException(
          'Um dos produtos não existe mais no catálogo.',
        );
      if (!x.imagemUrl)
        throw new BadRequestException(`${x.nome} não tem foto no catálogo.`);
      return { id: x.id, nome: x.nome, imagemUrl: x.imagemUrl };
    });
  }

  /** A referência (e a base do GIF do carrossel) é uma imagem do carrossel salvo ou uma criação da empresa. */
  private async conferirReferencia(
    tenantId: string,
    url: string,
  ): Promise<void> {
    const ap = await this.prisma.aparencia.findFirst({
      where: { tenantId },
      select: { descansoMidias: true },
    });
    if (urlsDoCarrossel(ap?.descansoMidias, true).has(url)) return;
    const criada = await this.prisma.graphCriacao.findFirst({
      where: {
        tenantId,
        url,
        tipo: 'imagem',
        situacao: 'feita',
        descartadaEm: null,
      },
      select: { id: true },
    });
    if (!criada)
      throw new BadRequestException(
        'A mídia escolhida não é uma imagem do carrossel salvo. Salve a aparência ou escolha outra.',
      );
  }

  /** As URLs que o carrossel salvo usa (o que a limpeza e o descartar não podem tirar). */
  private async urlsEmUso(tenantId: string): Promise<Set<string>> {
    const ap = await this.prisma.aparencia.findFirst({
      where: { tenantId },
      select: { descansoMidias: true },
    });
    return urlsDoCarrossel(ap?.descansoMidias);
  }

  /** Baixa uma foto (só https público, até 5 MB) no formato que a porta pede. */
  private async fotoDoEndereco(
    url: string,
    nome: string,
  ): Promise<FotoDoPedido> {
    try {
      const { bytes, mimeType } = await this.baixar(url, {
        maxBytes: FOTO_MAX_BYTES,
        prazoMs: PRAZO_DA_FOTO_MS,
      });
      if (!tipoAceitoPeloGraph(mimeType))
        throw new BadRequestException(
          `Não deu para usar ${nome}: o DMS Graph aceita só JPG, PNG ou WEBP.`,
        );
      return { mimeType, arquivoBase64: bytes.toString('base64') };
    } catch (e) {
      if (e instanceof ErroAoBaixar) {
        this.logger.warn(`foto para o DMS Graph não baixou (${e.motivo})`);
        throw new BadRequestException(
          e.motivo === 'grande'
            ? `Não deu para usar ${nome}: passa de 5 MB.`
            : `Não deu para baixar ${nome}. Confira a foto e tente de novo.`,
        );
      }
      throw e;
    }
  }

  /**
   * A linha da tentativa pela chave. Nova = `criando`. Já existe com o MESMO pedido: pronta (devolve
   * sem chamar o Graph), criando agora (409), ou caída/falhou (retoma com a mesma chave). Com OUTRO
   * pedido: recusa.
   */
  private async reservar(
    quem: QuemCria,
    chave: string,
    o: {
      tipo: 'imagem' | 'gif';
      ferramenta: string;
      pedido: string | null;
      pedidoHash: string;
      formato: string | null;
    },
  ): Promise<{ linha: GraphCriacao; pronta: boolean }> {
    try {
      const usuario = await this.prisma.usuario.findFirst({
        where: { id: quem.userId, tenantId: quem.tenantId },
        select: { nome: true },
      });
      const linha = await this.prisma.graphCriacao.create({
        data: {
          tenantId: quem.tenantId,
          chave,
          tipo: o.tipo,
          ferramenta: o.ferramenta,
          situacao: 'criando',
          pedido: o.pedido,
          pedidoHash: o.pedidoHash,
          formato: o.formato,
          criadaPorId: quem.userId,
          criadaPorNome: usuario?.nome?.slice(0, 120) || null,
        },
      });
      return { linha, pronta: false };
    } catch (e) {
      if (!(
        e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002'
      ))
        throw e;
    }
    const antes = await this.prisma.graphCriacao.findFirst({
      where: { tenantId: quem.tenantId, chave },
    });
    if (!antes)
      throw new ConflictException('Tente de novo em alguns segundos.');
    if (antes.pedidoHash !== o.pedidoHash)
      throw new ConflictException(
        'Esta tentativa já foi usada com outro pedido. Clique em criar de novo.',
      );
    if (antes.descartadaEm)
      throw new ConflictException(
        'Esta criação foi descartada. Clique em criar de novo.',
      );
    if (antes.situacao === 'feita') return { linha: antes, pronta: true };
    const caiu =
      antes.situacao === 'falhou' ||
      Date.now() - antes.atualizadaEm.getTime() >= CRIANDO_VENCE_MS;
    if (caiu) {
      const agora = new Date();
      const retomou = await this.prisma.graphCriacao.updateMany({
        where: {
          id: antes.id,
          tenantId: quem.tenantId,
          situacao: antes.situacao,
          atualizadaEm: antes.atualizadaEm,
        },
        data: { situacao: 'criando', erro: null, atualizadaEm: agora },
      });
      if (retomou.count === 1)
        return {
          linha: {
            ...antes,
            situacao: 'criando',
            erro: null,
            atualizadaEm: agora,
          },
          pronta: false,
        };
    }
    throw new ConflictException(
      'Esta mídia ainda está sendo criada. Espere alguns segundos: ela aparece em "Criadas com IA".',
    );
  }

  /** Copia o resultado para o armazenamento do GoGeM e fecha a linha `feita`. */
  private async guardar(
    tenantId: string,
    linha: GraphCriacao,
    lida: { bytes: Buffer; mimeType: string },
  ): Promise<GraphCriacao> {
    const chave = `${tenantId}/carrossel-ia/${linha.id}${EXTENSAO[lida.mimeType] ?? ''}`;
    const url = await this.midia.uploadBinario(
      chave,
      lida.bytes,
      lida.mimeType,
    );
    const agora = new Date();
    const feito = await this.prisma.graphCriacao.updateMany({
      where: { id: linha.id, tenantId, situacao: 'criando' },
      data: {
        situacao: 'feita',
        url,
        chaveArmazenamento: chave,
        mimeType: lida.mimeType,
        bytes: lida.bytes.length,
        erro: null,
        atualizadaEm: agora,
      },
    });
    if (feito.count !== 1)
      this.logger.warn(`a criação ${linha.id} mudou enquanto era guardada`);
    return {
      ...linha,
      situacao: 'feita',
      url,
      chaveArmazenamento: chave,
      mimeType: lida.mimeType,
      bytes: lida.bytes.length,
      erro: null,
      atualizadaEm: agora,
    };
  }

  private async marcarUso(tenantId: string, ligacaoId: string): Promise<void> {
    await this.prisma.graphLigacao
      .updateMany({
        where: { id: ligacaoId, tenantId, revogadaEm: null },
        data: { ultimoUsoEm: new Date() },
      })
      .catch((e: unknown) =>
        this.logger.warn(`último uso do DMS Graph: ${texto(e)}`),
      );
  }

  private async apagarArquivo(
    tenantId: string,
    id: string,
    chaveArmazenamento: string,
  ): Promise<void> {
    try {
      await this.midia.apagar(chaveArmazenamento);
      await this.prisma.graphCriacao.updateMany({
        where: { id, tenantId },
        data: { url: null, chaveArmazenamento: null, conferidaEm: new Date() },
      });
    } catch (e) {
      // fica para a próxima limpeza (a linha segue com a chave do arquivo)
      this.logger.warn(`não apaguei o arquivo de uma criação: ${texto(e)}`);
      await this.prisma.graphCriacao
        .updateMany({
          where: { id, tenantId },
          data: { conferidaEm: new Date() },
        })
        .catch(() => undefined);
    }
  }

  /** Fecha a linha `falhou` (a mesma chave pode tentar de novo) e traduz o motivo para a tela. */
  private async falhou(
    tenantId: string,
    linha: GraphCriacao,
    ligacaoId: string,
    e: unknown,
    tipo: 'imagem' | 'gif',
  ): Promise<HttpException> {
    const erro =
      e instanceof ErroMcp
        ? `${e.tipo}:${String(dadosDoErro(e).codigo ?? e.problema ?? '').slice(0, 40)}`
        : e instanceof HttpException
          ? `http:${e.getStatus()}`
          : 'erro';
    await this.prisma.graphCriacao
      .updateMany({
        where: { id: linha.id, tenantId, situacao: 'criando' },
        data: {
          situacao: 'falhou',
          erro: erro.slice(0, 80),
          atualizadaEm: new Date(),
        },
      })
      .catch((f: unknown) =>
        this.logger.warn(`não fechei a criação que falhou: ${texto(f)}`),
      );

    if (e instanceof HttpException) return e;
    if (e instanceof ErroMcp) {
      if (e.tipo === 'ligacao') {
        await this.porta
          .marcarDesligadaPeloGraph(tenantId, ligacaoId)
          .catch(() => undefined);
        return new ConflictException({
          message:
            'A ligação com o DMS Graph foi desfeita do lado de lá. O presidente liga de novo em Integrações › DMS Graph.',
          motivo: 'ligacao',
        });
      }
      if (e.tipo === 'permissao') {
        const nomes = RECURSOS_DO_GRAPH.filter((r) => e.faltando.includes(r.id))
          .map((r) => r.nome.toLowerCase())
          .join(' e ');
        return new ConflictException({
          message: `Falta a permissão de ${nomes || (tipo === 'gif' ? 'editar fotos' : 'criar imagens')} no DMS Graph. O presidente pede em Integrações › DMS Graph.`,
          motivo: 'permissao',
        });
      }
      if (e.tipo === 'ferramenta') {
        const d = dadosDoErro(e);
        if (d.codigo === 'regra-invalida')
          return new UnprocessableEntityException({
            message:
              e.frase ||
              'O criador recusou este pedido. Nada foi descontado da franquia. Mude o pedido e tente de novo.',
            motivo: 'recusa',
          });
        if (d.codigo === 'limite-de-chamadas')
          return new HttpException(
            {
              message:
                e.frase ||
                'O DMS Graph está ocupado agora. Tente de novo em alguns segundos.',
              motivo: String(d.limite ?? '').startsWith('franquia')
                ? 'franquia'
                : 'ocupado',
            },
            429,
          );
        if (d.codigo === 'chave-em-uso')
          return new ConflictException({
            message:
              'Esta mídia ainda está sendo criada. Espere alguns segundos.',
            motivo: 'criando',
          });
      }
      if (e.tipo === 'limite')
        return new HttpException(
          {
            message:
              'O DMS Graph está ocupado agora. Tente de novo em alguns segundos.',
            motivo: 'ocupado',
          },
          429,
        );
      this.logger.warn(
        `${tipo} no DMS Graph falhou: ${e.tipo} ${e.status || ''} ${e.problema}`.trim(),
      );
      return new ServiceUnavailableException({
        message: SEM_GRAPH,
        motivo: 'graph',
      });
    }
    if (e instanceof ErroDaResposta) {
      this.logger.warn(`${tipo} do DMS Graph voltou fora do formato`);
      return new ServiceUnavailableException({
        message: SEM_GRAPH,
        motivo: 'graph',
      });
    }
    this.logger.error(`${tipo} do DMS Graph: ${texto(e)}`);
    return new ServiceUnavailableException({
      message: SEM_GRAPH,
      motivo: 'graph',
    });
  }
}

const EDITAR_IMAGEM_F = 'editar_imagem';
const CRIAR_IMAGEM_F = 'criar_imagem';
const ANIMAR_IMAGEM_F = 'animar_imagem';

class ErroDaResposta extends Error {}

/** A chave que vai ao Graph: a da linha (uuid), nunca um texto do painel. */
const chaveDoGraph = (id: string): string => `gogem-${id}`;

function dadosDoErro(e: ErroMcp): { codigo?: unknown; limite?: unknown } {
  return e.dados && typeof e.dados === 'object'
    ? (e.dados as { codigo?: unknown; limite?: unknown })
    : {};
}

/** O arquivo da resposta do Graph (`imagemBase64`), conferido pelos bytes e pelo teto. */
function lerArquivoDoGraph(
  dados: unknown,
  maxBytes: number,
): { bytes: Buffer; mimeType: string } | null {
  if (!dados || typeof dados !== 'object') return null;
  const b64 = (dados as { imagemBase64?: unknown }).imagemBase64;
  if (typeof b64 !== 'string' || !b64 || (b64.length * 3) / 4 > maxBytes + 4)
    return null;
  const bytes = Buffer.from(b64, 'base64');
  const mimeType = tipoPelosBytes(bytes);
  if (!mimeType || bytes.length > maxBytes) return null;
  return { bytes, mimeType };
}

function paraTela(l: GraphCriacao): CriacaoNaTela {
  return {
    id: l.id,
    tipo: l.tipo,
    situacao: l.situacao === 'feita' ? 'feita' : 'criando',
    url: l.url,
    formato: l.formato as Formato | null,
    pedido: l.pedido,
    criadaEm: l.criadaEm.toISOString(),
    criadaPor: l.criadaPorNome,
  };
}

function texto(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 160) : String(e).slice(0, 160);
}
