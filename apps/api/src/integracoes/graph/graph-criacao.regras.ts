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
  const b = objeto(d.base, 'a imagem de partida');
  let base: BaseDoGif;
  if (
    (b.tipo === 'produto' || b.tipo === 'criacao') &&
    Object.keys(b).length === 2
  ) {
    if (typeof b.id !== 'string' || !UUID.test(b.id))
      throw torto('A imagem de partida veio fora do formato.');
    base = { tipo: b.tipo, id: b.id };
  } else if (b.tipo === 'carrossel' && Object.keys(b).length === 2) {
    const url = urlDe(b.url);
    if (!url) throw torto('Escolha a imagem de partida.');
    base = { tipo: 'carrossel', url };
  } else {
    throw torto(
      'Escolha a imagem de partida: do catálogo, criada com IA ou do carrossel.',
    );
  }
  return { base, chave: chaveDe(d.chave) };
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

/** As URLs das mídias de um carrossel salvo (o JSON `descansoMidias` da aparência). */
export function urlsDoCarrossel(
  midias: unknown,
  soImagem = false,
): Set<string> {
  const urls = new Set<string>();
  if (!Array.isArray(midias)) return urls;
  for (const m of midias) {
    if (!m || typeof m !== 'object') continue;
    const { url, tipo } = m as { url?: unknown; tipo?: unknown };
    if (typeof url !== 'string' || !url) continue;
    if (soImagem && tipo !== undefined && tipo !== null && tipo !== 'imagem')
      continue;
    urls.add(url);
  }
  return urls;
}
