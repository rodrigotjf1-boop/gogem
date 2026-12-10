import { FOTOS_MAX, type Formato, type Origem } from '@/lib/criar-com-ia';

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
