import {
  FOTOS_MAX,
  type DuracaoDoVideo,
  type Encaixe,
  type Formato,
  type Origem,
} from '@/lib/criar-com-ia';

/** Uma foto escolhida no computador (só para esta criação: não entra no catálogo). */
export interface FotoEscolhida {
  id: string;
  file: File;
  url: string;
  erro: string | null;
}

/** O que a pessoa montou na aba Imagem (fica guardado ao fechar e abrir a gaveta). */
export interface EstadoDaImagem {
  origem: Origem;
  /** Os produtos escolhidos, na ordem (o 1º é a base). Em "sem foto", no máximo 1 (só o texto usa). */
  sel: string[];
  ups: FotoEscolhida[];
  busca: string;
  refOn: boolean;
  ref: string | null;
  detalhes: string[];
  texto: string;
  /** A pessoa mexeu no texto: a sugestão não troca mais sozinha. */
  editado: boolean;
  sugestaoAoEditar: string;
  /** null = o formato do tema. */
  formato: Formato | null;
}

export const ESTADO_INICIAL: EstadoDaImagem = {
  origem: 'catalogo',
  sel: [],
  ups: [],
  busca: '',
  refOn: false,
  ref: null,
  detalhes: [],
  texto: '',
  editado: false,
  sugestaoAoEditar: '',
  formato: null,
};

/** Como fazer o vídeo: animar com IA, o movimento simples (GIF) ou o vídeo da loja. */
export type ComoFazerOVideo = 'ia' | 'gif' | 'seu';

/** O vídeo escolhido no computador (só para esta criação). */
export interface VideoEscolhido {
  file: File;
  url: string;
  erro: string | null;
  /** A duração lida do arquivo; null = ainda lendo. */
  segundos: number | null;
}

/** O que a pessoa montou na aba Vídeo (a imagem de partida fica fora: é a mesma do GIF). */
export interface EstadoDoVideo {
  como: ComoFazerOVideo;
  detalhes: string[];
  texto: string;
  editado: boolean;
  sugestaoAoEditar: string;
  duracao: DuracaoDoVideo;
  arquivo: VideoEscolhido | null;
  inicio: number;
  fim: number;
  encaixe: Encaixe;
}

export const VIDEO_INICIAL: EstadoDoVideo = {
  como: 'ia',
  detalhes: [],
  texto: '',
  editado: false,
  sugestaoAoEditar: '',
  duracao: 6,
  arquivo: null,
  inicio: 0,
  fim: 6,
  encaixe: 'preencher',
};

/** As fotos que vão no pedido, contando a referência do carrossel (até 3). */
export const fotosDoPedido = (e: EstadoDaImagem): number =>
  (e.origem === 'catalogo'
    ? e.sel.length
    : e.origem === 'upload'
      ? e.ups.length
      : 0) + (e.refOn && e.origem !== 'sem' ? 1 : 0);

export const cabeMaisUmaFoto = (e: EstadoDaImagem): boolean =>
  fotosDoPedido(e) < FOTOS_MAX;

export function hora(iso: string): string {
  return new Date(iso).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
}
