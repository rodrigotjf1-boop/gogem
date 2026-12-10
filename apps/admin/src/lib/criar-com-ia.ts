import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { api, apiGet, apiPost } from '@/lib/api';
import type { Aparencia } from '@/lib/aparencia';
import { graphKeys, type Franquia, type SituacaoDoGraph } from '@/lib/graph';
import { formatarBRL } from '@/lib/money';

/**
 * O "Criar com IA" do carrossel (G2): a gaveta ao lado de "Adicionar" em Configurações › Aparência.
 * Espelha `/graph/criacoes` do servidor. A sugestão do pedido é montada AQUI, por regras fixas (o
 * tema, o produto, as fotos, os detalhes escolhidos) — sem IA e sem custo; quem cria é o DMS Graph.
 */

export type Formato = '9:16' | '1:1' | '16:9';
export type Origem = 'catalogo' | 'upload' | 'sem';

export interface CriacaoNaTela {
  id: string;
  tipo: 'imagem' | 'gif' | string;
  situacao: 'criando' | 'feita';
  url: string | null;
  formato: Formato | null;
  pedido: string | null;
  criadaEm: string;
  criadaPor: string | null;
}

export interface ResultadoDaCriacao {
  criacao: CriacaoNaTela;
  franquia: Franquia | null;
}

/** O pedido de imagem como o servidor confere (o campo `dados` do formulário). */
export interface PedidoDeImagem {
  origem: Origem;
  produtoIds?: string[];
  referenciaUrl?: string;
  pedido: string;
  formato: Formato;
  chave: string;
}

export type BaseDoGif =
  | { tipo: 'produto'; id: string }
  | { tipo: 'criacao'; id: string }
  | { tipo: 'carrossel'; url: string };

export const criacoesKeys = { lista: ['graph', 'criacoes'] as const };

export function useCriacoes(ativo: boolean): UseQueryResult<{
  criacoes: CriacaoNaTela[];
}> {
  return useQuery({
    queryKey: criacoesKeys.lista,
    queryFn: () =>
      apiGet<{ criacoes: CriacaoNaTela[] }>('/graph/criacoes'),
    enabled: ativo,
  });
}

/** Põe a franquia que o Graph devolveu na situação do cartão (sem ler de novo). */
function atualizarFranquia(
  qc: ReturnType<typeof useQueryClient>,
  franquia: Franquia | null,
) {
  if (!franquia) return;
  qc.setQueryData<SituacaoDoGraph>(graphKeys.situacao, (s) =>
    s?.capacidades?.lida
      ? {
          ...s,
          capacidades: {
            ...s.capacidades,
            franquias: { ...s.capacidades.franquias, imagem: franquia },
          },
        }
      : s,
  );
}

export function useCriarImagem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { dados: PedidoDeImagem; fotos: File[] }) => {
      const corpo = new FormData();
      corpo.append('dados', JSON.stringify(v.dados));
      for (const f of v.fotos) corpo.append('fotos', f, f.name);
      const { data } = await api.post<ResultadoDaCriacao>(
        '/graph/criacoes/imagem',
        corpo,
      );
      return data;
    },
    onSuccess: (r) => atualizarFranquia(qc, r.franquia),
    onSettled: () => qc.invalidateQueries({ queryKey: criacoesKeys.lista }),
  });
}

export function useCriarGif() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { base: BaseDoGif; chave: string }) =>
      apiPost<ResultadoDaCriacao>('/graph/criacoes/gif', v),
    onSettled: () => qc.invalidateQueries({ queryKey: criacoesKeys.lista }),
  });
}

export function useDescartarCriacao() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { data } = await api.delete<{ descartada: true }>(
        `/graph/criacoes/${encodeURIComponent(id)}`,
      );
      return data;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: criacoesKeys.lista }),
  });
}

