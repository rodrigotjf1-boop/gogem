import { ConflictException, ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { travaFalsa } from '../../test/trava-falsa';
import { OrgAuthService, TIPO_DO_CADASTRO_2FA } from './org-auth.service';
import { OrgCadastroGuard } from './org-cadastro.guard';
import { OrgJwtStrategy } from './org-jwt.strategy';
import { codigoAgora, gerarSegredoBase32, verificarTotp } from './totp';

/**
 * O Console da Distribuição (AG0): a trava por conta (A21 — 5 erradas, a senha ou o código do app,
 * travam 15 minutos) e o segundo fator OBRIGATÓRIO (A22 — sem o app, a senha certa abre só o
 * cadastro dele). Com o banco em memória; o Postgres de verdade em `test/trava-da-senha.pg.spec.ts`.
 */

const SEGREDO = 'segredo-de-teste-do-console';
let senhaHash = '';
beforeAll(async () => {
  senhaHash = await bcrypt.hash('segredo123', 4);
});

interface UsuarioFalso {
  id: string;
  email: string;
  senhaHash: string;
  nome: string;
  papel: string;
  ativo: boolean;
  totpSecret: string | null;
  totpAtivo: boolean;
  createdAt: Date;
  updatedAt: Date;
}

function usuario(extra: Partial<UsuarioFalso> = {}): UsuarioFalso {
  return {
    id: 'o1',
    email: 'dms@gogem.com.br',
    senhaHash,
    nome: 'DMS',
    papel: 'admin',
    ativo: true,
    totpSecret: null,
    totpAtivo: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  };
}

function montar(usuarios: UsuarioFalso[]) {
  const trava = travaFalsa();
  const trilha: { orgUsuarioId: string; acao: string; detalhe?: any }[] = [];
  const porId = new Map(usuarios.map((u) => [u.id, u]));
  const casa = (u: UsuarioFalso, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => (u as any)[k] === v);
  const db: any = {
    orgUsuario: {
      findUnique: async ({ where }: any) => {
        const u = where.id
          ? porId.get(where.id)
          : [...porId.values()].find((x) => x.email === where.email);
        return u ? { ...u } : null;
      },
      findFirst: async ({ where, select }: any) => {
        const u = [...porId.values()].find((x) => casa(x, where));
        if (!u) return null;
        if (!select) return { ...u };
        return Object.fromEntries(
          Object.keys(select).map((k) => [k, (u as any)[k]]),
        );
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const u of porId.values()) {
          if (casa(u, where)) {
            Object.assign(u, data);
            count++;
          }
        }
        return { count };
      },
      findUniqueOrThrow: async ({ where }: any) => ({
        ...porId.get(where.id)!,
      }),
    },
    orgAuditoria: {
      create: async ({ data }: any) => {
        trilha.push(data);
        return data;
      },
    },
    $queryRaw: trava.$queryRaw,
    $executeRaw: trava.$executeRaw,
    $transaction: async (fn: (tx: any) => Promise<unknown>) => fn(db),
  };
  const jwt = new JwtService({
    secret: SEGREDO,
    signOptions: { expiresIn: '12h' },
  });
  const service = new OrgAuthService(db, jwt);
  const guarda = new OrgCadastroGuard(jwt, service);
  const estrategia = new OrgJwtStrategy(
    new ConfigService({ JWT_SECRET: SEGREDO }),
    db,
  );
  return { service, jwt, trava, trilha, porId, guarda, estrategia, db };
}

const entrada = (codigo?: string, senha = 'segredo123') => ({
  email: 'dms@gogem.com.br',
  senha,
  ...(codigo !== undefined ? { codigo } : {}),
});

/** Um código de 6 números que a chave NÃO aceita agora (nunca o certo por acaso). */
function codigoErrado(segredo: string): string {
  for (let n = 0; ; n++) {
    const c = String(n).padStart(6, '0');
    if (!verificarTotp(segredo, c)) return c;
  }
}

