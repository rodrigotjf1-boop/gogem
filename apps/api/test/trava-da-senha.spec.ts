import { UnauthorizedException } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import type { Usuario } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../src/auth/auth.service';
import {
  minutosQueFaltam,
  recusaDoConsoleTravado,
  REGUA_DA_ENTRADA,
} from '../src/common/trava-da-senha';
import type { PrismaService } from '../src/prisma/prisma.service';
import { travaFalsa } from './trava-falsa';

/**
 * A TRAVA POR CONTA no login da loja (AG0, A21): 10 senhas erradas seguidas travam a conta por 15
 * minutos, contadas na conta (não no endereço). Com a tabela em memória (`trava-falsa.ts`); o SQL
 * de verdade, a corrida e a contraprova do contador ingênuo estão em `trava-da-senha.pg.spec.ts`.
 */

let hashA = '';
let hashB = '';
beforeAll(async () => {
  hashA = await bcrypt.hash('senha-da-A', 4);
  hashB = await bcrypt.hash('senha-da-B', 4);
});

/** Uma conta que conta quantas vezes a senha dela foi CONFERIDA (lida para o bcrypt). */
function conta(id: string, tenantId: string, hash: () => string) {
  const c = {
    id,
    tenantId,
    nome: id,
    email: 'chef@rede.com',
    papel: 'gerente',
    unidadeId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    conferida: 0,
  } as unknown as Usuario & { conferida: number };
  Object.defineProperty(c, 'senhaHash', {
    get() {
      c.conferida++;
      return hash();
    },
  });
  return c;
}

function montar(contas: Usuario[]) {
  let agora = Date.parse('2026-12-16T12:00:00Z');
  const trava = travaFalsa(() => agora);
  const prisma = {
    usuario: { findMany: vi.fn().mockResolvedValue(contas) },
    $queryRaw: trava.$queryRaw,
    $executeRaw: trava.$executeRaw,
  };
  const jwt = { sign: vi.fn().mockReturnValue('tok.jwt') };
  const service = new AuthService(
    prisma as unknown as PrismaService,
    jwt as unknown as JwtService,
  );
  const entrar = (senha: string) =>
    service.login({ email: 'chef@rede.com', senha });
  const passar = (min: number) => {
    agora += min * 60_000;
  };
  return { service, trava, jwt, entrar, passar };
}

async function errar(entrar: (s: string) => Promise<unknown>, n: number) {
  for (let i = 0; i < n; i++) {
    await expect(entrar(`errada-${i}`)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  }
}

describe('Login da loja — a trava por conta (AG0, A21)', () => {
  it('a régua da família: 10 erradas seguidas, 15 minutos, sem janela', () => {
    expect(REGUA_DA_ENTRADA).toEqual({
      erros: 10,
      minutos: 15,
      janelaMin: null,
    });
  });

  it('10 erradas travam: a senha CERTA é recusada (genérica) e nem chega a ser conferida', async () => {
    const a = conta('u-A', 't-A', () => hashA);
    const h = montar([a]);
    await errar(h.entrar, 10);
    expect(h.trava.linha('entrada', 'u-A')?.travadaAte).toBeInstanceOf(Date);
    const conferidasAntes = (a as any).conferida;
    await expect(h.entrar('senha-da-A')).rejects.toThrow(
      'Credenciais inválidas.',
    );
    expect((a as any).conferida).toBe(conferidasAntes);
    expect(h.jwt.sign).not.toHaveBeenCalled();
  });

  it('9 erradas não travam; o acerto ZERA a conta (a linha sai)', async () => {
    const h = montar([conta('u-A', 't-A', () => hashA)]);
    await errar(h.entrar, 9);
    expect(h.trava.linha('entrada', 'u-A')?.erros).toBe(9);
    await expect(h.entrar('senha-da-A')).resolves.toMatchObject({
      access_token: 'tok.jwt',
    });
    expect(h.trava.linha('entrada', 'u-A')).toBeUndefined();
    await errar(h.entrar, 9);
    await expect(h.entrar('senha-da-A')).resolves.toBeTruthy();
  });

  it('a trava passa sozinha em 15 minutos; sem acerto, a próxima errada trava de novo', async () => {
    const h = montar([conta('u-A', 't-A', () => hashA)]);
    await errar(h.entrar, 10);
    h.passar(14);
    await expect(h.entrar('senha-da-A')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    h.passar(2);
    await errar(h.entrar, 1);
    await expect(h.entrar('senha-da-A')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    h.passar(16);
    await expect(h.entrar('senha-da-A')).resolves.toBeTruthy();
  });

  it('e-mail sem conta não cria linha (quem inventa e-mails não enche a tabela)', async () => {
    const h = montar([]);
    await errar(h.entrar, 3);
    expect(h.trava.linhas.size).toBe(0);
  });

  it('mesmo e-mail em duas lojas: entrar na A muitas vezes não conta como errada na B', async () => {
    const b = conta('u-B', 't-B', () => hashB);
    const a = conta('u-A', 't-A', () => hashA);
    // A B vem primeiro: a senha da A é conferida (e erra) nela antes de acertar na A.
    const h = montar([b, a]);
    for (let i = 0; i < 15; i++) {
      await expect(h.entrar('senha-da-A')).resolves.toBeTruthy();
    }
    expect(h.trava.linha('entrada', 'u-B')?.erros ?? 0).toBe(0);
    await expect(h.entrar('senha-da-B')).resolves.toBeTruthy();
  });

  it('quem cadastra uma loja com o e-mail da vítima NÃO zera a contagem dela entrando na própria conta', async () => {
    const vitima = conta('u-V', 't-V', () => hashB);
    const atacante = conta('u-X', 't-X', () => hashA);
    const h = montar([vitima, atacante]);
    // 9 palpites, a entrada na própria conta, mais palpites: a conta da vítima segue contando.
    await errar(h.entrar, 9);
    await expect(h.entrar('senha-da-A')).resolves.toBeTruthy();
    await errar(h.entrar, 1);
    expect(h.trava.linha('entrada', 'u-V')?.travadaAte).toBeInstanceOf(Date);
    // Travada: nem a senha certa da vítima entra.
    await expect(h.entrar('senha-da-B')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

describe('A recusa do console travado (no passo do código)', () => {
  it('423 com o código próprio e o prazo', () => {
    const ate = new Date(Date.now() + 7 * 60_000 + 1000);
    const e = recusaDoConsoleTravado(ate);
    expect(e.getStatus()).toBe(423);
    expect(e.getResponse()).toMatchObject({
      code: 'SENHA_TRAVADA',
      details: { ate: ate.toISOString() },
    });
    expect(String((e.getResponse() as any).message)).toContain('8 minutos');
  });

  it('os minutos que faltam: no mínimo 1', () => {
    expect(minutosQueFaltam(new Date(Date.now() - 1000))).toBe(1);
    expect(minutosQueFaltam(new Date(Date.now() + 61_000))).toBe(2);
  });
});
