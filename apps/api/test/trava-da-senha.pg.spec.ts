import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthService } from '../src/auth/auth.service';
import {
  devolverTentativa,
  REGUA_DA_CONFIRMACAO,
  REGUA_DA_ENTRADA,
  REGUA_DO_CONSOLE,
  reservarTentativa,
  zerarTentativas,
} from '../src/common/trava-da-senha';
import { OrgAuthService } from '../src/org-auth/org-auth.service';
import { OrgJwtStrategy } from '../src/org-auth/org-jwt.strategy';
import { codigoAgora, verificarTotp } from '../src/org-auth/totp';
import { PrismaService } from '../src/prisma/prisma.service';
import { TenantContext } from '../src/tenant/tenant-context';

/**
 * A TRAVA POR CONTA (AG0, A21 e A22) contra um Postgres DE VERDADE (opt-in): a migration roda de
 * novo sem erro; a reserva confere o teto na mesma instrução (a corrida de 20 e a contraprova do
 * contador ingênuo); o login da loja e o Console da Distribuição com o banco real. Rodar num banco
 * DESCARTÁVEL já migrado (`prisma migrate deploy`):
 *   TRAVA_PG_URL=postgresql://…/banco_descartavel?schema=public npx vitest run test/trava-da-senha.pg.spec.ts
 * Apaga as linhas da trava e da trilha do console, os usuários "trava-…" e os tenants "trava-…" desse banco.
 */
const URL = process.env.TRAVA_PG_URL;
const SQL = readFileSync(
  join(
    __dirname,
    '..',
    'prisma',
    'migrations',
    '20261216000000_trava_da_senha',
    'migration.sql',
  ),
  'utf8',
);
/** Os comandos da migration, um por vez (o Prisma não manda vários num comando preparado). */
const comandos = SQL.split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n')
  .split(/;\s*\n/)
  .map((c) => c.trim())
  .filter(Boolean);

