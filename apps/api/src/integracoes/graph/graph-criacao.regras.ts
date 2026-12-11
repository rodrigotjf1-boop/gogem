import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { jsonCanonico } from '../../dms/integracao-dms';
import { tipoPelosBytes } from './baixar-imagem';

/**
 * As regras do "Criar com IA" do carrossel (G2), sem banco nem rede: o que o painel manda, conferido
 * na borda (V1) antes de qualquer reserva ou gasto. Os limites são os da porta do Graph
 * (`editar_imagem`/`criar_imagem`, `animar_imagem`).
 */

export const FORMATOS = ['9:16', '1:1', '16:9'] as const;
export type Formato = (typeof FORMATOS)[number];
export const ORIGENS = ['catalogo', 'upload', 'sem'] as const;
export type Origem = (typeof ORIGENS)[number];

/** Até 3 fotos no pedido, contando a referência do carrossel (a 1ª é a editada). */
export const FOTOS_MAX = 3;
export const FOTO_MAX_BYTES = 5 * 1024 * 1024;
export const FOTOS_SOMA_MAX_BYTES = 12 * 1024 * 1024;
/** O que a porta aceita: o pedido de editar e a descrição de criar. */
export const INSTRUCAO_MAX = 2000;
export const DESCRICAO_MAX = 4000;
/** As não usadas aparecem por 7 dias (D9). */
export const DIAS_NA_LISTA = 7;
/** "Criando" há mais que isto = a tentativa caiu no meio: pode ser retomada com a mesma chave. */
export const CRIANDO_VENCE_MS = 3 * 60_000;

const TIPOS_PARA_O_GRAPH = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type TipoParaOGraph = (typeof TIPOS_PARA_O_GRAPH)[number];
export const tipoAceitoPeloGraph = (t: string | null): t is TipoParaOGraph =>
  !!t && (TIPOS_PARA_O_GRAPH as readonly string[]).includes(t);

