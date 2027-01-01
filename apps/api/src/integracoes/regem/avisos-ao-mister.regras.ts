import {
  cabecalhosAviso,
  semEscondidos,
  type CabecalhosAviso,
  type Proposta,
} from '../../dms/integracao-dms';

/**
 * OS AVISOS AO MISTER — as peças sem rede nem banco (Padrão DMS §15.6). O GoGeM conta ao Regem, só
 * em fatos, que um totem parou de dar sinal; quem escreve a frase, escolhe a hora e pergunta ao dono
 * é o Regem. Nasce desligado (`AVISOS_AO_MISTER=1` na API) e só vale para a loja cujo presidente
 * deixou ligada a permissão `mister.propostas.enviar`, opcional, no "Conectar pelo Regem".
 */

/** A permissão opcional do clique. Sem ela na resposta, nada sai. */
export const PERMISSAO_DO_MISTER = 'mister.propostas.enviar';

/** A chave do produto, lida só aqui. Desligada, o clique é o de sempre e a rotina nem começa. */
export function avisosAoMisterLigados(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return ['1', 'true', 'sim'].includes(
    (env.AVISOS_AO_MISTER ?? '').trim().toLowerCase(),
  );
}

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

/** Calado por mais que isto: parado. O painel já mostra "Offline" antes, aos 2 minutos. */
export const FOLGA_MS = 10 * MIN;
/** Enquanto dura, o mesmo aviso vai de novo a cada hora: só diz que ainda é assim. */
export const REPETIR_MS = HORA;
/** Calado há mais que isto foi guardado: não é mais uma parada. */
export const GUARDADO_MS = 7 * DIA;
/** Sem leitura nova nesse tempo, o aviso deixa de valer no Regem. */
export const VALE_MS = DIA;
/** O teto do Regem, por loja. */
export const ABERTAS_POR_LOJA = 20;

// ───────────────────────────── o que fica guardado ─────────────────────────────

export type MotivoDaParada =
  'permissao-retirada' | 'ligacao-invalida' | 'ligacao-suspensa';

export type LojaDoMister = {
  /** O código da empresa no Regem (`GET /integracao/loja`). */
  empresa?: string;
  /** O envio parou até um clique novo. */
  parado?: { motivo: MotivoDaParada; em: string };
  /** O Regem pediu para esperar, ou ainda não abriu a porta. */
  esperarAte?: string;
};

export type Aberta = {
  /** A loja do Regem em que o aviso foi aberto. */
  loja: string;
  desde: string;
  /** `null` = gravado ANTES de mandar: a resposta que se perde não esconde o que falta encerrar. */
  enviadaEm: string | null;
  /** O Regem recusou este aviso: o mesmo não vai de novo. */
  recusada?: true;
};

/** A chave `mister` da coluna `clique`. Só a rotina escreve nela, e ela não escreve em mais nada. */
export type EstadoDoMister = {
  lojas: Record<string, LojaDoMister>;
  abertas: Record<string, Aberta>;
};

const objeto = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const instante = (v: unknown): string | undefined =>
  typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : undefined;

/** O estado guardado na coluna `clique`, conferido. Torto ou ausente = vazio. */
export function lerEstadoDoMister(clique: unknown): EstadoDoMister {
  const m = objeto(objeto(clique).mister);
  const estado: EstadoDoMister = { lojas: {}, abertas: {} };
  for (const [id, bruto] of Object.entries(objeto(m.lojas))) {
    const l = objeto(bruto);
    const p = objeto(l.parado);
    const esperarAte = instante(l.esperarAte);
    const loja: LojaDoMister = {};
    if (typeof l.empresa === 'string') loja.empresa = l.empresa;
    if (typeof p.motivo === 'string') {
      loja.parado = {
        motivo: p.motivo as MotivoDaParada,
        em: instante(p.em) ?? '',
      };
    }
    if (esperarAte) loja.esperarAte = esperarAte;
    estado.lojas[id] = loja;
  }
  for (const [chave, bruto] of Object.entries(objeto(m.abertas))) {
    const a = objeto(bruto);
    const desde = instante(a.desde);
    if (typeof a.loja !== 'string' || !desde) continue;
    estado.abertas[chave] = {
      loja: a.loja,
      desde,
      enviadaEm: instante(a.enviadaEm) ?? null,
      ...(a.recusada === true ? { recusada: true as const } : {}),
    };
  }
  return estado;
}

export type SituacaoDosAvisosAoMister = 'ligados' | 'sem_permissao' | 'parados';

/** A linha da tela: a loja deu a permissão, e o envio está andando? */
export function situacaoDosAvisosAoMister(
  temPermissao: boolean,
  loja: LojaDoMister | undefined,
): SituacaoDosAvisosAoMister {
  if (!temPermissao || loja?.parado?.motivo === 'permissao-retirada') {
    return 'sem_permissao';
  }
  return loja?.parado ? 'parados' : 'ligados';
}

// ───────────────────────────── o que fazer nesta volta ─────────────────────────────

export type Totem = {
  id: string;
  nome: string;
  ultimoSinal: Date | null;
  /** Pareado, em uso, não é o de revisão e vende para a loja do clique. */
  conta: boolean;
};

