import { timingSafeEqual } from 'node:crypto';

/**
 * Pareamento do REVISOR da Google Play (ERR-058).
 *
 * O totem só funciona pareado, e o código normal vale 15 min e uma vez: o revisor do Google,
 * que testa dias depois e às vezes em mais de um aparelho, não teria como entrar. A Play
 * exige o acesso completo ("Detalhes do login") — então existe UM código fixo, ligado pela
 * variável `PLAY_REVISAO_TOTEM` da API, que pareia sempre o MESMO totem de uma loja de
 * demonstração.
 *
 * Travas:
 * - desligado sem a variável (ou com ela malformada);
 * - o totem alvo tem de se chamar exatamente {@link NOME_DO_TOTEM_DE_REVISAO} na Frota — uma
 *   variável com o id errado nunca toma o totem de uma loja de verdade;
 * - a comparação do código é em tempo constante e a porta pública segue com o limite de
 *   10 tentativas por minuto;
 * - parear de novo troca o token: o aparelho anterior da revisão volta ao pareamento.
 */

/** O nome que o totem da revisão tem na Frota. É a marca de que ele não é de uma loja. */
export const NOME_DO_TOTEM_DE_REVISAO = 'Revisão Google Play';

export interface RevisaoDaPlay {
  codigo: string;
  dispositivoId: string;
}

const FORMATO =
  /^(\d{6}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Lê `PLAY_REVISAO_TOTEM` ("<6 dígitos>:<id do totem>"). Vazia ou malformada = desligado. */
export function lerRevisaoDaPlay(
  valor: string | undefined,
): RevisaoDaPlay | null {
  const m = FORMATO.exec((valor ?? '').trim());
  if (!m) return null;
  return { codigo: m[1], dispositivoId: m[2].toLowerCase() };
}

/** O código digitado é o da revisão? Tempo constante; desligado = nunca. */
export function ehCodigoDeRevisao(
  codigo: string,
  revisao: RevisaoDaPlay | null,
): boolean {
  if (!revisao) return false;
  const a = Buffer.from(String(codigo ?? ''));
  const b = Buffer.from(revisao.codigo);
  return a.length === b.length && timingSafeEqual(a, b);
}
