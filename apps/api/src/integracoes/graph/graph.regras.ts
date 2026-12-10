import { lerChave } from '../../dms/integracao-dms';

/**
 * O DMS GRAPH NO GOGEM — as peças sem rede nem banco (plano "Criar com IA" do carrossel, G1,
 * aprovado em 10/12/2026; o protótipo `docs/graph-carrossel/prototipo.html`).
 *
 * O GoGeM é um APLICATIVO do DMS Graph (Padrão DMS §3), como o Regem e o Liame: o presidente liga a
 * EMPRESA pelo clique (RFC 9126 + PKCE S256, `state` preso a quem começou e `iss` na volta, RFC 9207)
 * e o GoGeM guarda o segredo da ligação, cifrado. As chamadas à porta MCP do Graph levam o token do
 * DMS ID do aplicativo do GoGeM (destino = o endereço da porta) e a ligação no `DMS-Ligacao`. O
 * contrato é o do Graph 1.9.0 (`dms-graph`, `clique-regras.mjs`: o produto `gogem`).
 *
 * Nasce DESLIGADO: `GOGEM_GRAPH_LIGADO=true` (a distribuição liga no EasyPanel) com a credencial do
 * GoGeM no DMS ID. Sem isso o cartão não aparece e as rotas daqui recusam.
 */

/** A porta MCP do Graph em produção (o recurso no DMS ID é o mesmo endereço). */
export const ENDERECO_PADRAO = 'https://graph.dmstecnologias.com/mcp';

export const EDITAR_IMAGEM = 'imagens.editar';
export const CRIAR_IMAGEM = 'imagens.criar';
export const CRIAR_VIDEO = 'videos.criar';
export const AJUSTAR_VIDEO = 'videos.ajustar';

export type RecursoDoGraph = {
  id: string;
  nome: string;
  frase: string;
  necessaria: boolean;
  /** Conta numa franquia paga da empresa no Graph (a imagem por unidade, o vídeo em segundos). */
  pago: boolean;
};

/**
 * O que o GoGeM pode pedir ao Graph (o produto `gogem` lá: `imagens.editar` necessária, as outras
 * opcionais — a pessoa liga cada uma na página do Graph). As frases são as do cartão (protótipo).
 */
export const RECURSOS_DO_GRAPH: readonly RecursoDoGraph[] = [
  {
    id: EDITAR_IMAGEM,
    nome: 'Editar fotos',
    frase:
      'Partir das fotos do catálogo; também faz o movimento simples (GIF).',
    necessaria: true,
    pago: true,
  },
  {
    id: CRIAR_IMAGEM,
    nome: 'Criar imagens',
    frase: 'A imagem sem foto.',
    necessaria: false,
    pago: true,
  },
  {
    id: CRIAR_VIDEO,
    nome: 'Criar vídeos',
    frase: 'O vídeo pela IA, a partir de uma imagem.',
    necessaria: false,
    pago: true,
  },
  {
    id: AJUSTAR_VIDEO,
    nome: 'Ajustar vídeos',
    frase: 'O vídeo da loja (cortar, 9:16, comprimir), sem IA.',
    necessaria: false,
    pago: false,
  },
];

/** Tudo o que o GoGeM pode ter: é o que o token do DMS ID pede (vale a menor entre o token e a ligação). */
export const PERMISSOES_DO_GRAPH: readonly string[] = RECURSOS_DO_GRAPH.map(
  (r) => r.id,
);
export const OPCIONAIS_DO_GRAPH: readonly string[] = RECURSOS_DO_GRAPH.filter(
  (r) => !r.necessaria,
).map((r) => r.id);

/**
 * O conjunto que vai no pedido ao Graph, que TROCA as permissões da ligação pelo que veio. Sem
 * ligação viva: tudo o que o GoGeM pode ter (as opcionais chegam desligadas na página do Graph).
 * Com ligação: o que ela já tem mais o que a pessoa pede agora. Pedir o que não existe ou o que já
 * está liberado é recusado.
 */
export function escopoDoPedido(
  atuais: readonly string[] | null,
  pedir: unknown,
): { escopo: string[] } | { erro: string } {
  const lista = pedir === undefined || pedir === null ? [] : pedir;
  if (
    !Array.isArray(lista) ||
    lista.length > OPCIONAIS_DO_GRAPH.length ||
    lista.some(
      (id) => typeof id !== 'string' || !OPCIONAIS_DO_GRAPH.includes(id),
    )
  ) {
    return {
      erro: 'Escolha só os recursos que o GoGeM pode pedir ao DMS Graph.',
    };
  }
  if (!atuais) return { escopo: [...PERMISSOES_DO_GRAPH] };
  if (!lista.length) {
    return { erro: 'Escolha o recurso que quer pedir ao DMS Graph.' };
  }
  if (lista.some((id) => atuais.includes(id))) {
    return {
      erro: 'Esse recurso já está liberado. Atualize a tela e confira.',
    };
  }
  const alvo = new Set<string>([EDITAR_IMAGEM, ...atuais, ...lista]);
  return { escopo: PERMISSOES_DO_GRAPH.filter((id) => alvo.has(id)) };
}