describe.skipIf(!URL)('trava por conta das senhas — Postgres real', () => {
  let prisma: PrismaService;
  let jwt: JwtService;
  const sistema = <T>(fn: () => Promise<T>) =>
    TenantContext.runAsSystem(async () => {
      const r = await fn();
      return r;
    });

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prisma = new PrismaService();
    await prisma.$connect();
    jwt = new JwtService({
      secret: 'segredo-pg',
      signOptions: { expiresIn: '12h' },
    });
    await prisma.$executeRawUnsafe('delete from "senha_tentativas"');
    await prisma.$executeRawUnsafe('delete from "org_auditorias"');
    await prisma.orgUsuario.deleteMany({
      where: { email: { startsWith: 'trava-' } },
    });
    await sistema(async () => {
      const velhos = await prisma.tenant.findMany({
        where: { nome: { startsWith: 'trava-' } },
        select: { id: true },
      });
      const tids = velhos.map((t) => t.id);
      await prisma.usuario.deleteMany({ where: { tenantId: { in: tids } } });
      await prisma.tenant.deleteMany({ where: { id: { in: tids } } });
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('a migration roda de novo sem erro (o container a aplica a cada subida)', async () => {
    expect(comandos.length).toBeGreaterThanOrEqual(7);
    for (const c of comandos) await prisma.$executeRawUnsafe(c);
    const cols = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
      `select column_name from information_schema.columns
        where table_name = 'org_usuarios' and column_name in ('totpSecret', 'totpAtivo')`,
    );
    expect(cols).toHaveLength(2);
  });

  it('as regras da tabela: só as portas conhecidas, erros nunca negativos', async () => {
    await expect(
      prisma.$executeRawUnsafe(
        `insert into "senha_tentativas" ("porta", "chave") values ('outra', 'x')`,
      ),
    ).rejects.toThrow();
    await expect(
      prisma.$executeRawUnsafe(
        `insert into "senha_tentativas" ("porta", "chave", "erros") values ('entrada', 'x', -1)`,
      ),
    ).rejects.toThrow();
  });

  describe('a reserva', () => {
    it('a 10ª errada fecha a porta por 15 minutos e a 11ª não reserva', async () => {
      const chave = 'trava-r1';
      for (let i = 1; i <= 9; i++) {
        const v = await reservarTentativa(
          prisma,
          'entrada',
          chave,
          REGUA_DA_ENTRADA,
        );
        expect(v).toEqual({ reservou: true, erros: i, travou: false });
      }
      const decima = await reservarTentativa(
        prisma,
        'entrada',
        chave,
        REGUA_DA_ENTRADA,
      );
      expect(decima).toEqual({ reservou: true, erros: 10, travou: true });
      const depois = await reservarTentativa(
        prisma,
        'entrada',
        chave,
        REGUA_DA_ENTRADA,
      );
      expect(depois.reservou).toBe(false);
      if (!depois.reservou) {
        const min = (depois.travadaAte!.getTime() - Date.now()) / 60_000;
        expect(min).toBeGreaterThan(14);
        expect(min).toBeLessThanOrEqual(15);
      }
      await zerarTentativas(prisma, 'entrada', chave);
    });

    it('A CORRIDA: 20 tentativas ao mesmo tempo numa conta com 9 erradas — UMA reserva passa', async () => {
      const chave = 'trava-corrida';
      for (let i = 0; i < 9; i++) {
        await reservarTentativa(prisma, 'entrada', chave, REGUA_DA_ENTRADA);
      }
      const vezes = await Promise.all(
        Array.from({ length: 20 }, () =>
          reservarTentativa(prisma, 'entrada', chave, REGUA_DA_ENTRADA),
        ),
      );
      expect(vezes.filter((v) => v.reservou)).toHaveLength(1);
      const [linha] = await prisma.$queryRaw<{ erros: number }[]>`
        select "erros" from "senha_tentativas" where "porta" = 'entrada' and "chave" = ${chave}`;
      expect(linha.erros).toBe(10);
    });

    it('CONTRAPROVA: o contador ingênuo (ler, conferir, gravar) deixa passar várias na mesma corrida', async () => {
      const chave = 'trava-ingenuo';
      await prisma.$executeRaw`
        insert into "senha_tentativas" ("porta", "chave", "erros") values ('entrada', ${chave}, 9)`;
      // Lê o contador, "confere a senha" (o tempo do bcrypt) e só então grava: o jeito que a trava NÃO usa.
      const ingenuo = async () => {
        const [l] = await prisma.$queryRaw<{ erros: number }[]>`
          select "erros" from "senha_tentativas" where "porta" = 'entrada' and "chave" = ${chave}`;
        if (l.erros >= REGUA_DA_ENTRADA.erros) return false;
        await new Promise((r) => setTimeout(r, 50));
        await prisma.$executeRaw`
          update "senha_tentativas" set "erros" = ${l.erros + 1}::int
           where "porta" = 'entrada' and "chave" = ${chave}`;
        return true;
      };
      const passaram = (
        await Promise.all(Array.from({ length: 20 }, ingenuo))
      ).filter(Boolean);
      expect(passaram.length).toBeGreaterThan(1);
      await zerarTentativas(prisma, 'entrada', chave);
    });

    it('o acerto zera; a vez devolvida só volta se ninguém reservou depois', async () => {
      const chave = 'trava-devolve';
      const v1 = await reservarTentativa(
        prisma,
        'console',
        chave,
        REGUA_DO_CONSOLE,
      );
      await devolverTentativa(prisma, 'console', chave, v1);
      let [l] = await prisma.$queryRaw<{ erros: number }[]>`
        select "erros" from "senha_tentativas" where "porta" = 'console' and "chave" = ${chave}`;
      expect(l.erros).toBe(0);
      const a = await reservarTentativa(
        prisma,
        'console',
        chave,
        REGUA_DO_CONSOLE,
      );
      await reservarTentativa(prisma, 'console', chave, REGUA_DO_CONSOLE);
      await devolverTentativa(prisma, 'console', chave, a); // outra reservou depois: não volta
      [l] = await prisma.$queryRaw<{ erros: number }[]>`
        select "erros" from "senha_tentativas" where "porta" = 'console' and "chave" = ${chave}`;
      expect(l.erros).toBe(2);
      await zerarTentativas(prisma, 'console', chave);
      const linhas = await prisma.$queryRaw<unknown[]>`
        select 1 from "senha_tentativas" where "porta" = 'console' and "chave" = ${chave}`;
      expect(linhas).toHaveLength(0);
    });

    it('sem janela: passado o prazo, a próxima errada já trava de novo; com janela (confirmação), recomeça', async () => {
      const chave = 'trava-prazo';
      for (let i = 0; i < 10; i++) {
        await reservarTentativa(prisma, 'entrada', chave, REGUA_DA_ENTRADA);
      }
      await prisma.$executeRaw`
        update "senha_tentativas" set "travadaAte" = now() - interval '1 second'
         where "porta" = 'entrada' and "chave" = ${chave}`;
      const v = await reservarTentativa(
        prisma,
        'entrada',
        chave,
        REGUA_DA_ENTRADA,
      );
      expect(v).toEqual({ reservou: true, erros: 11, travou: true });

      const outra = 'trava-janela';
      for (let i = 0; i < 4; i++) {
        await reservarTentativa(
          prisma,
          'confirmacao',
          outra,
          REGUA_DA_CONFIRMACAO,
        );
      }
      await prisma.$executeRaw`
        update "senha_tentativas" set "ultimoErroEm" = now() - interval '16 minutes'
         where "porta" = 'confirmacao' and "chave" = ${outra}`;
      const w = await reservarTentativa(
        prisma,
        'confirmacao',
        outra,
        REGUA_DA_CONFIRMACAO,
      );
      expect(w).toEqual({ reservou: true, erros: 1, travou: false });
    });
  });

  describe('o login da loja', () => {
    let service: AuthService;
    let tenantId = '';
    let usuarioId = '';

    beforeAll(async () => {
      service = new AuthService(
        prisma,
        new JwtService({ secret: 'segredo-pg' }),
      );
      const senhaHash = await bcrypt.hash('senha-certa', 4);
      await sistema(async () => {
        tenantId = (
          await prisma.tenant.create({ data: { nome: 'trava-loja' } })
        ).id;
        usuarioId = (
          await prisma.usuario.create({
            data: {
              tenantId,
              nome: 'Ana',
              email: 'trava-ana@loja.com',
              senhaHash,
              papel: 'gerente',
            },
          })
        ).id;
      });
    });

    const entrar = (senha: string) =>
      service.login({ email: 'trava-ana@loja.com', senha });

    it('20 senhas erradas ao mesmo tempo com 9 já erradas: todas recusadas, a conta trava com 10', async () => {
      for (let i = 0; i < 9; i++) {
        await expect(entrar(`errada-${i}`)).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      }
      const r = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) => entrar(`paralela-${i}`)),
      );
      expect(r.every((x) => x.status === 'rejected')).toBe(true);
      const [l] = await prisma.$queryRaw<
        { erros: number; travadaAte: Date | null }[]
      >`
        select "erros", "travadaAte" from "senha_tentativas"
         where "porta" = 'entrada' and "chave" = ${usuarioId}`;
      expect(l.erros).toBe(10);
      expect(l.travadaAte).toBeInstanceOf(Date);
    });

    it('travada: a senha CERTA é recusada com a mesma mensagem', async () => {
      await expect(entrar('senha-certa')).rejects.toThrow(
        'Credenciais inválidas.',
      );
    });

    it('passado o prazo, a senha certa entra e zera a conta', async () => {
      await prisma.$executeRaw`
        update "senha_tentativas" set "travadaAte" = now() - interval '1 second'
         where "porta" = 'entrada' and "chave" = ${usuarioId}`;
      await expect(entrar('senha-certa')).resolves.toMatchObject({
        access_token: expect.any(String),
      });
      const linhas = await prisma.$queryRaw<unknown[]>`
        select 1 from "senha_tentativas" where "porta" = 'entrada' and "chave" = ${usuarioId}`;
      expect(linhas).toHaveLength(0);
    });
  });

  describe('o Console da Distribuição', () => {
    let service: OrgAuthService;
    let estrategia: OrgJwtStrategy;
    let id = '';
    const email = 'trava-dms@gogem.com.br';

    beforeAll(async () => {
      service = new OrgAuthService(prisma, jwt);
      estrategia = new OrgJwtStrategy(
        new ConfigService({ JWT_SECRET: 'segredo-pg' }),
        prisma,
      );
      // Como estão hoje os usuários do console: senha, sem o app autenticador.
      id = (
        await prisma.orgUsuario.create({
          data: {
            email,
            senhaHash: await bcrypt.hash('segredo123', 4),
            nome: 'DMS',
          },
        })
      ).id;
    });

    it('o usuário de antes entra pelo cadastro do app e a sessão antiga dele não vale mais', async () => {
      const antiga = { sub: id, tipo: 'org' as const, papel: 'admin', email };
      await expect(estrategia.validate(antiga)).rejects.toThrow();

      const r: any = await service.login({ email, senha: 'segredo123' });
      expect(r.cadastrarSegundoFator).toBe(true);
      const cad = await service.paraCadastrarSegundoFator(id);
      expect(cad).toEqual({ orgUserId: id, email });
      const ini: any = await service.mfaIniciar(cad!);
      const ok: any = await service.mfaConfirmar(
        cad!,
        codigoAgora(ini.secret),
        '203.0.113.9',
      );
      expect(ok.access_token).toEqual(expect.any(String));
      await expect(estrategia.validate(antiga)).resolves.toMatchObject({
        orgUserId: id,
      });

      // As duas linhas nascem na mesma transação (o mesmo instante): confere o conjunto, não a ordem.
      const trilha = await prisma.orgAuditoria.findMany({
        where: { orgUsuarioId: id },
      });
      expect(trilha.map((t) => t.acao).sort()).toEqual([
        'login',
        'mfa_ativado',
      ]);
      expect(trilha.every((t) => t.ip === '203.0.113.9')).toBe(true);
      expect(await service.paraCadastrarSegundoFator(id)).toBeNull();
    });

    it('5 erradas (senha e código) travam o console; a trilha guarda cada uma', async () => {
      const u = await prisma.orgUsuario.findUniqueOrThrow({ where: { id } });
      let errado = '000000';
      for (let n = 0; verificarTotp(u.totpSecret!, errado); n++) {
        errado = String(n).padStart(6, '0');
      }
      for (let i = 0; i < 3; i++) {
        await expect(
          service.login({ email, senha: 'errada' }),
        ).rejects.toThrow();
      }
      await expect(
        service.login({ email, senha: 'segredo123', codigo: errado }),
      ).rejects.toThrow('Código de verificação inválido.');
      // A 5ª errada, com a senha certa no mesmo pedido, já diz que travou.
      await expect(
        service.login({ email, senha: 'segredo123', codigo: errado }),
      ).rejects.toThrow('fica travada por 15 minutos');
      await expect(
        service.login({
          email,
          senha: 'segredo123',
          codigo: codigoAgora(u.totpSecret!),
        }),
      ).rejects.toThrow('Credenciais inválidas.');
      const falhas = await prisma.orgAuditoria.findMany({
        where: { orgUsuarioId: id, acao: 'login_falhou' },
      });
      const motivos = falhas.map((f) => (f.detalhe as any).motivo).sort();
      expect(motivos).toEqual([
        'codigo',
        'codigo',
        'senha',
        'senha',
        'senha',
        'travada',
      ]);
      const ultimaDoCodigo = falhas.find(
        (f) => (f.detalhe as any).erradas === 5,
      );
      expect(ultimaDoCodigo?.detalhe).toMatchObject({
        motivo: 'codigo',
        travou: true,
      });
    });
  });
});