/** A chave da tentativa: a mesma em "Tentar de novo" (o Graph não cobra duas vezes). */
export function novaChave(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    return crypto.randomUUID();
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** A mídia criada com IA (o selo "IA" no carrossel): o arquivo guardado em `carrossel-ia/`. */
export function ehCriadaComIa(url: string | null | undefined): boolean {
  return !!url && url.includes('/carrossel-ia/');
}

// ───────────────────────────── a situação da gaveta ─────────────────────────────

export type SituacaoDaGaveta =
  | { tipo: 'nao' }
  | { tipo: 'semperm' }
  | {
      tipo: 'ligado';
      /** A franquia de imagens do mês; null = o Graph não disse agora. */
      franquia: Franquia | null;
      /** 'semfranq' (não liberada) e 'esgotada' bloqueiam só a imagem: o GIF segue. */
      imagem: 'ok' | 'semfranq' | 'esgotada';
      podeCriarSemFoto: boolean;
    };

export function situacaoDaGaveta(s: SituacaoDoGraph): SituacaoDaGaveta {
  if (!s.ligacao) return { tipo: 'nao' };
  if (!s.ligacao.permissoes.includes('imagens.editar')) return { tipo: 'semperm' };
  const cap = s.capacidades?.lida ? s.capacidades : null;
  const franquia = cap ? cap.franquias.imagem : null;
  const imagem = !cap
    ? 'ok'
    : !franquia || franquia.total <= 0
      ? 'semfranq'
      : franquia.usados >= franquia.total
        ? 'esgotada'
        : 'ok';
  return {
    tipo: 'ligado',
    franquia,
    imagem,
    podeCriarSemFoto: s.ligacao.permissoes.includes('imagens.criar'),
  };
}

// ───────────────────────────── o tema e a sugestão ─────────────────────────────

interface TextosDoTema {
  nome: string;
  formato: Formato;
  /** O que o tema faz com a mídia (a linha "Tema em uso"). */
  uso: string;
  q: string;
  f: string;
  e: string;
  dica: string;
  legenda: (p: ProdutoDaSugestao) => Legenda;
  /** A mídia ocupa a tela inteira (o preço cabe no subtítulo só no Vitrine). */
  cheia: boolean;
}

export interface Legenda {
  kicker: string;
  titulo: string;
  subtitulo: string;
}

export interface ProdutoDaSugestao {
  nome: string;
  descricao: string | null;
  precoCentavos: number;
}

const curta = (p: ProdutoDaSugestao) => (p.descricao ?? '').trim();
const preco = (p: ProdutoDaSugestao) => formatarBRL(p.precoCentavos);

const BRASA_CLASSICO: Omit<TextosDoTema, 'nome'> = {
  formato: '9:16',
  uso: 'foto em tela cheia',
  q: 'Foto vertical em tela cheia.',
  f: 'Fundo escuro, com luz quente.',
  e: 'Assunto no centro, com margem nas bordas para o corte da tela.',
  dica: 'o tema escreve a legenda por cima, embaixo.',
  legenda: (p) => ({ kicker: 'Na brasa', titulo: p.nome, subtitulo: curta(p) }),
  cheia: true,
};

/** Os textos de cada estilo do totem (o protótipo aprovado, docs/graph-carrossel). */
export const TEMAS: Record<Aparencia['temaPreset'], TextosDoTema> = {
  brasa2: {
    nome: 'Brasa 2.0',
    formato: '9:16',
    uso: 'foto em tela cheia, com movimento lento, degradê escuro, a logo em cima e a legenda embaixo',
    q: 'Foto vertical de cardápio, em tela cheia.',
    f: 'Fundo: tábua escura, brasas e chamas desfocadas e uma luz quente alaranjada por trás.',
    e: 'Deixe a faixa de cima e o terço de baixo mais escuros e limpos: o totem põe a logo em cima e a legenda embaixo.',
    dica: 'o tema escreve o chapéu, o título e o subtítulo por cima, no terço de baixo.',
    legenda: (p) => ({ kicker: 'Novidade', titulo: p.nome, subtitulo: curta(p) }),
    cheia: true,
  },
  vitrine: {
    nome: 'Vitrine',
    formato: '9:16',
    uso: 'stories em tela cheia, até 6 mídias; o subtítulo vira o preço',
    q: 'Foto vertical em estilo stories, em close.',
    f: 'Fundo de cor viva, desfocado.',
    e: 'Deixe o terço de baixo limpo: o totem escreve ali o nome e o preço.',
    dica: 'no Vitrine, o subtítulo aparece como preço, em destaque.',
    legenda: (p) => ({ kicker: 'Peça já', titulo: p.nome, subtitulo: preco(p) }),
    cheia: true,
  },
  estudio: {
    nome: 'Estúdio',
    formato: '1:1',
    uso: 'o produto recortado sobre um disco colorido, em fundo claro; o chapéu é o nome, em letras grandes',
    q: 'Foto quadrada, com o produto inteiro, recortado.',
    f: 'Fundo branco liso, sombra suave e luz de estúdio.',
    e: 'Nada encostando nas bordas: o totem põe o produto sobre um disco colorido.',
    dica: 'no Estúdio, o chapéu é o nome do produto, em letras grandes no alto.',
    legenda: (p) => ({ kicker: p.nome, titulo: curta(p), subtitulo: preco(p) }),
    cheia: false,
  },
  neon: {
    nome: 'Neon',
    formato: '1:1',
    uso: 'o produto inteiro no centro, com um anel de luz, em fundo escuro',
    q: 'Foto quadrada.',
    f: 'Fundo preto, com reflexos de neon rosa e ciano nas bordas do produto.',
    e: 'Bastante espaço em volta: o totem desenha um anel de luz e mostra a foto inteira.',
    dica: 'o tema escreve a legenda abaixo do anel de luz.',
    legenda: (p) => ({ kicker: 'Só hoje', titulo: p.nome, subtitulo: preco(p) }),
    cheia: false,
  },
  diner: {
    nome: 'Diner',
    formato: '1:1',
    uso: 'até 3 fotos redondas com moldura creme, em fundo vermelho; o título vai no selo',
    q: 'Foto quadrada.',
    f: 'Fundo creme, com detalhes vermelhos de lanchonete dos anos 50.',
    e: 'O produto inteiro dentro de um círculo imaginário no centro: o totem recorta a foto em círculo.',
    dica: 'no Diner, o título vai no selo amarelo.',
    legenda: (p) => ({ kicker: 'Clássico', titulo: p.nome, subtitulo: preco(p) }),
    cheia: false,
  },
  gogen: {
    nome: 'GoGen',
    formato: '9:16',
    uso: 'foto em tela cheia',
    q: 'Foto vertical em tela cheia.',
    f: 'Luz natural e o salão de uma lanchonete desfocado ao fundo.',
    e: 'Assunto no centro, com margem nas bordas para o corte da tela.',
    dica: 'o tema escreve a legenda por cima, embaixo.',
    legenda: (p) => ({ kicker: '', titulo: p.nome, subtitulo: curta(p) }),
    cheia: true,
  },
  brasa: { nome: 'Brasa (clássico)', ...BRASA_CLASSICO },
  burger: { nome: 'Burger House', ...BRASA_CLASSICO },
};

export function temaDe(preset: string): TextosDoTema {
  return TEMAS[preset as Aparencia['temaPreset']] ?? TEMAS.gogen;
}

/** Os detalhes que entram na sugestão com um toque. */
export const DETALHES = [
  'Mais fumaça e brasas',
  'Queijo derretendo',
  'Gotas de condensação',
  'Close bem de perto',
  'Mesa de madeira',
  'Fundo mais escuro',
  'Luz de fim de tarde',
] as const;

/** O limite de letras da ferramenta: editar (com foto) 2.000; criar (sem foto) 4.000. */
export const limiteDoPedido = (origem: Origem): number =>
  origem === 'sem' ? 4000 : 2000;

const lista = (a: string[]) =>
  a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} e ${a[a.length - 1]}`;

const comDescricao = (p: ProdutoDaSugestao) =>
  curta(p) ? `${p.nome} (${curta(p)})` : p.nome;

/**
 * A sugestão do pedido (sem IA): o tema dá o enquadramento, o fundo e o espaço da legenda; o
 * produto, as fotos e a referência dizem o que manter. Nunca pede letra, número nem logotipo.
 */
export function montarPedido(o: {
  tema: string;
  origem: Origem;
  produtos: ProdutoDaSugestao[];
  fotosEnviadas: number;
  comReferencia: boolean;
  detalhes: string[];
}): string {
  const t = temaDe(o.tema);
  const ps = o.produtos;
  const fr = [t.q];
  if (o.origem === 'upload') fr.push('No centro, o produto da foto enviada.');
  else if (ps.length) fr.push(`No centro, ${comDescricao(ps[0])}.`);
  else fr.push('Sem produto em destaque: só o ambiente, para servir de fundo.');
  fr.push(t.f);
  if (o.origem === 'catalogo' && ps.length) {
    fr.push(
      'Use a foto 1 como base e mantenha o produto exatamente como está nela: formato, ingredientes e cores. Mude só o fundo, a luz e o enquadramento.',
    );
    if (ps.length > 1)
      fr.push(
        `Ponha também na cena, menores e ao lado, ${lista(ps.slice(1).map((p, i) => `${p.nome} (foto ${i + 2})`))}.`,
      );
  }
  if (o.origem === 'upload' && o.fotosEnviadas) {
    fr.push(
      'Use a foto 1 como base e mantenha o produto exatamente como está nela; mude só o fundo, a luz e o enquadramento.',
    );
    if (o.fotosEnviadas > 1)
      fr.push('As outras fotos enviadas entram na cena como apoio.');
  }
  if (o.origem === 'sem' && ps.length)
    fr.push('Não há foto deste produto: desenhe pelo nome e pela descrição.');
  if (o.comReferencia && o.origem !== 'sem')
    fr.push(
      'A última foto é uma mídia que já está no carrossel: siga a luz, as cores e o clima dela, sem copiar o produto dela.',
    );
  if (o.detalhes.length)
    fr.push(`Detalhes: ${o.detalhes.map((c) => c.toLowerCase()).join('; ')}.`);
  fr.push(t.e, 'Não escreva letras, números, preços nem logotipos na imagem.');
  return fr.join(' ');
}

/** A legenda sugerida (chapéu 40, título 60, subtítulo 80 — os limites do carrossel). */
export function legendaSugerida(
  tema: string,
  produto: ProdutoDaSugestao | null,
): Legenda {
  if (!produto) return { kicker: '', titulo: '', subtitulo: '' };
  const l = temaDe(tema).legenda(produto);
  return {
    kicker: l.kicker.slice(0, 40),
    titulo: l.titulo.slice(0, 60),
    subtitulo: l.subtitulo.slice(0, 80),
  };
}

// ───────────────────────────── as fotos enviadas ─────────────────────────────

export const FOTOS_MAX = 3;
export const FOTO_MAX_BYTES = 5 * 1024 * 1024;
export const FOTOS_SOMA_MAX_BYTES = 12 * 1024 * 1024;
const TIPOS_ACEITOS = ['image/jpeg', 'image/png', 'image/webp'];

/** O problema de uma foto escolhida (o servidor confere de novo pelos bytes). */
export function problemaDaFoto(f: File, somaAntes: number): string | null {
  if (!TIPOS_ACEITOS.includes(f.type)) return 'Não é JPG, PNG nem WEBP';
  if (f.size > FOTO_MAX_BYTES) return 'Passa de 5 MB';
  if (somaAntes + f.size > FOTOS_SOMA_MAX_BYTES)
    return 'As fotos somadas passam de 12 MB';
  return null;
}

// ───────────────────────────── a recusa do servidor ─────────────────────────────

export type MotivoDaRecusa =
  | 'recusa'
  | 'franquia'
  | 'ocupado'
  | 'criando'
  | 'ligacao'
  | 'permissao'
  | 'graph'
  | 'pedido';

/** O que a tela faz com cada recusa: a frase do servidor e o motivo (repete? lê a situação?). */
export function recusaDe(e: unknown): { motivo: MotivoDaRecusa; mensagem: string } {
  const r = (e as { response?: { status?: number; data?: unknown } })?.response;
  const d = (r?.data ?? {}) as { message?: unknown; motivo?: unknown };
  const mensagem =
    typeof d.message === 'string' && d.message
      ? d.message
      : Array.isArray(d.message)
        ? d.message.join(' ')
        : '';
  const motivos: MotivoDaRecusa[] = [
    'recusa',
    'franquia',
    'ocupado',
    'criando',
    'ligacao',
    'permissao',
    'graph',
  ];
  if (typeof d.motivo === 'string' && motivos.includes(d.motivo as MotivoDaRecusa))
    return { motivo: d.motivo as MotivoDaRecusa, mensagem };
  const status = r?.status ?? 0;
  if (status === 400 || status === 404 || status === 409 || status === 413 || status === 422)
    return {
      motivo: 'pedido',
      mensagem:
        status === 413
          ? 'As fotos passam do tamanho aceito.'
          : mensagem || 'Não deu para criar com este pedido.',
    };
  // sem resposta (rede caiu, prazo) ou 5xx sem motivo: pode ter ficado pronto do outro lado
  return { motivo: 'graph', mensagem };
}