// ───────────────────────────── formatos ─────────────────────────────

const FORMATO_DO_CODIGO = /^gph_ac_[A-Za-z0-9_-]{43}$/;
const FORMATO_DO_NUMERO =
  /^urn:ietf:params:oauth:request_uri:gph_[A-Za-z0-9_-]{43}$/;
const FORMATO_DO_ESTADO = /^[A-Za-z0-9_-]{43}$/;
const ID_DE_APLICATIVO = /^[A-Za-z0-9_-]{4,64}$/;

export const codigoValido = (v: unknown): v is string =>
  typeof v === 'string' && FORMATO_DO_CODIGO.test(v);
export const numeroValido = (v: unknown): v is string =>
  typeof v === 'string' && FORMATO_DO_NUMERO.test(v);
export const estadoValido = (v: unknown): v is string =>
  typeof v === 'string' && FORMATO_DO_ESTADO.test(v);

/** O segredo que a troca devolve: `dms_lg_graph_…`, com os dígitos de conferência do pacote comum. */
export function segredoValido(v: unknown): v is string {
  const l = lerChave(v);
  return !!l && l.tipo === 'lg' && l.produto === 'graph';
}

/** O CNPJ com os dois dígitos verificadores certos (só os 14 dígitos; o de dígitos iguais não vale). */
export function cnpjValido(v: unknown): boolean {
  const d = String(v ?? '').replace(/\D/g, '');
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const digito = (base: string) => {
    let soma = 0;
    let peso = base.length - 7;
    for (const c of base) {
      soma += Number(c) * peso;
      peso = peso === 2 ? 9 : peso - 1;
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  const primeiro = digito(d.slice(0, 12));
  const segundo = digito(d.slice(0, 12) + primeiro);
  return d.endsWith(`${primeiro}${segundo}`);
}

// ───────────────────────────── a configuração ─────────────────────────────

export type ConfigDoGraph =
  | {
      ligado: true;
      /** A porta MCP do Graph (`…/mcp`): também é o recurso do token no DMS ID. */
      endereco: string;
      /** A origem do Graph: o `iss` da volta e a base das rotas do clique. */
      origem: string;
      /** A volta do GoGeM, cadastrada no Graph (`DMS_ID_VOLTAS` lá). */
      volta: string;
      emissor: string;
      aplicativo: string;
      segredo: string;
    }
  | { ligado: false; motivo: string | null };

const LOCAIS = ['localhost', '127.0.0.1'];

/** Endereço https (http só na própria máquina, fora de produção), sem usuário, busca nem fragmento. */
function endereco(valor: string, producao: boolean): URL | null {
  try {
    const u = new URL(valor);
    const local = LOCAIS.includes(u.hostname);
    const ip = /^[0-9.]+$/.test(u.hostname) || u.hostname.startsWith('[');
    if (u.username || u.password || u.search || u.hash) return null;
    if (producao && (local || ip)) return null;
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) {
      return null;
    }
    return u;
  } catch {
    return null;
  }
}

/**
 * A configuração, lida do ambiente (a distribuição configura; nada disso é da empresa):
 * - `GOGEM_GRAPH_LIGADO=true` liga o cartão (sem isso, nada do Graph aparece);
 * - `GOGEM_GRAPH_MCP_URL`: a porta do Graph (o padrão é a de produção), terminando em `/mcp`;
 * - `GOGEM_PAINEL_URL`: o painel do GoGeM (a volta é `<painel>/integracoes/graph/volta`);
 * - `DMS_ID_EMISSOR`, `DMS_ID_APLICATIVO` e `DMS_ID_SEGREDO`: o aplicativo do GoGeM no DMS ID (o
 *   mesmo do "Conectar pelo Regem").
 * Nunca lança: configuração torta não liga e o motivo vai ao log, para a distribuição.
 */
export function lerConfigDoGraph(
  e: Record<string, string | undefined>,
): ConfigDoGraph {
  const v = (e.GOGEM_GRAPH_LIGADO ?? '').trim().toLowerCase();
  if (v !== 'true' && v !== '1' && v !== 'sim') {
    return { ligado: false, motivo: null };
  }
  const desligado = (motivo: string): ConfigDoGraph => ({
    ligado: false,
    motivo,
  });
  const producao = e.NODE_ENV === 'production';
  const porta = endereco(
    (e.GOGEM_GRAPH_MCP_URL || ENDERECO_PADRAO).trim().replace(/\/+$/, ''),
    producao,
  );
  if (!porta || porta.pathname !== '/mcp') {
    return desligado(
      'GOGEM_GRAPH_MCP_URL precisa ser o endereço https da porta do DMS Graph, terminando em /mcp',
    );
  }
  const painel = endereco(
    (e.GOGEM_PAINEL_URL || 'https://app.gogem.com.br').trim(),
    producao,
  );
  if (!painel || (painel.pathname !== '/' && painel.pathname !== '')) {
    return desligado(
      'GOGEM_PAINEL_URL precisa ser o endereço https do painel do GoGeM, sem caminho',
    );
  }
  const emissor = (e.DMS_ID_EMISSOR ?? '').trim().replace(/\/+$/, '');
  const aplicativo = (e.DMS_ID_APLICATIVO ?? '').trim();
  const segredo = (e.DMS_ID_SEGREDO ?? '').trim();
  if (!emissor) return desligado('falta DMS_ID_EMISSOR');
  if (!ID_DE_APLICATIVO.test(aplicativo)) {
    return desligado(
      'DMS_ID_APLICATIVO precisa ser o client_id do aplicativo do GoGeM no DMS ID',
    );
  }
  if (!segredo) {
    return desligado('falta DMS_ID_SEGREDO (o aplicativo do GoGeM no DMS ID)');
  }
  return {
    ligado: true,
    endereco: `${porta.origin}/mcp`,
    origem: porta.origin,
    volta: `${painel.origin}/integracoes/graph/volta`,
    emissor,
    aplicativo,
    segredo,
  };
}

/** A página do Graph com o número do pedido (a que o Graph devolver, se for da origem dele). */
export function urlDaPagina(
  devolvida: unknown,
  origem: string,
  aplicativo: string,
  numero: string,
): string {
  let base = `${origem}/autorizar`;
  if (typeof devolvida === 'string') {
    try {
      const u = new URL(devolvida);
      if (u.origin === origem && !u.username && !u.password) {
        base = `${u.origin}${u.pathname}`;
      }
    } catch {
      // fica a padrão
    }
  }
  const u = new URL(base);
  u.searchParams.set('client_id', aplicativo);
  u.searchParams.set('request_uri', numero);
  return u.toString();
}

// ───────────────────────────── a volta ─────────────────────────────

export type MotivoDaVolta =
  | 'access_denied'
  | 'nao_autorizou_mais'
  | 'vencido'
  | 'outra_sessao'
  | 'emissor'
  | 'desligado'
  | 'erro';

/** A frase da página de volta para cada volta que não ligou. */
export function fraseDaVolta(motivo: MotivoDaVolta): string {
  switch (motivo) {
    case 'access_denied':
      return 'Você não autorizou no DMS Graph. Nada mudou: o "Criar com IA" continua desligado. Se quiser ligar, comece de novo em Integrações.';
    case 'nao_autorizou_mais':
      return 'Você não autorizou no DMS Graph. Nada mudou: o GoGeM continua com o que já estava liberado.';
    case 'vencido':
      return 'O pedido venceu: a página do DMS Graph ficou aberta mais de 10 minutos. Comece de novo; nada foi ligado.';
    case 'outra_sessao':
      return 'Esta volta não é de um pedido aberto por você nesta conta. Por segurança, comece de novo em Integrações.';
    case 'emissor':
      return 'A volta não veio do DMS Graph. Nada foi ligado. Comece de novo.';
    case 'desligado':
      return 'O DMS Graph não está disponível no GoGeM agora. Nada foi ligado.';
    default:
      return 'Não deu para concluir a ligação com o DMS Graph agora. Tente de novo em alguns minutos; se continuar, avise o suporte do GoGeM.';
  }
}

// ───────────────────────────── o que a porta diz ─────────────────────────────

export type Franquia = { usados: number; total: number };

const inteiro = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

/** Uma franquia da resposta, conferida — ou null. */
export function franquiaDe(v: unknown): Franquia | null {
  if (!v || typeof v !== 'object') return null;
  const f = v as Record<string, unknown>;
  return inteiro(f.usados) && inteiro(f.total)
    ? { usados: f.usados, total: f.total }
    : null;
}

export type Capacidades = {
  /** Cada permissão que o GoGeM pode ter: concedida à ligação e se o Graph já oferece o recurso. */
  permissoes: { id: string; concedida: boolean; disponivel: boolean }[];
  /** A imagem conta por unidade; o vídeo pela IA, em segundos. Null = o Graph não disse. */
  franquias: { imagem: Franquia | null; video: Franquia | null };
};

/** O `capacidades` do Graph (contrato 1.3.0+) só com o que o cartão usa. Fora do formato = null. */
export function lerCapacidades(dados: unknown): Capacidades | null {
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return null;
  const d = dados as Record<string, unknown>;
  if (!Array.isArray(d.permissoes)) return null;
  const lista = (d.permissoes as unknown[]).filter(
    (p): p is Record<string, unknown> => !!p && typeof p === 'object',
  );
  const franquias = (d.franquias ?? {}) as Record<string, unknown>;
  return {
    permissoes: PERMISSOES_DO_GRAPH.map((id) => {
      const p = lista.find((x) => x.id === id);
      return {
        id,
        concedida: p?.concedida === true,
        disponivel: p?.disponivel === true,
      };
    }),
    franquias: {
      imagem: franquiaDe(franquias.imagem),
      video: franquiaDe(franquias.video_ia),
    },
  };
}

/** As permissões que a troca devolveu: só as do catálogo do GoGeM, sem repetir. */
export function permissoesDaTroca(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const vistas = new Set(v.filter((p): p is string => typeof p === 'string'));
  return PERMISSOES_DO_GRAPH.filter((id) => vistas.has(id));
}
