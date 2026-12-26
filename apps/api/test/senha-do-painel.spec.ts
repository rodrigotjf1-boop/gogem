import { ValidationPipe } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'vitest';
import { AuditoriaService } from '../src/auditoria/auditoria.service';
import type { AuthenticatedUser } from '../src/auth/jwt.strategy';
import { CatalogoController } from '../src/catalogo/catalogo.controller';
import type { CatalogoPublicacaoService } from '../src/catalogo/catalogo-publicacao.service';
import { SenhaDoPainelDto } from '../src/dispositivo/dto/senha-do-painel.dto';
import { resumirSenha, senhaFacil } from '../src/dispositivo/senha-do-painel';
import { SenhaDoPainelService } from '../src/dispositivo/senha-do-painel.service';
import { TenantContext } from '../src/tenant/tenant-context';
import { bancoFalso } from './banco-falso';

describe('a senha do painel do totem — o resumo e as regras', () => {
  it('é o PBKDF2-HMAC-SHA256 que o app confere (mesmo caso em senha_do_painel_test.dart)', async () => {
    const sal = Buffer.from([...Array(16).keys()]);
    expect(await resumirSenha('480617', sal)).toEqual({
      sal: 'AAECAwQFBgcICQoLDA0ODw==',
      iteracoes: 2000,
      resumo: 'iA3+2DAwJNXqM3puQdivYEDnqTtZ2K/DodkyxLn2OUM=',
    });
  });

  it.each(['123456', '456789', '890123', '987654', '210987'])(
    'recusa a sequência %s',
    (s) => expect(senhaFacil(s)).toBe(true),
  );
  it.each(['000000', '777777', '121212', '123123', '900900'])(
    'recusa a repetição %s',
    (s) => expect(senhaFacil(s)).toBe(true),
  );
  it.each(['480617', '112233', '135790', '123457', '900901'])(
    'aceita %s',
    (s) => expect(senhaFacil(s)).toBe(false),
  );

  const entrada = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });
  const passar = (corpo: unknown) =>
    entrada.transform(corpo, { type: 'body', metatype: SenhaDoPainelDto });

  it.each([
    [{ senha: '48061' }],
    [{ senha: '4806170' }],
    [{ senha: 480617 }],
    [{ senha: '48 617' }],
    [{ senha: '４８０６１７' }],
    [{ senha: '480617\n' }],
    [{ senha: ['480617'] }],
    [{}],
  ])('a porta recusa %j', async (corpo) => {
    await expect(passar(corpo)).rejects.toMatchObject({
      response: { message: ['A senha do painel tem 6 números.'] },
    });
  });

  it('a porta aceita 6 números, com zero à esquerda', async () => {
    expect(await passar({ senha: '048061' })).toEqual({ senha: '048061' });
  });
});

describe('a senha do painel do totem — por loja', () => {
  let banco: ReturnType<typeof bancoFalso>;
  let senhas: SenhaDoPainelService;
  let catalogo: CatalogoController;
  const naLoja = <T>(tenantId: string, fn: () => Promise<T>) =>
    TenantContext.run(
      { tenantId, userId: 'u1', papel: 'gerente' },
      async () => {
        const r = await fn();
        return r;
      },
    );
  const quem = (papel: string) => ({ papel }) as AuthenticatedUser;
  const publicado = (tenantId: string, papel: string) =>
    naLoja(
      tenantId,
      async () =>
        JSON.parse(
          JSON.stringify(await catalogo.getPublicado({}, quem(papel))),
        ) as Record<string, unknown>,
    );

  beforeEach(() => {
    banco = bancoFalso();
    senhas = new SenhaDoPainelService(
      banco.prisma,
      new AuditoriaService(banco.prisma),
    );
    catalogo = new CatalogoController(
      {
        getPublicado: async () => ({ versao: 3, atualizado: false }),
      } as unknown as CatalogoPublicacaoService,
      senhas,
    );
  });

  it('guarda só o resumo; nem a resposta nem a auditoria levam a senha', async () => {
    const r = await naLoja('a', () => senhas.definir('480617'));
    expect(r).toEqual({ definida: true, em: expect.any(Date) });
    expect(await naLoja('a', () => senhas.situacao())).toEqual(r);

    const [linha] = banco.linhas.senhaDoPainel;
    expect(linha).toMatchObject({ tenantId: 'a', iteracoes: 2000 });
    expect(banco.linhas.auditoria).toMatchObject([
      { tenantId: 'a', usuarioId: 'u1', acao: 'dispositivo.senha_painel' },
    ]);
    expect(JSON.stringify(banco.linhas)).not.toMatch(/\b480617\b/);
    expect(JSON.stringify(r)).not.toContain(linha.resumo);
  });

  it('trocar deixa uma senha só, com sal novo', async () => {
    await naLoja('a', () => senhas.definir('480617'));
    const antes = { ...banco.linhas.senhaDoPainel[0] };
    await naLoja('a', () => senhas.definir('480617'));
    expect(banco.linhas.senhaDoPainel).toHaveLength(1);
    expect(banco.linhas.senhaDoPainel[0].sal).not.toBe(antes.sal);
    expect(banco.linhas.senhaDoPainel[0].resumo).not.toBe(antes.resumo);
  });

  it('a fácil é recusada com o motivo, e a que valia continua', async () => {
    await naLoja('a', () => senhas.definir('480617'));
    const antes = { ...banco.linhas.senhaDoPainel[0] };
    await expect(naLoja('a', () => senhas.definir('123456'))).rejects.toThrow(
      'fácil de adivinhar',
    );
    expect(banco.linhas.senhaDoPainel).toEqual([antes]);
  });

  it('cada loja tem a dela', async () => {
    await naLoja('a', () => senhas.definir('480617'));
    expect(await naLoja('b', () => senhas.situacao())).toEqual({
      definida: false,
      em: null,
    });
    expect(await publicado('b', 'dispositivo')).toMatchObject({
      painel: { senha: null },
    });
  });

  it('sem empresa no contexto, nada é lido nem gravado', async () => {
    await expect(senhas.situacao()).rejects.toThrow('sem tenant');
    await expect(senhas.definir('480617')).rejects.toThrow('sem tenant');
    expect(banco.linhas.senhaDoPainel).toEqual([]);
  });

  it('o resumo vai ao totem, e só a ele', async () => {
    await naLoja('a', () => senhas.definir('480617'));
    const { sal, iteracoes, resumo } = banco.linhas.senhaDoPainel[0];
    expect(await publicado('a', 'dispositivo')).toEqual({
      versao: 3,
      atualizado: false,
      painel: { senha: { sal, iteracoes, resumo } },
    });
    for (const papel of ['execucao', 'gerente', 'presidente']) {
      expect(await publicado('a', papel)).toEqual({
        versao: 3,
        atualizado: false,
      });
    }
  });

  it('sem conseguir ler a senha, o cardápio chega assim mesmo, sem o campo', async () => {
    banco.prisma.senhaDoPainel.findFirst = (() =>
      Promise.reject(new Error('banco fora'))) as never;
    expect(await publicado('a', 'dispositivo')).toEqual({
      versao: 3,
      atualizado: false,
    });
  });
});