/** Passa o token pela guarda do cadastro, como o Nest faria. */
async function pelaGuarda(guarda: OrgCadastroGuard, token: string) {
  const req: any = { headers: { authorization: `Bearer ${token}` } };
  const ctx = {
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
  await guarda.canActivate(ctx);
  return req.orgCadastro;
}

describe('Console — a entrada com o segundo fator obrigatório (A22)', () => {
  it('senha certa SEM o app: só o token do cadastro (5 min, tipo próprio), nenhuma sessão', async () => {
    const h = montar([usuario()]);
    const r: any = await h.service.login(entrada());
    expect(r).toEqual({
      cadastrarSegundoFator: true,
      tokenDoCadastro: expect.any(String),
    });
    expect(r.access_token).toBeUndefined();
    const p: any = h.jwt.decode(r.tokenDoCadastro);
    expect(p).toMatchObject({ sub: 'o1', tipo: TIPO_DO_CADASTRO_2FA });
    expect(p.exp - p.iat).toBe(300);
    // A senha certa não conta como errada (a vez voltou).
    expect(h.trava.linha('console', 'o1')?.erros ?? 0).toBe(0);
  });

  it('o primeiro acesso inteiro: senha → cadastrar → código → entrou; depois, o código sempre', async () => {
    const h = montar([usuario()]);
    const r: any = await h.service.login(entrada());
    const cad = await pelaGuarda(h.guarda, r.tokenDoCadastro);
    const ini: any = await h.service.mfaIniciar(cad);
    expect(ini).toMatchObject({ ja: false, secret: expect.any(String) });
    expect(ini.uri).toContain('otpauth://totp/');
    const ok: any = await h.service.mfaConfirmar(cad, codigoAgora(ini.secret));
    expect(ok).toMatchObject({ ok: true, access_token: expect.any(String) });
    expect(ok.user.totpSecret).toBeUndefined();
    expect(ok.user.senhaHash).toBeUndefined();
    expect(h.porId.get('o1')?.totpAtivo).toBe(true);
    expect(h.trilha.map((t) => t.acao)).toEqual(['mfa_ativado', 'login']);
    // Cadastrado: o token do cadastro não vale mais, e a entrada pede o código.
    await expect(pelaGuarda(h.guarda, r.tokenDoCadastro)).rejects.toThrow();
    await expect(h.service.login(entrada())).resolves.toEqual({
      mfaRequerido: true,
    });
    const s: any = await h.service.login(entrada(codigoAgora(ini.secret)));
    expect(s.access_token).toEqual(expect.any(String));
    expect(h.jwt.decode(s.access_token)).toMatchObject({ tipo: 'org' });
  });

  it('o token do cadastro só abre o cadastro: a guarda recusa a sessão do console e o token da loja', async () => {
    const h = montar([usuario()]);
    const daLoja = h.jwt.sign({ sub: 'o1', tenant: 't1' });
    const doConsole = h.jwt.sign({ sub: 'o1', tipo: 'org' });
    await expect(pelaGuarda(h.guarda, daLoja)).rejects.toThrow();
    await expect(pelaGuarda(h.guarda, doConsole)).rejects.toThrow();
    // E a estratégia do console recusa o token do cadastro.
    const r: any = await h.service.login(entrada());
    await expect(
      h.estrategia.validate(h.jwt.decode(r.tokenDoCadastro)),
    ).rejects.toThrow();
  });

  it('a sessão do console vale só para a conta ATIVA e com o segundo fator ATIVO', async () => {
    const h = montar([usuario({ totpAtivo: false })]);
    const payload = {
      sub: 'o1',
      tipo: 'org' as const,
      papel: 'admin',
      email: 'x',
    };
    // A sessão de antes do segundo fator obrigatório deixa de valer.
    await expect(h.estrategia.validate(payload)).rejects.toThrow();
    h.porId.get('o1')!.totpAtivo = true;
    await expect(h.estrategia.validate(payload)).resolves.toMatchObject({
      orgUserId: 'o1',
    });
    h.porId.get('o1')!.ativo = false;
    await expect(h.estrategia.validate(payload)).rejects.toThrow();
  });

  it('mfaIniciar nunca troca a chave de quem já tem o segundo fator', async () => {
    const segredo = gerarSegredoBase32();
    const h = montar([usuario({ totpSecret: segredo, totpAtivo: true })]);
    await expect(
      h.service.mfaIniciar({ orgUserId: 'o1', email: 'dms@gogem.com.br' }),
    ).resolves.toEqual({ ja: true });
    expect(h.porId.get('o1')?.totpSecret).toBe(segredo);
  });

  it('a chave trocada por outra aba ANTES do código: o código da chave velha não ativa nada', async () => {
    const h = montar([usuario()]);
    const cad = { orgUserId: 'o1', email: 'dms@gogem.com.br' };
    const ini: any = await h.service.mfaIniciar(cad);
    const codigo = codigoAgora(ini.secret);
    await h.service.mfaIniciar(cad); // a outra aba troca a chave
    await expect(h.service.mfaConfirmar(cad, codigo)).rejects.toThrow(
      'Código inválido',
    );
    expect(h.porId.get('o1')?.totpAtivo).toBe(false);
  });

  it('a chave trocada DURANTE a confirmação: 409, nada ativado, e a vez do código certo volta', async () => {
    const h = montar([usuario()]);
    const cad = { orgUserId: 'o1', email: 'dms@gogem.com.br' };
    const ini: any = await h.service.mfaIniciar(cad);
    const transacao = h.db.$transaction;
    h.db.$transaction = async (fn: (tx: any) => Promise<unknown>) => {
      h.porId.get('o1')!.totpSecret = gerarSegredoBase32(); // a outra aba, no meio
      return transacao(fn);
    };
    await expect(
      h.service.mfaConfirmar(cad, codigoAgora(ini.secret)),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(h.porId.get('o1')?.totpAtivo).toBe(false);
    expect(h.trilha).toEqual([]);
    expect(h.trava.linha('console', 'o1')?.erros ?? 0).toBe(0);
  });
});

describe('Console — a trava por conta (A21)', () => {
  it('5 erradas (senha e código no mesmo contador) travam: depois, nem senha e código certos entram', async () => {
    const segredo = gerarSegredoBase32();
    const h = montar([usuario({ totpSecret: segredo, totpAtivo: true })]);
    for (let i = 0; i < 3; i++) {
      await expect(
        h.service.login(entrada(undefined, 'errada')),
      ).rejects.toThrow('Credenciais inválidas.');
    }
    await expect(
      h.service.login(entrada(codigoErrado(segredo))),
    ).rejects.toThrow('Código de verificação inválido.');
    // A 5ª (um código errado, com a senha certa no mesmo pedido) já diz que travou: 423 com o prazo.
    const quinta: any = await h.service
      .login(entrada(codigoErrado(segredo)))
      .catch((x: unknown) => x);
    expect(quinta.getStatus()).toBe(423);
    expect(quinta.getResponse()).toMatchObject({
      code: 'SENHA_TRAVADA',
      message:
        'Muitas tentativas erradas: a entrada no console fica travada por 15 minutos.',
    });
    expect(h.trava.linha('console', 'o1')?.travadaAte).toBeInstanceOf(Date);
    // Travada: a recusa genérica de sempre, sem dizer que travou.
    await expect(
      h.service.login(entrada(codigoAgora(segredo))),
    ).rejects.toThrow('Credenciais inválidas.');
  });

  it('a senha certa sem o código não conta como errada, mas também não zera (o código errado segue contado)', async () => {
    const segredo = gerarSegredoBase32();
    const h = montar([usuario({ totpSecret: segredo, totpAtivo: true })]);
    await expect(
      h.service.login(entrada(codigoErrado(segredo))),
    ).rejects.toThrow();
    await h.service.login(entrada());
    expect(h.trava.linha('console', 'o1')?.erros).toBe(1);
    await h.service.login(entrada(codigoAgora(segredo)));
    expect(h.trava.linha('console', 'o1')).toBeUndefined();
  });

  it('o código errado no CADASTRO conta: 5 travam e a confirmação responde 423 com o prazo', async () => {
    const h = montar([usuario()]);
    const cad = { orgUserId: 'o1', email: 'dms@gogem.com.br' };
    const ini: any = await h.service.mfaIniciar(cad);
    const errado = codigoErrado(ini.secret);
    for (let i = 0; i < 4; i++) {
      await expect(h.service.mfaConfirmar(cad, errado)).rejects.toThrow(
        'Código inválido',
      );
    }
    // A 5ª errada já diz que travou.
    await expect(h.service.mfaConfirmar(cad, errado)).rejects.toThrow(
      'fica travada por 15 minutos',
    );
    // Travada: nem o código CERTO ativa.
    const e: any = await h.service
      .mfaConfirmar(cad, codigoAgora(ini.secret))
      .catch((x: unknown) => x);
    expect(e.getStatus()).toBe(423);
    expect(e.getResponse()).toMatchObject({ code: 'SENHA_TRAVADA' });
    expect(h.trilha.filter((t) => t.acao === 'mfa_codigo_errado')).toHaveLength(
      5,
    );
  });

  it('a trilha: senha errada e código errado de conta que existe; e-mail inventado não', async () => {
    const segredo = gerarSegredoBase32();
    const h = montar([usuario({ totpSecret: segredo, totpAtivo: true })]);
    await expect(
      h.service.login(entrada(undefined, 'errada')),
    ).rejects.toThrow();
    await expect(
      h.service.login(entrada(codigoErrado(segredo))),
    ).rejects.toThrow();
    await expect(
      h.service.login({ email: 'nao@existe.com', senha: 'x' }),
    ).rejects.toThrow('Credenciais inválidas.');
    expect(h.trilha).toEqual([
      {
        orgUsuarioId: 'o1',
        acao: 'login_falhou',
        detalhe: { motivo: 'senha', erradas: 1, travou: false },
        ip: null,
      },
      {
        orgUsuarioId: 'o1',
        acao: 'login_falhou',
        detalhe: { motivo: 'codigo', erradas: 2, travou: false },
        ip: null,
      },
    ]);
  });

  it('conta desligada: a mesma recusa, sem contar (nem cria linha)', async () => {
    const h = montar([usuario({ ativo: false })]);
    await expect(h.service.login(entrada())).rejects.toThrow(
      'Credenciais inválidas.',
    );
    expect(h.trava.linhas.size).toBe(0);
  });

  it('/org/me nunca devolve a chave do app nem o hash', async () => {
    const h = montar([usuario({ totpSecret: 'ABC', totpAtivo: true })]);
    const u: any = await h.service.porId('o1');
    expect(u.totpSecret).toBeUndefined();
    expect(u.senhaHash).toBeUndefined();
    expect(u.totpAtivo).toBe(true);
  });
});