export type Passo =
  | { faz: 'mandar'; chave: string; loja: string; nome: string; desde: string }
  | {
      faz: 'encerrar';
      chave: string;
      loja: string;
      motivo: 'resolvido' | 'cancelado';
    }
  | { faz: 'esquecer'; chave: string; loja: string };

/** A loja entra na chave: o Regem recusa a mesma chave vinda de outra loja. */
export const chaveDoTotem = (loja: string, id: string): string =>
  `gogem/totem/${loja}/${id}`;

/** Dá para falar com o Regem por esta loja agora? `nunca` = sem a ligação ou sem a permissão. */
export type ComoFalar = 'sim' | 'espere' | 'nunca';

/** O totem agora: com sinal, parado, guardado (mais de 7 dias calado) ou fora da conta. */
export function situacaoDoTotem(
  t: Totem | undefined,
  agora: Date,
): 'com_sinal' | 'parado' | 'guardado' | 'nao_conta' {
  if (!t?.conta || !t.ultimoSinal) return 'nao_conta';
  const calado = agora.getTime() - t.ultimoSinal.getTime();
  if (calado <= FOLGA_MS) return 'com_sinal';
  return calado > GUARDADO_MS ? 'guardado' : 'parado';
}

/**
 * Os passos da volta: primeiro encerra o que acabou, depois manda o que começou e o que completou
 * uma hora. `loja` é a loja do Regem em uso (`null` = a integração está desligada: só se encerra).
 *
 * `ouvindoDesde`: a API que acabou de subir não ouviu ninguém enquanto esteve fora. Parada nova só
 * conta depois de ela ter escutado pelo tempo da folga.
 */
export function passosDaVolta(d: {
  estado: EstadoDoMister;
  totens: readonly Totem[];
  loja: string | null;
  falar: (loja: string) => ComoFalar;
  agora: Date;
  ouvindoDesde: Date;
}): Passo[] {
  const { estado, loja, falar, agora } = d;
  // Sem loja em uso não há chave: o que está aberto só se encerra.
  const totens = new Map(
    loja === null ? [] : d.totens.map((t) => [chaveDoTotem(loja, t.id), t]),
  );
  const passos: Passo[] = [];

  for (const [chave, a] of Object.entries(estado.abertas)) {
    const como = falar(a.loja);
    if (como === 'nunca') {
      passos.push({ faz: 'esquecer', chave, loja: a.loja });
      continue;
    }
    const situacao = situacaoDoTotem(totens.get(chave), agora);
    if (como === 'espere' || (situacao === 'parado' && a.loja === loja)) {
      continue;
    }
    const voltou = situacao === 'com_sinal' && a.loja === loja;
    passos.push({
      faz: 'encerrar',
      chave,
      loja: a.loja,
      motivo: voltou ? 'resolvido' : 'cancelado',
    });
  }

  if (loja === null || falar(loja) !== 'sim') return passos;
  const escutou = agora.getTime() - d.ouvindoDesde.getTime() >= FOLGA_MS;
  let quantas = Object.values(estado.abertas).filter(
    (a) => a.loja === loja,
  ).length;
  for (const [chave, t] of totens) {
    if (situacaoDoTotem(t, agora) !== 'parado' || !t.ultimoSinal) continue;
    const desde = t.ultimoSinal.toISOString();
    const a = estado.abertas[chave];

    if (a?.desde === desde) {
      const passou = a.enviadaEm
        ? agora.getTime() - Date.parse(a.enviadaEm)
        : Infinity;
      if (a.recusada || passou < REPETIR_MS) continue;
    } else if (!escutou) {
      continue;
    }
    if (!a && ++quantas > ABERTAS_POR_LOJA) continue;
    passos.push({ faz: 'mandar', chave, loja, nome: t.nome, desde });
  }
  return passos;
}

// ───────────────────────────── o corpo e a assinatura ─────────────────────────────

const LINK =
  /(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|br|co|io|app|me|ly|link|site|shop|online|xyz|info)(?:\/\S*)?\b/giu;
