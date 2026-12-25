import { pbkdf2, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

const derivar = promisify(pbkdf2);

/** O que o totem recebe para conferir a senha sem internet. */
export interface ResumoDaSenha {
  /** base64 */
  sal: string;
  iteracoes: number;
  /** base64 do PBKDF2-HMAC-SHA256 (32 bytes) */
  resumo: string;
}

/**
 * Poucas, porque quem confere é o totem (a placa é de 32 bits e lenta). Mais iterações não salvariam
 * uma senha de 6 números de quem tivesse o resumo na mão: o que a protege é o resumo só ir ao totem
 * da loja e o totem travar depois de alguns erros. O número viaja junto, então mudar aqui não pede app novo.
 */
const ITERACOES = 2_000;

/** A senha é daquelas que se tenta primeiro: sequência (123456, 890123) ou repetição (111111, 121212). */
export function senhaFacil(senha: string): boolean {
  const d = [...senha].map(Number);
  const anda = (passo: number) =>
    d.every((n, i) => i === 0 || (n - d[i - 1] + 10) % 10 === passo);
  const repete = [1, 2, 3].some(
    (t) => senha === senha.slice(0, t).repeat(senha.length / t),
  );
  return anda(1) || anda(9) || repete;
}

/** O resumo da senha, com sal novo a cada vez. */
export async function resumirSenha(
  senha: string,
  sal: Buffer = randomBytes(16),
): Promise<ResumoDaSenha> {
  const resumo = await derivar(senha, sal, ITERACOES, 32, 'sha256');
  return {
    sal: sal.toString('base64'),
    iteracoes: ITERACOES,
    resumo: resumo.toString('base64'),
  };
}
