import type {
  RegemGrupo,
  RegemOpcao,
  RegemProduto,
} from './regem-catalog.client';
import { reaisToCentavos } from './reais-to-centavos';

/**
 * O vínculo do cadastro do GoGeM com o do Regem (`externalRefs`) e a leitura de cada campo do
 * catálogo dele. Só funções puras: quem grava são o `RegemImportService` e o espelho das etapas.
 */

/** Uma referência de de-para PDV persistida no Json (§4). */
export interface ExternalRef {
  sistema: string;
  codigo_pdv: string;
  loja?: string;
  /** Id do produto no Regem (só no ref `regem` de produto). */
  regem_id?: string;
  [k: string]: unknown;
}

/** Canais do Regem que representam o totem/GoGeM (pausa reflete no GoGeM). */
const CANAIS_GOGEM = ['gogem', 'totem'];

/**
 * Disponibilidade do produto no GoGeM a partir do estado do Regem (Fase 4,
 * Regem→GoGeM): indisponível se inativo, fora do cardápio, esgotado (estoque)
 * ou com o canal do totem pausado. Pausar no Regem some do totem no próximo sync.
 */
export function disponivelNoGogem(rp: RegemProduto): boolean {
  if (rp.ativo === false) return false;
  if (!rp.disponivelCardapio) return false;
  if (rp.pausadoEstoque === true) return false;
  const canais = Array.isArray(rp.canaisPausados)
    ? rp.canaisPausados.map((c) => String(c).toLowerCase())
    : [];
  if (canais.some((c) => CANAIS_GOGEM.includes(c))) return false;
  return true;
}

/**
 * Disponibilidade da opção pelo Regem: `false` quando ele a diz fora de venda,
 * `true` quando a diz à venda, `null` quando não diz (Regem anterior a 09/12/2026 —
 * quem chama não muda nada).
 */
export function disponivelDaOpcao(ro: RegemOpcao): boolean | null {
  return typeof ro.disponivel === 'boolean' ? ro.disponivel : null;
}

/**
 * O preço da opção pelo Regem, em centavos. Sem preço lá (`null`) é zero, como na conta da venda
 * dele; `null` aqui é "não diz" — o campo não veio, ou veio o que não é número — e nada muda: virar
 * zero venderia o adicional de graça.
 */
export function precoDaOpcao(ro: RegemOpcao): number | null {
  const bruto: unknown = ro.precoDelta;
  if (bruto === undefined) return null;
  if (bruto === null) return 0;
  return Number.isFinite(parseFloat(String(bruto)))
    ? reaisToCentavos(ro.precoDelta)
    : null;
}

/**
 * A etapa deixa escolher a mesma opção mais de uma vez? `null` quando o Regem não diz a regra
 * (anterior a 27/12/2026 — quem chama não muda nada).
 */
export function repeteNoRegem(rg: RegemGrupo): boolean | null {
  const regra = (rg.regra ?? '').trim();
  return regra ? regra === 'varias_com_repeticao' : null;
}

/** Normaliza um nome para casamento: trim + lower-case. */
export function normalizar(nome: string): string {
  return (nome ?? '').trim().toLowerCase();
}

/**
 * URL de imagem só se for ABSOLUTA (http/https) — o GoGeM serve a foto direto
 * dessa URL (Supabase público do Regem). Refs relativas/vazias viram null para
 * não gravar caminho quebrado.
 */
export function urlPublicaOuNull(
  raw: string | null | undefined,
): string | null {
  const s = (raw ?? '').trim();
  return /^https?:\/\//i.test(s) ? s : null;
}

/**
 * O vínculo regem do produto (código PDV + id no Regem, quando já gravado), ou
 * null se o produto não tem ref regem com código.
 */
export function refDoRegem(
  raw: unknown,
): { codigo: string; regemId: string | null } | null {
  const ref = lerRefs(raw).find((r) => r.sistema === 'regem' && r.codigo_pdv);
  const codigo = ref ? ref.codigo_pdv.trim() : '';
  if (!ref || !codigo) return null;
  const id = typeof ref.regem_id === 'string' ? ref.regem_id.trim() : '';
  return { codigo, regemId: id || null };
}

/** Id do produto (ou da opção) no catálogo do Regem (null se o Regem não mandou). */
export function idDoRegem(rp: { id?: string | null }): string | null {
  const id = typeof rp.id === 'string' ? rp.id.trim() : '';
  return id || null;
}

/**
 * Acha no catálogo do Regem o par de um vínculo: pelo id quando o vínculo o tem
 * (acompanha a troca de código; id que sumiu = sem par), senão pelo código. Se o
 * catálogo veio SEM nenhum id (Regem antigo), o vínculo com id cai para o código.
 */
export function casarNoRegem<T>(
  ref: { codigo: string; regemId: string | null },
  porId: Map<string, T>,
  porCodigo: Map<string, T>,
): T | undefined {
  if (ref.regemId && porId.size > 0) return porId.get(ref.regemId);
  return porCodigo.get(ref.codigo);
}

/** Lê o Json de `externalRefs` como array de refs (defensivo). */
export function lerRefs(raw: unknown): ExternalRef[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is ExternalRef =>
      !!r &&
      typeof r === 'object' &&
      typeof (r as Record<string, unknown>).sistema === 'string' &&
      typeof (r as Record<string, unknown>).codigo_pdv === 'string',
  );
}

/**
 * Garante um único ref regem com o `codigo_pdv` (e o `regem_id`, quando
 * conhecido) informados, preservando os refs de outros sistemas (não duplica;
 * não clobbera não-regem).
 */
export function comRefDoRegem(
  existing: ExternalRef[],
  codigoPdv: string,
  regemId: string | null,
): ExternalRef[] {
  const naoRegem = existing.filter((r) => r.sistema !== 'regem');
  const ref: ExternalRef = { sistema: 'regem', codigo_pdv: codigoPdv };
  if (regemId) ref.regem_id = regemId;
  return [...naoRegem, ref];
}