const EMAIL = /\S+@\S+/gu;
/** Oito algarismos ou mais, mesmo separados: telefone ou documento, nunca nome de totem. */
const NUMERO_COMPRIDO = /[+(]{0,2}\d(?:[\s().-]{0,2}\d){7,}/gu;
const LETRAS_DO_NOME = 60;

/** O nome que a loja deu ao totem, sem o que o Regem não recebe (link, telefone, e-mail, aspas). */
export function nomeDoTotem(nome: string): string {
  const limpo = semEscondidos(nome)
    .replace(EMAIL, ' ')
    .replace(LINK, ' ')
    .replace(NUMERO_COMPRIDO, ' ')
    .replace(/["“”«»<>{}[\]|\\*_~`]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return [...limpo].slice(0, LETRAS_DO_NOME).join('').trim() || 'Totem';
}

/** O totem parado, só em fatos. Quem manda confere com `problemaDaProposta` antes. */
export function propostaDoTotemParado(d: {
  numero: string;
  chave: string;
  empresa: string;
  loja: string;
  nome: string;
  desde: string;
  agora: Date;
}): Proposta {
  const lido_em = d.agora.toISOString();
  const fonte = 'sinal_do_totem';
  return {
    numero: d.numero,
    chave: d.chave,
    tipo: 'totem.parado',
    versao_do_tipo: 1,
    origem: { produto: 'gogem', regra: 'totem_sem_sinal_ha_10_minutos' },
    empresa: d.empresa,
    loja: d.loja,
    fatos: [
      { fato: 'aparelho_nome', valor: nomeDoTotem(d.nome), lido_em, fonte },
      { fato: 'desde', valor: d.desde, lido_em, fonte },
      { fato: 'motivo', valor: 'sem_sinal', lido_em, fonte },
    ],
    opcoes: [
      {
        id: 'manutencao',
        recomendada: true,
        efeito: 'pedir_manutencao',
        nivel: 'toque',
      },
      { id: 'deixar', efeito: 'nenhum', nivel: 'propor' },
    ],
    se_ninguem_decidir: 'continua_parado',
    urgencia_sugerida: 'hoje',
    vence_em: new Date(d.agora.getTime() + VALE_MS).toISOString(),
  };
}

const FORMA_DA_LIGACAO = /^dms_lg_regem_([A-Za-z0-9_-]{43})_[A-Za-z0-9_-]{6}$/;

/** Os cabeçalhos da assinatura (§9), com o segredo da própria ligação, sobre o texto que vai. */
export function assinarEnvio(
  ligacao: string,
  numero: string,
  corpo: string,
  agora: Date,
): CabecalhosAviso {
  const m = FORMA_DA_LIGACAO.exec(ligacao);
  if (!m) throw new TypeError('A ligação não tem a forma da do Regem.');
  const segredo = `whsec_${Buffer.from(m[1], 'base64url').toString('base64')}`;
  return cabecalhosAviso(segredo, numero, corpo, agora);
}

// ───────────────────────────── a resposta do Regem ─────────────────────────────

export type Desfecho =
  | { tipo: 'ok'; corpo: Record<string, unknown> }
  /** O token não serviu: outro token e outra assinatura, uma vez. */
  | { tipo: 'token'; detalhe: string }
  /** Para até um clique novo. */
  | { tipo: 'parar'; motivo: MotivoDaParada; detalhe: string }
  /** `reler`: os códigos guardados não são os desta ligação. */
  | { tipo: 'esperar'; ate: string; detalhe: string; reler?: boolean }
  /** O mesmo corpo não vai de novo. */
  | { tipo: 'nao_repetir'; detalhe: string }
  /** Não se sabe se entrou: a próxima volta repete, com a mesma chave. */
  | { tipo: 'sem_resposta'; detalhe: string };

const PARADAS: Readonly<Record<string, MotivoDaParada>> = {
  '401 ligacao-invalida': 'ligacao-invalida',
  '403 permissao-retirada': 'permissao-retirada',
  '403 ligacao-suspensa': 'ligacao-suspensa',
};

/** O `Retry-After` (segundos ou data), entre 1 segundo e 1 dia; sem ele, 1 minuto. */
function esperaPedida(retryAfter: string | null, agora: Date): number {
  const v = (retryAfter ?? '').trim();
  const ms = /^\d+$/.test(v)
    ? Number(v) * 1000
    : Date.parse(v) - agora.getTime();
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 1000), DIA) : MIN;
}

/** O que fazer com cada resposta da porta. Só o `detail` do problema segue para o log. */
export function lerResposta(
  r: { status: number; corpo: unknown; retryAfter: string | null },
  agora: Date,
): Desfecho {
  const c = objeto(r.corpo);
  if (r.status >= 200 && r.status < 300) return { tipo: 'ok', corpo: c };
  const nome =
    typeof c.type === 'string' ? (c.type.split('/').pop() ?? '') : '';
  const frase = typeof c.detail === 'string' ? c.detail.slice(0, 300) : '';
  const detalhe = [`${r.status} ${nome}`.trim(), frase]
    .filter(Boolean)
    .join(': ');
  const esperar = (ms: number, reler = false): Desfecho => ({
    tipo: 'esperar',
    ate: new Date(agora.getTime() + ms).toISOString(),
    detalhe,
    reler,
  });

  const motivo = PARADAS[`${r.status} ${nome}`];
  if (motivo) return { tipo: 'parar', motivo, detalhe };
  if (r.status === 401) return { tipo: 'token', detalhe };
  // Sem o nome do problema, a porta ainda não abriu; com ele, os códigos é que não são os de lá.
  if (r.status === 404) return esperar(DIA, nome === 'nao-encontrado');
  if (r.status === 429 || r.status === 503) {
    return esperar(esperaPedida(r.retryAfter, agora));
  }
  // 403 sem o nome do problema foi barrado no caminho, e não pelo Regem: mais tarde.
  if (r.status === 403 && !nome) return esperar(HORA);
  if (r.status >= 400 && r.status < 500)
    return { tipo: 'nao_repetir', detalhe };
  return { tipo: 'sem_resposta', detalhe };
}