const CHAVE = /^[A-Za-z0-9_-]{8,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// letras de controle fora a quebra de linha e o tab: o pedido é texto corrido
// eslint-disable-next-line no-control-regex
const CONTROLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export interface ArquivoEnviado {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

export interface PedidoDeImagem {
  origem: Origem;
  /** Os produtos do catálogo, na ordem escolhida (o 1º é a base). Só na origem "catalogo". */
  produtoIds: string[];
  /** Uma mídia do carrossel como referência de luz e cores (a última foto do pedido). */
  referenciaUrl: string | null;
  pedido: string;
  formato: Formato;
  chave: string;
}

export type BaseDoGif =
  | { tipo: 'produto'; id: string }
  | { tipo: 'criacao'; id: string }
  | { tipo: 'carrossel'; url: string };

export interface PedidoDeGif {
  base: BaseDoGif;
  chave: string;
}

// ───────────────────────────── o vídeo (G3) ─────────────────────────────

/** V3: 4, 6 ou 8 segundos (a porta aceita de 3 a 15; o painel oferece estes três, com o preço). */
export const DURACOES_DO_VIDEO = [4, 6, 8] as const;
export type DuracaoDoVideo = (typeof DURACOES_DO_VIDEO)[number];
/** O texto do movimento: o limite da `descricao` do `criar_video`. */
export const PEDIDO_DE_VIDEO_MAX = 2000;
/** O vídeo da loja: o que o `ajustar_video` aceita (MP4, MOV ou WebM, até 12 MB). */
export const VIDEO_DA_LOJA_MAX_BYTES = 12 * 1024 * 1024;
/** V7: o trecho que vai ao totem, até 15 s (e pelo menos 1 s). A porta lê até 3 minutos. */
export const TRECHO_MAX_S = 15;
export const TRECHO_MIN_S = 1;
export const VIDEO_MAX_S = 180;
export const ENCAIXES = ['preencher', 'encaixar'] as const;
export type Encaixe = (typeof ENCAIXES)[number];
/** O vídeo da loja segue o tema (V8): vertical ou quadrado. O vídeo pela IA sai sempre 9:16. */
export const FORMATOS_DO_VIDEO_DA_LOJA = ['9:16', '1:1'] as const;
export type FormatoDoVideoDaLoja = (typeof FORMATOS_DO_VIDEO_DA_LOJA)[number];

export type TipoDeVideo = 'video/mp4' | 'video/quicktime' | 'video/webm';

export interface PedidoDeVideo {
  base: BaseDoGif;
  pedido: string;
  duracao: DuracaoDoVideo;
  chave: string;
}

export interface PedidoDeVideoDaLoja {
  bytes: Buffer;
  mimeType: TipoDeVideo;
  inicio: number;
  fim: number;
  encaixe: Encaixe;
  formato: FormatoDoVideoDaLoja;
  chave: string;
}

/**
 * O tipo do vídeo pelos primeiros bytes: MP4 e MOV têm a caixa `ftyp` no byte 4 (o MOV com a marca
 * `qt  `); o WebM começa pela marca do EBML.
 */
export function tipoDeVideoPelosBytes(b: Buffer): TipoDeVideo | null {
  if (b.length >= 12 && b.subarray(4, 8).toString('latin1') === 'ftyp')
    return b.subarray(8, 12).toString('latin1') === 'qt  '
      ? 'video/quicktime'
      : 'video/mp4';
  if (
    b.length >= 4 &&
    b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
  )
    return 'video/webm';
  return null;
}

const torto = (mensagem: string) => new BadRequestException(mensagem);

function objeto(v: unknown, nome: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw torto(`Envie ${nome}.`);
  return v as Record<string, unknown>;
}

function chaveDe(v: unknown): string {
  if (typeof v !== 'string' || !CHAVE.test(v))
    throw torto(
      'A tentativa veio sem a chave. Recarregue a página e tente de novo.',
    );
  return v;
}

function urlDe(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 500 || !/^https:\/\//i.test(v))
    throw torto('A mídia de referência precisa ser uma mídia do carrossel.');
  return v;
}

/**
 * O pedido de imagem: o campo `dados` do formulário (texto JSON) e as fotos enviadas. Tudo conferido
 * aqui; o que depende do banco (o produto tem foto, a referência está no carrossel) fica no serviço.
 */
export function lerPedidoDeImagem(
  dados: unknown,
  arquivos: ArquivoEnviado[],
): PedidoDeImagem {
  let lido: unknown = dados;
  if (typeof dados === 'string') {
    if (dados.length > 20_000) throw torto('O pedido veio grande demais.');
    try {
      lido = JSON.parse(dados);
    } catch {
      throw torto('O pedido veio fora do formato.');
    }
  }
  const d = objeto(lido, 'o pedido');
  const conhecidos = new Set([
    'origem',
    'produtoIds',
    'referenciaUrl',
    'pedido',
    'formato',
    'chave',
  ]);
  const sobra = Object.keys(d).filter((k) => !conhecidos.has(k));
  if (sobra.length)
    throw torto(`Campo desconhecido no pedido: ${sobra.join(', ')}.`);

  if (!(ORIGENS as readonly unknown[]).includes(d.origem))
    throw torto(
      'Diga de onde partir: fotos do catálogo, fotos enviadas ou sem foto.',
    );
  const origem = d.origem as Origem;

  const ids = d.produtoIds ?? [];
  if (
    !Array.isArray(ids) ||
    ids.length > FOTOS_MAX ||
    ids.some((i) => typeof i !== 'string' || !UUID.test(i)) ||
    new Set(ids).size !== ids.length
  )
    throw torto('Os produtos do pedido vieram fora do formato.');
  const produtoIds = ids as string[];

  if (!(FORMATOS as readonly unknown[]).includes(d.formato))
    throw torto(
      'O formato precisa ser vertical (9:16), quadrado (1:1) ou deitado (16:9).',
    );
  const formato = d.formato as Formato;

  const limite = origem === 'sem' ? DESCRICAO_MAX : INSTRUCAO_MAX;
  const pedido = typeof d.pedido === 'string' ? d.pedido.trim() : '';
  if (!pedido) throw torto('Escreva o pedido.');
  if (pedido.length > limite)
    throw torto(`O pedido passa de ${limite.toLocaleString('pt-BR')} letras.`);
  if (CONTROLE.test(pedido))
    throw torto('O pedido tem caracteres que não são texto.');

  const referenciaUrl = urlDe(d.referenciaUrl);
  const chave = chaveDe(d.chave);

  if (origem === 'sem') {
    if (arquivos.length) throw torto('Sem foto não leva fotos enviadas.');
    if (referenciaUrl)
      throw torto(
        'Sem foto, a IA cria do zero: para seguir o estilo do carrossel, parta de uma foto.',
      );
    if (produtoIds.length)
      throw torto('Sem foto não leva produtos do catálogo.');
  }
  if (origem === 'catalogo') {
    if (arquivos.length)
      throw torto('As fotos do catálogo não levam fotos enviadas.');
    if (!produtoIds.length)
      throw torto('Escolha ao menos um produto com foto.');
  }
  if (origem === 'upload') {
    if (produtoIds.length)
      throw torto('As fotos enviadas não levam produtos do catálogo.');
    if (!arquivos.length) throw torto('Envie ao menos uma foto.');
  }

  const fotos =
    (origem === 'catalogo' ? produtoIds.length : arquivos.length) +
    (referenciaUrl ? 1 : 0);
  if (fotos > FOTOS_MAX)
    throw torto('Até 3 fotos no total, contando a referência do carrossel.');

  let soma = 0;
  arquivos.forEach((a, i) => {
    const n = i + 1;
    if (a.size > FOTO_MAX_BYTES || a.buffer.length > FOTO_MAX_BYTES)
      throw torto(`A foto ${n} passa de 5 MB.`);
    if (!tipoAceitoPeloGraph(tipoPelosBytes(a.buffer)))
      throw torto(`A foto ${n} não é JPG, PNG nem WEBP.`);
    soma += a.buffer.length;
  });
  if (soma > FOTOS_SOMA_MAX_BYTES)
    throw torto('As fotos somadas passam de 12 MB.');

  return { origem, produtoIds, referenciaUrl, pedido, formato, chave };
}

/** O pedido de GIF (o movimento simples, sem IA e sem franquia): uma imagem de partida. */
export function lerPedidoDeGif(corpo: unknown): PedidoDeGif {
  const d = objeto(corpo, 'o pedido');
  const sobra = Object.keys(d).filter((k) => k !== 'base' && k !== 'chave');
  if (sobra.length)
    throw torto(`Campo desconhecido no pedido: ${sobra.join(', ')}.`);
  return { base: lerBase(d.base), chave: chaveDe(d.chave) };
}

/** A imagem de partida (do GIF e do vídeo pela IA): um produto, uma criação ou uma mídia do carrossel. */
function lerBase(v: unknown): BaseDoGif {
  const b = objeto(v, 'a imagem de partida');
  if (
    (b.tipo === 'produto' || b.tipo === 'criacao') &&
    Object.keys(b).length === 2
  ) {
    if (typeof b.id !== 'string' || !UUID.test(b.id))
      throw torto('A imagem de partida veio fora do formato.');
    return { tipo: b.tipo, id: b.id };
  }
  if (b.tipo === 'carrossel' && Object.keys(b).length === 2) {
    const url = urlDe(b.url);
    if (!url) throw torto('Escolha a imagem de partida.');
    return { tipo: 'carrossel', url };
  }
  throw torto(
    'Escolha a imagem de partida: do catálogo, criada com IA ou do carrossel.',
  );
}

/** O vídeo pela IA (V2, V3): UMA imagem de partida, o texto do movimento e 4, 6 ou 8 segundos. */
export function lerPedidoDeVideo(corpo: unknown): PedidoDeVideo {
  const d = objeto(corpo, 'o pedido');
  const conhecidos = new Set(['base', 'pedido', 'duracao', 'chave']);
  const sobra = Object.keys(d).filter((k) => !conhecidos.has(k));
  if (sobra.length)
    throw torto(`Campo desconhecido no pedido: ${sobra.join(', ')}.`);
  const base = lerBase(d.base);
  const pedido = typeof d.pedido === 'string' ? d.pedido.trim() : '';
  if (!pedido) throw torto('Escreva o pedido.');
  if (pedido.length > PEDIDO_DE_VIDEO_MAX)
    throw torto(
      `O pedido passa de ${PEDIDO_DE_VIDEO_MAX.toLocaleString('pt-BR')} letras.`,
    );
  if (CONTROLE.test(pedido))
    throw torto('O pedido tem caracteres que não são texto.');
  if (!(DURACOES_DO_VIDEO as readonly unknown[]).includes(d.duracao))
    throw torto('A duração precisa ser de 4, 6 ou 8 segundos.');
  return {
    base,
    pedido,
    duracao: d.duracao as DuracaoDoVideo,
    chave: chaveDe(d.chave),
  };
}

/** Um número de segundos com uma casa (o que o painel manda pelo controle do trecho). */
function segundosDe(v: unknown, nome: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > VIDEO_MAX_S)
    throw torto(`${nome} precisa ser um número de segundos, de 0 a 180.`);
  return Math.round(v * 10) / 10;
}

/**
 * O vídeo da loja (V7): o arquivo (MP4, MOV ou WebM, até 12 MB, conferido pelos bytes) e o campo
 * `dados` (JSON) com o trecho (até 15 s), o encaixe e o formato. A duração do arquivo quem confere é
 * o DMS Graph (o trecho fora do vídeo volta como recusa).
 */
export function lerPedidoDeVideoDaLoja(
  dados: unknown,
  arquivo: ArquivoEnviado | undefined,
): PedidoDeVideoDaLoja {
  let lido: unknown = dados;
  if (typeof dados === 'string') {
    if (dados.length > 2_000) throw torto('O pedido veio grande demais.');
    try {
      lido = JSON.parse(dados);
    } catch {
      throw torto('O pedido veio fora do formato.');
    }
  }
  const d = objeto(lido, 'o pedido');
  const conhecidos = new Set(['inicio', 'fim', 'encaixe', 'formato', 'chave']);
  const sobra = Object.keys(d).filter((k) => !conhecidos.has(k));
  if (sobra.length)
    throw torto(`Campo desconhecido no pedido: ${sobra.join(', ')}.`);

  const inicio = segundosDe(d.inicio, 'O começo do trecho');
  const fim = segundosDe(d.fim, 'O fim do trecho');
  const trecho = Math.round((fim - inicio) * 10) / 10;
  if (trecho < TRECHO_MIN_S)
    throw torto('Escolha um trecho de ao menos 1 segundo.');
  if (trecho > TRECHO_MAX_S)
    throw torto('O trecho passa de 15 segundos. Escolha um trecho menor.');
  if (!(ENCAIXES as readonly unknown[]).includes(d.encaixe))
    throw torto('Diga como o vídeo entra na tela: encher ou caber inteiro.');
  if (!(FORMATOS_DO_VIDEO_DA_LOJA as readonly unknown[]).includes(d.formato))
    throw torto(
      'O formato do vídeo precisa ser vertical (9:16) ou quadrado (1:1).',
    );
  const chave = chaveDe(d.chave);

  if (!arquivo) throw torto('Escolha um vídeo.');
  if (
    arquivo.size > VIDEO_DA_LOJA_MAX_BYTES ||
    arquivo.buffer.length > VIDEO_DA_LOJA_MAX_BYTES
  )
    throw torto('O vídeo passa de 12 MB. Envie um vídeo menor.');
  const mimeType = tipoDeVideoPelosBytes(arquivo.buffer);
  if (!mimeType) throw torto('O arquivo não é um vídeo MP4, MOV nem WebM.');

  return {
    bytes: arquivo.buffer,
    mimeType,
    inicio,
    fim,
    encaixe: d.encaixe as Encaixe,
    formato: d.formato as FormatoDoVideoDaLoja,
    chave,
  };
}

/** "0:07" — o segundo do trecho como a pessoa lê. */
function mmss(s: number): string {
  const decimos = Math.round(s * 10);
  const inteiro = Math.floor(decimos / 10);
  const decimo = decimos % 10;
  const base = `${Math.floor(inteiro / 60)}:${String(inteiro % 60).padStart(2, '0')}`;
  return decimo ? `${base},${decimo}` : base;
}

/** O que fica no "Pedido enviado" do vídeo da loja (não é texto da pessoa: é o resumo do ajuste). */
export function resumoDoVideoDaLoja(p: {
  inicio: number;
  fim: number;
  encaixe: Encaixe;
  formato: FormatoDoVideoDaLoja;
}): string {
  const forma = p.formato === '1:1' ? 'quadrado' : 'vertical';
  const encaixe =
    p.encaixe === 'preencher' ? 'enchendo a tela' : 'cabendo inteiro';
  return `Vídeo da loja: de ${mmss(p.inicio)} a ${mmss(p.fim)}, ${forma}, ${encaixe}.`;
}

/**
 * O resumo do pedido: a mesma chave só vale para o mesmo pedido (a repetição com outro pedido é
 * recusada, como no Graph). As fotos enviadas entram pelo resumo dos bytes.
 */
export function resumoDoPedido(partes: unknown): string {
  return createHash('sha256').update(jsonCanonico(partes)).digest('hex');
}

export const resumoDosBytes = (b: Buffer): string =>
  createHash('sha256').update(b).digest('hex');

/**
 * As URLs das mídias de um carrossel salvo (o JSON `descansoMidias` da aparência). No vídeo (G3), a
 * `url` é a capa e o `video` é o MP4: os dois estão em uso. `soImagem`: só as fotos (a referência e
 * a base do GIF e do vídeo pela IA), sem a capa de vídeo nem o GIF.
 */
export function urlsDoCarrossel(
  midias: unknown,
  soImagem = false,
): Set<string> {
  const urls = new Set<string>();
  if (!Array.isArray(midias)) return urls;
  for (const m of midias) {
    if (!m || typeof m !== 'object') continue;
    const { url, tipo, video } = m as {
      url?: unknown;
      tipo?: unknown;
      video?: unknown;
    };
    if (soImagem && tipo !== undefined && tipo !== null && tipo !== 'imagem')
      continue;
    if (typeof url === 'string' && url) urls.add(url);
    if (!soImagem && typeof video === 'string' && video) urls.add(video);
  }
  return urls;
}
