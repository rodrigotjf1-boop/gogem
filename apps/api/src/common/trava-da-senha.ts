import { HttpException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';

// A TRAVA POR CONTA DAS SENHAS (AG0 do plano de agentes da DMS, A21 e A22). O limite por endereço de
// quem chama (o `@Throttle`) não segura quem troca de endereço: cada conta conta as próprias senhas
// erradas e trava por um prazo, que passa sozinho. Vale em TODA porta que confere senha — a regra é
// uma só, aqui (a mesma do Regem e do RegemCast, para a família DMS ter uma régua só):
//
//  • a tentativa é RESERVADA antes de conferir a senha, na MESMA instrução que confere o teto: vinte
//    pedidos ao mesmo tempo numa conta a uma errada do teto conferem UMA senha — a reserva que chega
//    ao teto já fecha a porta para as outras enquanto confere;
//  • o acerto zera a conta; a errada fica contada (a reserva já é o erro);
//  • travada, a porta recusa SEM conferir a senha — quem acertasse durante a trava não ficaria
//    sabendo — e quem chama gasta o tempo de uma conferência (`gastarTempoDeSenha`), para a resposta
//    não denunciar a trava pelo relógio.
//
// A chave é o id de uma conta que EXISTE: quem digita e-mails inventados não cria linha.

export type PortaDaSenha = 'entrada' | 'console' | 'confirmacao';

export interface ReguaDaTrava {
  /** Quantas senhas erradas (seguidas) travam. */
  erros: number;
  /** Quanto tempo a porta fica travada. */
  minutos: number;
  /** Com janela: a conta recomeça quando a última errada passou disto. Sem janela (`null`): só o acerto zera. */
  janelaMin: number | null;
}

/**
 * A senha que ABRE a conta (o login da loja): 10 erradas seguidas travam 15 minutos. Passado o
 * prazo, sem acerto no meio, cada nova errada trava outros 15 (a conta não recomeça sozinha).
 */
export const REGUA_DA_ENTRADA: Readonly<ReguaDaTrava> = Object.freeze({
  erros: 10,
  minutos: 15,
  janelaMin: null,
});

/** O Console da Distribuição: a senha e o código do app autenticador no mesmo contador. */
export const REGUA_DO_CONSOLE: Readonly<ReguaDaTrava> = Object.freeze({
  erros: 5,
  minutos: 15,
  janelaMin: null,
});

/**
 * A senha conferida DENTRO de uma sessão (trocar a própria senha, a senha do gerente que libera
 * algo), contada em quem pede: 5 erradas em 15 minutos travam 15 minutos. Nenhuma porta do GoGeM
 * confere senha dentro da sessão hoje; a régua da família fica aqui para a primeira que vier.
 */
export const REGUA_DA_CONFIRMACAO: Readonly<ReguaDaTrava> = Object.freeze({
  erros: 5,
  minutos: 15,
  janelaMin: 15,
});

/** A vez de conferir uma senha: reservada (com quantas erradas a conta terá se esta errar) ou recusada pela trava. */
export type VezDaSenha =
  | { reservou: true; erros: number; travou: boolean }
  | { reservou: false; travadaAte: Date | null };

/** O que a trava usa do banco: as consultas cruas do Prisma (o `PrismaService` ou a transação). */
export type BancoDaTrava = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;

/**
 * Reserva a tentativa de conferir uma senha nesta porta e conta. UMA instrução: soma a errada
 * (provisória), confere o teto e, no teto, já fecha a porta — tudo só se ela não estiver travada.
 * Sem linha de volta = travada (nada foi reservado).
 */
export async function reservarTentativa(
  db: BancoDaTrava,
  porta: PortaDaSenha,
  chave: string,
  regua: Readonly<ReguaDaTrava>,
): Promise<VezDaSenha> {
  for (let volta = 0; volta < 2; volta++) {
    const reservada = await db.$queryRaw<{ erros: number }[]>`
      insert into "senha_tentativas" as t ("porta", "chave", "erros", "ultimoErroEm", "travadaAte")
      values (${porta}, ${chave}, 1, now(),
              case when 1 >= ${regua.erros}::int then now() + make_interval(mins => ${regua.minutos}::int) end)
      on conflict ("porta", "chave") do update
         set "erros" = case when ${regua.janelaMin}::int is not null
                                 and t."ultimoErroEm" < now() - make_interval(mins => ${regua.janelaMin}::int)
                            then 1 else t."erros" + 1 end,
             "ultimoErroEm" = now(),
             "travadaAte" = case when (case when ${regua.janelaMin}::int is not null
                                                 and t."ultimoErroEm" < now() - make_interval(mins => ${regua.janelaMin}::int)
                                            then 1 else t."erros" + 1 end) >= ${regua.erros}::int
                                 then now() + make_interval(mins => ${regua.minutos}::int) end
       where t."travadaAte" is null or t."travadaAte" <= now()
      returning "erros"`;
    if (reservada[0]) {
      const erros = Number(reservada[0].erros);
      return { reservou: true, erros, travou: erros >= regua.erros };
    }
    // Travada: lê até quando, só para dizer o prazo a quem já passou da senha (a decisão já foi
    // tomada na instrução de cima).
    const t = await db.$queryRaw<{ travadaAte: Date | null }[]>`
      select "travadaAte" from "senha_tentativas" where "porta" = ${porta} and "chave" = ${chave}`;
    if (t[0]) {
      return {
        reservou: false,
        travadaAte: t[0].travadaAte ? new Date(t[0].travadaAte) : null,
      };
    }
    // A linha sumiu entre as duas instruções: só o ACERTO a apaga, então a conta não está mais
    // travada — reserva de novo (a errada desta vez também conta).
  }
  // Duas vezes travada e apagada no meio: a conta acertou duas vezes neste instante — esta segue
  // como a primeira da conta.
  return { reservou: true, erros: 0, travou: false };
}

/** O acerto: a conta zera e a trava sai. */
export async function zerarTentativas(
  db: BancoDaTrava,
  porta: PortaDaSenha,
  chave: string,
): Promise<void> {
  await db.$executeRaw`
    delete from "senha_tentativas" where "porta" = ${porta} and "chave" = ${chave}`;
}

/**
 * A vez reservada que NÃO foi uma errada: a senha certa num passo que ainda não abre a sessão (o
 * console pede, depois dela, o código do app ou o cadastro dele), ou a conta que não era a do acerto
 * no login com o mesmo e-mail em várias lojas. NÃO zera: zerar ali deixaria quem sabe a senha
 * tentar códigos sem fim (senha → zera → código errado → senha → zera…). Só devolve se ninguém
 * reservou depois (o mesmo número de erradas); a trava que esta vez armou sai junto — antes dela a
 * conta não estava travada, senão não haveria vez.
 */
export async function devolverTentativa(
  db: BancoDaTrava,
  porta: PortaDaSenha,
  chave: string,
  vez: VezDaSenha,
): Promise<void> {
  if (!vez.reservou || vez.erros <= 0) return;
  await db.$executeRaw`
    update "senha_tentativas" set "erros" = "erros" - 1, "travadaAte" = null
     where "porta" = ${porta} and "chave" = ${chave} and "erros" = ${vez.erros}::int`;
}

// O mesmo custo das senhas guardadas (bcrypt 10, `auth.service.ts` e o seed da organização):
// conferir contra ele gasta o tempo de uma conferência de verdade.
let resumoQueNuncaConfere: Promise<string> | null = null;
const resumoFalso = (): Promise<string> =>
  (resumoQueNuncaConfere ??= bcrypt.hash(
    randomBytes(24).toString('base64'),
    10,
  ));

/** Gasta o tempo de conferir uma senha, sem conferir nada: a conta que não existe e a travada respondem no tempo da errada. */
export async function gastarTempoDeSenha(senha: unknown): Promise<void> {
  await bcrypt.compare(
    typeof senha === 'string' ? senha : '',
    await resumoFalso(),
  );
}

/** Os minutos que faltam da trava (no mínimo 1), pelo instante gravado. */
export function minutosQueFaltam(
  travadaAte: Date | null,
  agora = Date.now(),
): number {
  if (!travadaAte) return REGUA_DO_CONSOLE.minutos;
  return Math.max(1, Math.ceil((travadaAte.getTime() - agora) / 60_000));
}

/**
 * O console travado, no passo do código do app (quem chegou nele já provou a senha, então pode saber
 * do prazo): 423 com o código próprio — nem 429 (a tela lê como "chamadas demais") nem 401 (a tela lê
 * como sessão vencida). Na entrada com e-mail e senha, a recusa é a genérica de sempre.
 */
export function recusaDoConsoleTravado(travadaAte: Date | null): HttpException {
  const min = minutosQueFaltam(travadaAte);
  return new HttpException(
    {
      statusCode: 423,
      code: 'SENHA_TRAVADA',
      message: `Muitas tentativas erradas: a entrada no console fica travada por ${min} ${min === 1 ? 'minuto' : 'minutos'}.`,
      details: { ate: travadaAte ? travadaAte.toISOString() : null },
    },
    423,
  );
}
