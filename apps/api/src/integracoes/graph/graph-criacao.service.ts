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
  baixarArquivoPublico,
  baixarImagemPublica,
  ErroAoBaixar,
  tipoPelosBytes,
  type Baixador,
  type BaixadorDeArquivo,
} from './baixar-imagem';
import {
  CRIANDO_VENCE_MS,
  DIAS_NA_LISTA,
  FOTO_MAX_BYTES,
  FOTOS_SOMA_MAX_BYTES,
  lerPedidoDeGif,
  lerPedidoDeImagem,
  lerPedidoDeVideo,
  lerPedidoDeVideoDaLoja,
  resumoDoPedido,
  resumoDosBytes,
  resumoDoVideoDaLoja,
  tipoAceitoPeloGraph,
  tipoDeVideoPelosBytes,
  urlsDoCarrossel,
  VIDEO_DA_LOJA_MAX_BYTES,
  type ArquivoEnviado,
  type BaseDoGif,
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

/** Uma criação como o painel mostra. Nunca o segredo, a tarefa nem a chave do armazenamento. */
export interface CriacaoNaTela {
  id: string;
  tipo: string;
  /** `falhou`: só o vídeo que o Graph aceitou e depois não terminou (com o `motivo`). */
  situacao: 'criando' | 'feita' | 'falhou';
  /** A mídia: a imagem, o GIF ou o MP4 do vídeo. */
  url: string | null;
  /** O vídeo: a capa (V6), que vai na `url` da mídia do carrossel; o MP4 vai no `video`. */
  capaUrl: string | null;
  duracaoSegundos: number | null;
  formato: string | null;
  pedido: string | null;
  motivo: string | null;
  /** Feita pela IA (conta na franquia da empresa): a imagem e o vídeo pela IA; o GIF e o vídeo da loja, não. */
  contaNaFranquia: boolean;
  criadaEm: string;
  criadaPor: string | null;
}

export interface ResultadoDaCriacao {
  criacao: CriacaoNaTela;
  /**
   * A franquia do mês depois desta (o Graph diz): imagens na imagem, segundos no vídeo pela IA;
   * null no GIF, no vídeo da loja ou se não veio.
   */
  franquia: Franquia | null;
}

const PRAZO_DA_IMAGEM_MS = 90_000;
const PRAZO_DO_GIF_MS = 30_000;
const PRAZO_DA_FOTO_MS = 15_000;
/** O `criar_video` devolve o número da tarefa na hora; o trabalho segue por fora. */
const PRAZO_DO_PEDIDO_DE_VIDEO_MS = 30_000;
/** O `ajustar_video` leva o arquivo junto (até 12 MB, 16 MB em base64). */
const PRAZO_DO_ENVIO_DO_VIDEO_MS = 90_000;
const PRAZO_DA_CONSULTA_MS = 15_000;
const PRAZO_DO_DOWNLOAD_DO_VIDEO_MS = 90_000;
const GIF_MAX_BYTES = 2 * 1024 * 1024;
const RESULTADO_MAX_BYTES = 25 * 1024 * 1024;
/** O teto do resultado de vídeo do Graph (`LIMITES_VIDEO.saidaBytes`). */
const VIDEO_PRONTO_MAX_BYTES = 16 * 1024 * 1024;
const CAPA_MAX_BYTES = 5 * 1024 * 1024;
/** O Graph pede para olhar o vídeo pela IA a cada 15 s. */
const CONSULTAR_A_CADA_MS = 15_000;
/** O link do Graph vence em 24 h: depois disso a tarefa não volta mais. */
const VIDEO_VENCE_MS = 25 * 3_600_000;
const VIDEOS_POR_VEZ = 3;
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
  'video/mp4': '.mp4',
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
  /** O download do resultado do vídeo (o MP4 e a capa, pelo link do Graph). O teste troca. */
  baixarArquivo: BaixadorDeArquivo = baixarArquivoPublico;
  /** As empresas com a consulta dos vídeos rodando agora (uma por vez em cada empresa). */
  private readonly atualizando = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly porta: GraphPortaService,
    private readonly midia: MidiaService,
  ) {}

  // ───────────────────────────── a lista ─────────────────────────────

  /**
   * As criações da empresa nos últimos 7 dias (as não descartadas), da mais nova para a mais velha.
   * O vídeo em andamento no Graph aparece "criando" até terminar; o que o Graph aceitou e depois não
   * terminou aparece com o motivo. A leitura dispara a consulta dos vídeos (sem esperar por ela): o
   * painel lê de novo a cada 15 s enquanto houver um criando.
   */
  async listar(quem: QuemCria): Promise<{ criacoes: CriacaoNaTela[] }> {
    await this.limpar(quem.tenantId).catch((e: unknown) =>
      this.logger.warn(`limpeza das criações: ${texto(e)}`),
    );
    this.atualizarSemEsperar(quem.tenantId);
    const desde = new Date(Date.now() - DIAS_NA_LISTA * 24 * 3_600_000);
    const linhas = await this.prisma.graphCriacao.findMany({
      where: {
        tenantId: quem.tenantId,
        descartadaEm: null,
        criadaEm: { gte: desde },
        situacao: { in: ['criando', 'feita', 'falhou'] },
      },
      orderBy: { criadaEm: 'desc' },
      take: 60,
    });
    const agora = Date.now();
    return {
      criacoes: linhas
        .filter((l) => {
          if (l.situacao === 'feita') return true;
          if (l.situacao === 'falhou') return falhouDepois(l.erro);
          // o vídeo no Graph segue criando; o pedido que caiu no meio some depois de 3 min
          return (
            !!l.etapa || agora - l.atualizadaEm.getTime() < CRIANDO_VENCE_MS
          );
        })
        .map(paraTela),
    };
  }

  /** A consulta dos vídeos em andamento, por fora da resposta (nunca rejeita). */
  private atualizarSemEsperar(tenantId: string): void {
    if (this.atualizando.has(tenantId)) return;
    this.atualizando.add(tenantId);
    void this.atualizarEmAndamento(tenantId)
      .catch((e: unknown) =>
        this.logger.warn(`consulta dos vídeos no DMS Graph: ${texto(e)}`),
      )
      .finally(() => this.atualizando.delete(tenantId));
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
    const { url, nome, formato } = await this.fonteDaBase(
      quem.tenantId,
      p.base,
    );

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

  // ───────────────────────────── o vídeo (G3) ─────────────────────────────

  /**
   * O vídeo pela IA (V2–V4): UMA imagem de partida e o texto do movimento viram um vídeo de 4, 6 ou
   * 8 s, 9:16 (o Gemini Omni não faz 1:1 — V8: o tema recorta o meio), sem som. O Graph devolve o
   * número da tarefa na hora; a consulta (`atualizarEmAndamento`) busca o MP4 quando fica pronto. A
   * capa (V6) é a imagem de partida: o vídeo começa nela. Conta os segundos na franquia de vídeo.
   */
  async criarVideo(
    quem: QuemCria,
    corpo: unknown,
  ): Promise<ResultadoDaCriacao> {
    const p = lerPedidoDeVideo(corpo);
    const { cfg, ligacao, segredo } = await this.ligacao(quem.tenantId);
    const fonte = await this.fonteDaBase(quem.tenantId, p.base);

    const reserva = await this.reservar(quem, p.chave, {
      tipo: 'video',
      ferramenta: CRIAR_VIDEO_F,
      pedido: p.pedido,
      pedidoHash: resumoDoPedido({
        ferramenta: CRIAR_VIDEO_F,
        base: p.base,
        pedido: p.pedido,
        duracao: p.duracao,
      }),
      formato: '9:16',
    });
    if (reserva.pronta)
      return { criacao: paraTela(reserva.linha), franquia: null };
    const linha = reserva.linha;

    try {
      const foto = await this.fotoDoEndereco(fonte.url, fonte.nome);
      const dados = await this.porta
        .cliente(cfg, segredo, PRAZO_DO_PEDIDO_DE_VIDEO_MS)
        .chamar(CRIAR_VIDEO_F, {
          descricao: p.pedido,
          imagem: foto,
          duracaoSegundos: p.duracao,
          proporcao: '9:16',
          chaveIdempotencia: chaveDoGraph(linha.id),
        });
      const tarefa = tarefaDe(dados);
      if (!tarefa) throw new ErroDaResposta();
      // a tarefa (já paga) se grava antes de tudo; a capa que não subir sai do 1º quadro no fim
      let emCurso = await this.comecouNoGraph(quem.tenantId, linha, tarefa, {});
      try {
        const capa = await this.guardarArquivo(
          quem.tenantId,
          `${linha.id}-capa`,
          Buffer.from(foto.arquivoBase64, 'base64'),
          foto.mimeType,
        );
        await this.prisma.graphCriacao.updateMany({
          where: { id: linha.id, tenantId: quem.tenantId },
          data: { capaUrl: capa.url, capaChave: capa.chave },
        });
        emCurso = { ...emCurso, capaUrl: capa.url, capaChave: capa.chave };
      } catch (e) {
        this.logger.warn(`a capa do vídeo ${linha.id} não subiu: ${texto(e)}`);
      }
      await this.marcarUso(quem.tenantId, ligacao.id);
      return {
        criacao: paraTela(emCurso),
        franquia: franquiaDe(
          (dados as { franquia?: unknown } | null)?.franquia,
        ),
      };
    } catch (e) {
      throw await this.falhou(quem.tenantId, linha, ligacao.id, e, 'video');
    }
  }

  /**
   * O vídeo da loja (V7): o arquivo do celular vai ao `ajustar_video` do Graph (o trecho de até
   * 15 s, 9:16 ou 1:1 pelo tema, comprimido em 720p, sem os dados do celular), sem IA e sem
   * franquia. Quando o MP4 fica pronto, a consulta o copia e pede ao Graph o 1º quadro (a capa).
   */
  async ajustarVideoDaLoja(
    quem: QuemCria,
    dados: unknown,
    arquivo: ArquivoEnviado | undefined,
  ): Promise<ResultadoDaCriacao> {
    const p = lerPedidoDeVideoDaLoja(dados, arquivo);
    const { cfg, ligacao, segredo } = await this.ligacao(quem.tenantId);

    const reserva = await this.reservar(quem, p.chave, {
      tipo: 'video',
      ferramenta: AJUSTAR_VIDEO_F,
      pedido: resumoDoVideoDaLoja(p),
      pedidoHash: resumoDoPedido({
        ferramenta: AJUSTAR_VIDEO_F,
        video: resumoDosBytes(p.bytes),
        inicio: p.inicio,
        fim: p.fim,
        encaixe: p.encaixe,
        formato: p.formato,
      }),
      formato: p.formato,
    });
    if (reserva.pronta)
      return { criacao: paraTela(reserva.linha), franquia: null };
    const linha = reserva.linha;

    try {
      const r = await this.porta
        .cliente(cfg, segredo, PRAZO_DO_ENVIO_DO_VIDEO_MS)
        .chamar(AJUSTAR_VIDEO_F, {
          video: {
            mimeType: p.mimeType,
            arquivoBase64: p.bytes.toString('base64'),
          },
          cortar: { inicioSegundos: p.inicio, fimSegundos: p.fim },
          proporcao: { alvo: p.formato, modo: p.encaixe },
          comprimir: { ladoMenor: 720, qualidade: 'media' },
          chaveIdempotencia: chaveDoGraph(linha.id),
        });
      const tarefa = tarefaDe(r);
      if (!tarefa) throw new ErroDaResposta();
      const emCurso = await this.comecouNoGraph(
        quem.tenantId,
        linha,
        tarefa,
        {},
      );
      await this.marcarUso(quem.tenantId, ligacao.id);
      return { criacao: paraTela(emCurso), franquia: null };
    } catch (e) {
      throw await this.falhou(
        quem.tenantId,
        linha,
        ligacao.id,
        e,
        'video-da-loja',
      );
    }
  }

  /**
   * A consulta dos vídeos em andamento no Graph desta empresa: cada um no máximo a cada 15 s (a vez
   * se pega numa gravação condicional, então a lista e a rotina nunca consultam o mesmo juntas).
   * Pronto: o MP4 vem para o armazenamento do GoGeM (o totem nunca lê do Graph) e, no vídeo da loja,
   * o Graph tira a capa. Erro: a linha fecha `falhou` com o motivo. Falha de rede: fica para a próxima.
   */
  async atualizarEmAndamento(tenantId: string): Promise<void> {
    const cfg = this.porta.config();
    if (!cfg.ligado) return;
    const agora = Date.now();
    const linhas = await this.prisma.graphCriacao.findMany({
      where: {
        tenantId,
        situacao: 'criando',
        tipo: 'video',
        etapa: { not: null },
        descartadaEm: null,
        OR: [
          { consultadaEm: null },
          { consultadaEm: { lt: new Date(agora - CONSULTAR_A_CADA_MS) } },
        ],
      },
      orderBy: { criadaEm: 'asc' },
      take: VIDEOS_POR_VEZ,
    });
    if (!linhas.length) return;

    const vivas: GraphCriacao[] = [];
    for (const l of linhas) {
      if (agora - l.criadaEm.getTime() > VIDEO_VENCE_MS)
        await this.fechouNoGraph(tenantId, l, 'vencida');
      else vivas.push(l);
    }
    if (!vivas.length) return;
    // sem a ligação, a tarefa não se lê: espera (o presidente pode ligar de novo; vence em 25 h)
    const viva = await this.porta.ligacaoViva(tenantId);
    if (!viva) return;
    const segredo = this.porta.abrirSegredo(tenantId, viva.segredoCifrado);
    if (!segredo) return;
    const cliente = (prazoMs: number) =>
      this.porta.cliente(cfg, segredo, prazoMs);

    for (const l of vivas) {
      const vez = new Date();
      const pegou = await this.prisma.graphCriacao.updateMany({
        where: {
          id: l.id,
          tenantId,
          situacao: 'criando',
          consultadaEm: l.consultadaEm,
        },
        data: { consultadaEm: vez },
      });
      if (pegou.count !== 1) continue;
      try {
        await this.avancar(tenantId, cfg, cliente, viva.id, {
          ...l,
          consultadaEm: vez,
        });
      } catch (e) {
        this.logger.warn(`vídeo ${l.id} no DMS Graph: ${texto(e)}`);
      }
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
    if (emUsoNo(await this.urlsEmUso(quem.tenantId), c))
      throw new ConflictException(
        'Esta mídia está no carrossel salvo. Tire do carrossel e salve a aparência antes de descartar.',
      );
    const feito = await this.prisma.graphCriacao.updateMany({
      where: { id: c.id, tenantId: quem.tenantId, descartadaEm: null },
      data: { descartadaEm: new Date() },
    });
    if (feito.count === 1 && (c.chaveArmazenamento || c.capaChave)) {
      await this.apagarArquivo(quem.tenantId, c.id, [
        c.chaveArmazenamento,
        c.capaChave,
      ]);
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
        AND: [
          {
            OR: [
              { chaveArmazenamento: { not: null } },
              { capaChave: { not: null } },
            ],
          },
          {
            OR: [{ descartadaEm: { not: null } }, { criadaEm: { lt: vence } }],
          },
        ],
      },
      orderBy: [
        { conferidaEm: { sort: 'asc', nulls: 'first' } },
        { id: 'asc' },
      ],
      take: LIMPEZA_POR_VEZ,
      select: {
        id: true,
        url: true,
        chaveArmazenamento: true,
        capaUrl: true,
        capaChave: true,
      },
    });
    if (!candidatas.length) return;
    const emUso = await this.urlsEmUso(tenantId);
    for (const c of candidatas) {
      if (emUsoNo(emUso, c)) {
        await this.prisma.graphCriacao.updateMany({
          where: { id: c.id, tenantId },
          data: { conferidaEm: new Date() },
        });
      } else {
        await this.apagarArquivo(tenantId, c.id, [
          c.chaveArmazenamento,
          c.capaChave,
        ]);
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
   * sem chamar o Graph — a feita, e o vídeo que o Graph já aceitou e segue criando), criando agora
   * (409), ou caída/falhou (retoma com a mesma chave). Com OUTRO pedido: recusa.
   */
  private async reservar(
    quem: QuemCria,
    chave: string,
    o: {
      tipo: 'imagem' | 'gif' | 'video';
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
    if (antes.situacao === 'criando' && antes.etapa)
      return { linha: antes, pronta: true };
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

  /** A imagem de partida (do GIF e do vídeo pela IA): o endereço dela, só pelo banco (sem rede). */
  private async fonteDaBase(
    tenantId: string,
    base: BaseDoGif,
  ): Promise<{ url: string; nome: string; formato: string | null }> {
    if (base.tipo === 'produto') {
      const [x] = await this.produtosComFoto([base.id]);
      return { url: x.imagemUrl, nome: `a foto de ${x.nome}`, formato: null };
    }
    if (base.tipo === 'criacao') {
      const c = await this.prisma.graphCriacao.findFirst({
        where: {
          id: base.id,
          tenantId,
          tipo: 'imagem',
          situacao: 'feita',
          descartadaEm: null,
        },
      });
      if (!c?.url)
        throw new BadRequestException(
          'Esta imagem criada não está mais disponível. Escolha outra.',
        );
      return { url: c.url, nome: 'a imagem criada', formato: c.formato };
    }
    await this.conferirReferencia(tenantId, base.url);
    return { url: base.url, nome: 'a mídia do carrossel', formato: null };
  }

  /** O Graph aceitou o vídeo: a linha guarda a tarefa e segue `criando` até a consulta terminar. */
  private async comecouNoGraph(
    tenantId: string,
    linha: GraphCriacao,
    tarefa: string,
    extra: Partial<GraphCriacao>,
  ): Promise<GraphCriacao> {
    const agora = new Date();
    const data = {
      tarefa,
      etapa: 'video',
      consultadaEm: agora,
      atualizadaEm: agora,
      ...extra,
    };
    await this.prisma.graphCriacao.updateMany({
      where: { id: linha.id, tenantId, situacao: 'criando' },
      data,
    });
    return { ...linha, ...data };
  }

  /** Um passo do vídeo: lê a tarefa da etapa e, pronta, copia o resultado e segue. */
  private async avancar(
    tenantId: string,
    cfg: Ligado,
    cliente: (prazoMs: number) => ReturnType<GraphPortaService['cliente']>,
    ligacaoId: string,
    l: GraphCriacao,
  ): Promise<void> {
    if (l.etapa === 'capa' && !l.tarefa)
      return this.pedirCapa(tenantId, cliente, ligacaoId, l, null);
    if (!l.tarefa) return this.fechouNoGraph(tenantId, l, 'sem-tarefa');

    let lida: TarefaDoGraph | null;
    try {
      lida = lerTarefaDoGraph(
        await cliente(PRAZO_DA_CONSULTA_MS).chamar(
          CONSULTAR_F,
          { tarefa: l.tarefa },
          { leitura: true },
        ),
      );
    } catch (e) {
      if (e instanceof ErroMcp && e.tipo === 'ligacao') {
        await this.porta
          .marcarDesligadaPeloGraph(tenantId, ligacaoId)
          .catch(() => undefined);
        return;
      }
      if (
        e instanceof ErroMcp &&
        e.tipo === 'ferramenta' &&
        dadosDoErro(e).codigo === 'nao-encontrado'
      )
        return this.fechouNoGraph(tenantId, l, 'vencida');
      throw e; // passageiro: a próxima consulta tenta de novo
    }
    if (!lida) throw new ErroDaResposta();
    if (lida.situacao === 'processando') return;
    if (lida.situacao === 'erro')
      return this.fechouNoGraph(tenantId, l, `${l.etapa}:${lida.codigo}`);

    if (l.etapa === 'video') {
      const mp4 = await this.baixarDoGraph(
        cfg,
        lida.link,
        VIDEO_PRONTO_MAX_BYTES,
        (b) => (tipoDeVideoPelosBytes(b) === 'video/mp4' ? 'video/mp4' : null),
      );
      if (!mp4) return this.fechouNoGraph(tenantId, l, 'video:arquivo');
      const guardado = await this.guardarArquivo(
        tenantId,
        l.id,
        mp4,
        'video/mp4',
      );
      const doVideo = {
        url: guardado.url,
        chaveArmazenamento: guardado.chave,
        mimeType: 'video/mp4',
        bytes: mp4.length,
        duracaoMs:
          lida.duracaoSegundos === null
            ? null
            : Math.round(lida.duracaoSegundos * 1000),
      };
      // o vídeo pela IA já tem a capa (a imagem de partida); o da loja, e o que ficou sem, pedem o 1º quadro
      if (l.capaUrl) return this.terminar(tenantId, l, doVideo);
      const naCapa = { ...doVideo, etapa: 'capa', tarefa: null };
      const passou = await this.prisma.graphCriacao.updateMany({
        where: { id: l.id, tenantId, situacao: 'criando', etapa: 'video' },
        data: naCapa,
      });
      if (passou.count !== 1) return;
      return this.pedirCapa(
        tenantId,
        cliente,
        ligacaoId,
        { ...l, ...naCapa },
        mp4,
      );
    }

    const jpg = await this.baixarDoGraph(cfg, lida.link, CAPA_MAX_BYTES, (b) =>
      tipoPelosBytes(b) === 'image/jpeg' ? 'image/jpeg' : null,
    );
    if (!jpg) return this.fechouNoGraph(tenantId, l, 'capa:arquivo');
    const capa = await this.guardarArquivo(
      tenantId,
      `${l.id}-capa`,
      jpg,
      'image/jpeg',
    );
    return this.terminar(tenantId, l, {
      capaUrl: capa.url,
      capaChave: capa.chave,
    });
  }

  /**
   * A capa do vídeo (V6): o Graph tira o 1º quadro do MP4 pronto (`tirarQuadro`, sem IA). O Graph
   * ocupado com outro vídeo desta empresa: fica para a próxima consulta.
   */
  private async pedirCapa(
    tenantId: string,
    cliente: (prazoMs: number) => ReturnType<GraphPortaService['cliente']>,
    ligacaoId: string,
    l: GraphCriacao,
    mp4: Buffer | null,
  ): Promise<void> {
    const bytes =
      mp4 ??
      (l.chaveArmazenamento
        ? await this.midia.ler(l.chaveArmazenamento, VIDEO_DA_LOJA_MAX_BYTES)
        : null);
    if (!bytes || bytes.length > VIDEO_DA_LOJA_MAX_BYTES)
      return this.fechouNoGraph(tenantId, l, 'capa:grande');
    let tarefa: string | null;
    try {
      tarefa = tarefaDe(
        await cliente(PRAZO_DO_ENVIO_DO_VIDEO_MS).chamar(AJUSTAR_VIDEO_F, {
          video: {
            mimeType: 'video/mp4',
            arquivoBase64: bytes.toString('base64'),
          },
          tirarQuadro: { segundo: 0 },
          chaveIdempotencia: `${chaveDoGraph(l.id)}-capa`,
        }),
      );
    } catch (e) {
      if (e instanceof ErroMcp) {
        if (e.tipo === 'ligacao') {
          await this.porta
            .marcarDesligadaPeloGraph(tenantId, ligacaoId)
            .catch(() => undefined);
          return;
        }
        const codigo = dadosDoErro(e).codigo;
        if (e.tipo === 'limite' || codigo === 'limite-de-chamadas') return;
        if (e.tipo === 'ferramenta' || e.tipo === 'permissao')
          return this.fechouNoGraph(
            tenantId,
            l,
            `capa:${String(codigo ?? e.tipo)}`,
          );
      }
      throw e;
    }
    if (!tarefa) throw new ErroDaResposta();
    await this.prisma.graphCriacao.updateMany({
      where: { id: l.id, tenantId, situacao: 'criando', etapa: 'capa' },
      data: { tarefa, consultadaEm: new Date() },
    });
  }

  /**
   * O resultado pelo link do Graph: só da origem do próprio Graph (o link veio na resposta dele; o
   * download segue a proteção de sempre — https público, teto de bytes, tipo pelos bytes). O que não
   * é do tipo nem cabe: null (definitivo). Rede e prazo: lança (a próxima consulta tenta de novo).
   */
  private async baixarDoGraph(
    cfg: Ligado,
    link: string,
    maxBytes: number,
    conferir: (b: Buffer) => string | null,
  ): Promise<Buffer | null> {
    let origem: string | null = null;
    try {
      origem = new URL(link).origin;
    } catch {
      origem = null;
    }
    if (origem !== cfg.origem) {
      this.logger.warn('o link do resultado não é do DMS Graph');
      return null;
    }
    try {
      const { bytes } = await this.baixarArquivo(link, {
        maxBytes,
        prazoMs: PRAZO_DO_DOWNLOAD_DO_VIDEO_MS,
        conferir,
      });
      return bytes;
    } catch (e) {
      if (
        e instanceof ErroAoBaixar &&
        ['grande', 'tipo', 'endereco', 'interno', 'redirecionou'].includes(
          e.motivo,
        )
      ) {
        this.logger.warn(`o resultado do DMS Graph não serve (${e.motivo})`);
        return null;
      }
      throw e;
    }
  }

  /** Guarda um arquivo no armazenamento do GoGeM, na pasta das criações da empresa. */
  private async guardarArquivo(
    tenantId: string,
    nome: string,
    bytes: Buffer,
    mimeType: string,
  ): Promise<{ url: string; chave: string }> {
    const chave = `${tenantId}/carrossel-ia/${nome}${EXTENSAO[mimeType] ?? ''}`;
    const url = await this.midia.uploadBinario(chave, bytes, mimeType);
    return { url, chave };
  }

  /** O vídeo ficou pronto: a linha fecha `feita` (só se ainda está na etapa que se leu). */
  private async terminar(
    tenantId: string,
    l: GraphCriacao,
    data: Partial<GraphCriacao>,
  ): Promise<void> {
    await this.prisma.graphCriacao.updateMany({
      where: { id: l.id, tenantId, situacao: 'criando', etapa: l.etapa },
      data: {
        ...data,
        situacao: 'feita',
        etapa: null,
        tarefa: null,
        erro: null,
        atualizadaEm: new Date(),
      },
    });
  }

  /** O vídeo não terminou no Graph: a linha fecha `falhou` com o motivo, que a lista mostra. */
  private async fechouNoGraph(
    tenantId: string,
    l: GraphCriacao,
    codigo: string,
  ): Promise<void> {
    this.logger.warn(`vídeo ${l.id} no DMS Graph não terminou: ${codigo}`);
    await this.prisma.graphCriacao.updateMany({
      where: { id: l.id, tenantId, situacao: 'criando' },
      data: {
        situacao: 'falhou',
        erro: `${DEPOIS}${codigo}`.slice(0, 80),
        etapa: null,
        tarefa: null,
        atualizadaEm: new Date(),
      },
    });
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

  /** Apaga os arquivos da criação (a mídia e a capa do vídeo) e limpa os endereços da linha. */
  private async apagarArquivo(
    tenantId: string,
    id: string,
    chaves: (string | null)[],
  ): Promise<void> {
    try {
      for (const chave of chaves) if (chave) await this.midia.apagar(chave);
      await this.prisma.graphCriacao.updateMany({
        where: { id, tenantId },
        data: {
          url: null,
          chaveArmazenamento: null,
          capaUrl: null,
          capaChave: null,
          conferidaEm: new Date(),
        },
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
    tipo: 'imagem' | 'gif' | 'video' | 'video-da-loja',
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
        const padrao = {
          imagem: 'criar imagens',
          gif: 'editar fotos',
          video: 'criar vídeos',
          'video-da-loja': 'ajustar vídeos',
        }[tipo];
        return new ConflictException({
          message: `Falta a permissão de ${nomes || padrao} no DMS Graph. O presidente pede em Integrações › DMS Graph.`,
          motivo: 'permissao',
        });
      }
      if (e.tipo === 'ferramenta') {
        const d = dadosDoErro(e);
        if (d.codigo === 'regra-invalida' || d.codigo === 'parametro-invalido')
          return new UnprocessableEntityException({
            message:
              e.frase ||
              'O criador recusou este pedido. Nada foi descontado da franquia. Mude o pedido e tente de novo.',
            motivo: 'recusa',
          });
        if (d.codigo === 'chave-reutilizada')
          return new ConflictException({
            message:
              'Esta tentativa já foi usada com outro pedido. Clique em criar de novo.',
            motivo: 'chave',
          });
        if (d.codigo === 'integracao-parada')
          return new ServiceUnavailableException({
            message: e.frase || SEM_GRAPH,
            motivo: 'graph',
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
const CRIAR_VIDEO_F = 'criar_video';
const AJUSTAR_VIDEO_F = 'ajustar_video';
const CONSULTAR_F = 'consultar_criacao';

/** O prefixo do erro do vídeo que o Graph aceitou e depois não terminou (a lista mostra o motivo). */
const DEPOIS = 'depois:';

class ErroDaResposta extends Error {}

/** A chave que vai ao Graph: a da linha (uuid), nunca um texto do painel. */
const chaveDoGraph = (id: string): string => `gogem-${id}`;

const UUID_DA_TAREFA =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O número da tarefa na resposta do `criar_video`/`ajustar_video`. */
function tarefaDe(dados: unknown): string | null {
  const t = (dados as { tarefa?: unknown } | null)?.tarefa;
  return typeof t === 'string' && UUID_DA_TAREFA.test(t) ? t : null;
}

type TarefaDoGraph =
  | { situacao: 'processando' }
  | { situacao: 'erro'; codigo: string }
  | { situacao: 'pronto'; link: string; duracaoSegundos: number | null };

/** O `consultar_criacao`: processando, erro (com o código) ou pronto (com o link). */
function lerTarefaDoGraph(dados: unknown): TarefaDoGraph | null {
  if (!dados || typeof dados !== 'object') return null;
  const d = dados as {
    situacao?: unknown;
    erro?: { codigo?: unknown } | null;
    resultado?: { link?: unknown; duracaoSegundos?: unknown } | null;
  };
  if (d.situacao === 'processando') return { situacao: 'processando' };
  if (d.situacao === 'erro')
    return {
      situacao: 'erro',
      codigo: String(d.erro?.codigo ?? 'erro').slice(0, 40),
    };
  if (d.situacao === 'pronto' && typeof d.resultado?.link === 'string') {
    const s = d.resultado.duracaoSegundos;
    return {
      situacao: 'pronto',
      link: d.resultado.link,
      duracaoSegundos: typeof s === 'number' && Number.isFinite(s) ? s : null,
    };
  }
  return null;
}

/** O erro de um vídeo que o Graph aceitou e depois não terminou (só esse aparece na lista). */
const falhouDepois = (erro: string | null): boolean =>
  !!erro && erro.startsWith(DEPOIS);

/** A mídia, a capa ou o MP4 da criação está no carrossel salvo. */
function emUsoNo(
  emUso: Set<string>,
  c: { url: string | null; capaUrl: string | null },
): boolean {
  return (!!c.url && emUso.has(c.url)) || (!!c.capaUrl && emUso.has(c.capaUrl));
}

/** Os códigos da tarefa (os do Graph, `ERROS_DO_AJUSTE` e `ERROS_DA_CRIACAO`) na frase da tela. */
const MOTIVOS: Record<string, string> = {
  vencida:
    'O DMS Graph não guarda o resultado por mais de 24 horas e ele não foi buscado a tempo. Crie de novo.',
  'video:video_sem_resultado':
    'O Google não gerou o vídeo: ele recusa certos pedidos. Mude a imagem ou o pedido e crie de novo. A franquia não foi gasta.',
  'video:video_grande':
    'O vídeo passou do tamanho aceito. Peça um vídeo mais curto. A franquia não foi gasta.',
  'video:franquia':
    'Faltaram segundos na franquia de vídeo do mês. A franquia não foi gasta.',
  'video:video': 'Não deu para abrir este vídeo. Envie outro MP4, MOV ou WebM.',
  'video:longo': 'O vídeo passa de 3 minutos. Envie um trecho menor.',
  'video:dimensao':
    'O vídeo passa de 4K ou de 120 quadros por segundo, ou é pequeno demais.',
  'video:corte':
    'O trecho escolhido fica fora da duração do vídeo. Escolha outro trecho.',
  'video:grande': 'O vídeo ajustado passou de 16 MB. Escolha um trecho menor.',
};

function motivoDe(erro: string | null): string | null {
  if (!falhouDepois(erro)) return null;
  const codigo = (erro as string).slice(DEPOIS.length);
  if (MOTIVOS[codigo]) return MOTIVOS[codigo];
  if (codigo.startsWith('capa:'))
    return 'Não deu para fazer a capa do vídeo. Crie de novo.';
  if (codigo.startsWith('video:video_'))
    return 'Não deu para criar o vídeo agora. A franquia não foi gasta. Crie de novo em alguns minutos.';
  return 'Não deu para terminar o vídeo no DMS Graph. Crie de novo.';
}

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
  const situacao =
    l.situacao === 'feita'
      ? 'feita'
      : l.situacao === 'falhou' && falhouDepois(l.erro)
        ? 'falhou'
        : 'criando';
  return {
    id: l.id,
    tipo: l.tipo,
    situacao,
    // o vídeo só mostra o MP4 e a capa quando está pronto (a capa da IA sobe antes)
    url: l.tipo === 'video' && situacao !== 'feita' ? null : l.url,
    capaUrl: l.tipo === 'video' && situacao === 'feita' ? l.capaUrl : null,
    duracaoSegundos:
      l.duracaoMs === null || l.duracaoMs === undefined
        ? null
        : l.duracaoMs / 1000,
    formato: l.formato as Formato | null,
    pedido: l.pedido,
    motivo: situacao === 'falhou' ? motivoDe(l.erro) : null,
    contaNaFranquia:
      l.ferramenta !== ANIMAR_IMAGEM_F && l.ferramenta !== AJUSTAR_VIDEO_F,
    criadaEm: l.criadaEm.toISOString(),
    criadaPor: l.criadaPorNome,
  };
}

function texto(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 160) : String(e).slice(0, 160);
}
