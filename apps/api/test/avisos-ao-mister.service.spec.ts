import { randomUUID } from 'node:crypto';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { ENV_CHAVE_DOS_SEGREDOS } from '../src/integracao/segredos';
import { AvisosAoMisterService } from '../src/integracoes/regem/avisos-ao-mister.service';
import {
  resumoDoClique,
  selarLigacao,
  type CliqueGuardado,
} from '../src/integracoes/regem/clique-guardado';
import { ClienteDmsId } from '../src/integracoes/regem/dms-id.cliente';
import type { RegemAvisosService } from '../src/integracoes/regem/regem-avisos.service';
import { RegemCliqueService } from '../src/integracoes/regem/regem-clique.service';
import { RegemConfigResolver } from '../src/integracoes/regem/regem-config.resolver';
import { PrismaService } from '../src/prisma/prisma.service';
import { TenantContext } from '../src/tenant/tenant-context';
import { EMPRESA, LIGACAO, problema, RegemDoMister } from './regem-do-mister';

/**
 * OS AVISOS AO MISTER de ponta a ponta: o banco, a rotina e a porta do Regem de mentira num servidor
 * HTTP de verdade. Roda sempre com o banco em memória e, com `MISTER_PG_URL`, as MESMAS provas num
 * Postgres descartável já migrado (`prisma migrate deploy`), mais as da mescla da coluna:
 *   MISTER_PG_URL=postgresql://…/banco_descartavel?schema=public npx vitest run test/avisos-ao-mister.service.spec.ts
 * Nesse banco, cria empresas "mister-…" e apaga as que achar.
 */
const URL_PG = process.env.MISTER_PG_URL;
const CHAVE = Buffer.alloc(32, 7);
const PERMISSAO = 'mister.propostas.enviar';
const DO_TOTEM = [
  'totem.catalogo.ler',
  'totem.produtos.pausar',
  'totem.vendas.lancar',
];
const MIN = 60_000;
const INICIO = new Date('2027-03-05T22:00:00.000Z').getTime();

type Banco = {
  prisma: PrismaService;
  empresa(ativo?: boolean): Promise<{ tenantId: string; integracaoId: string }>;
  clique(integracaoId: string, clique?: unknown): Promise<any>;
  totem(tenantId: string, dados: Record<string, unknown>): Promise<string>;
  sinal(id: string, quando: Date | null): Promise<void>;
  limpar(): Promise<void>;
  fechar(): Promise<void>;
};

function bancoEmMemoria(): Banco {
  let integracoes: any[] = [];
  let dispositivos: any[] = [];
  const daEmpresa = (x: any) =>
    TenantContext.isSystem() || x.tenantId === TenantContext.getTenantId();
  const copia = <T>(x: T): T => structuredClone(x);
  const prisma = {
    integracao: {
      findMany: async ({ where }: any) =>
        integracoes
          .filter((i) => daEmpresa(i) && i.tipo === where.tipo)
          .filter((i) =>
            where.unidadeId === null
              ? i.unidadeId === null && i.clique
              : where.unidadeId.in.includes(i.unidadeId),
          )
          .map(copia),
      findFirst: async ({ where }: any) =>
        copia(
          integracoes.find(
            (i) => daEmpresa(i) && i.unidadeId === where.unidadeId,
          ) ?? null,
        ),
    },
    dispositivo: {
      findMany: async () =>
        dispositivos
          .filter(
            (d) => daEmpresa(d) && d.pareado && d.ativo && d.ultimoHeartbeat,
          )
          .map(copia),
    },
    // As duas gravações da rotina: pegar a vez (devolve a linha) e gravar com a vez conferida.
    $queryRaw: async (_sql: unknown, ...v: string[]) => {
      const [vez, vezAte, id, tenantId, agora] = v;
      const i = integracoes.find((x) => x.id === id && x.tenantId === tenantId);
      if (!i?.clique || (i.clique.mister?.vezAte ?? '') > agora) return [];
      i.clique.mister = { ...i.clique.mister, vez, vezAte };
      return [copia(i)];
    },
    $executeRaw: async (_sql: unknown, ...v: string[]) => {
      const [mister, id, tenantId, vez] = v;
      const i = integracoes.find((x) => x.id === id && x.tenantId === tenantId);
      if (i?.clique?.mister?.vez !== vez) return 0;
      i.clique.mister = JSON.parse(mister);
      return 1;
    },
  };
  return {
    prisma: prisma as unknown as PrismaService,
    empresa: async (ativo = true) => {
      const i = {
        id: randomUUID(),
        tenantId: randomUUID(),
        unidadeId: null,
        tipo: 'regem',
        ativo,
        config: {},
        clique: null,
      };
      integracoes.push(i);
      return { tenantId: i.tenantId, integracaoId: i.id };
    },
    clique: async (id, clique) => {
      const i = integracoes.find((x) => x.id === id);
      if (clique !== undefined) i.clique = copia(clique);
      return copia(i.clique);
    },
    totem: async (tenantId, dados) => {
      const id = randomUUID();
      dispositivos.push({
        id,
        tenantId,
        unidadeId: null,
        nome: 'Totem 3',
        tipo: 'totem',
        pareado: true,
        ativo: true,
        ultimoHeartbeat: null,
        ...dados,
      });
      return id;
    },
    sinal: async (id, quando) => {
      dispositivos.find((d) => d.id === id).ultimoHeartbeat = quando;
    },
    limpar: async () => {
      integracoes = [];
      dispositivos = [];
    },
    fechar: async () => undefined,
  };
}

function bancoDePostgres(): Banco {
  process.env.DATABASE_URL = URL_PG;
  const prisma = new PrismaService();
  const sistema = <T>(fn: () => Promise<T>): Promise<T> =>
    TenantContext.runAsSystem(async () => await fn());
  return {
    prisma,
    empresa: (ativo = true) =>
      sistema(async () => {
        const t = await prisma.tenant.create({
          data: { nome: `mister-${randomUUID()}` },
        });
        const i = await prisma.integracao.create({
          data: { tenantId: t.id, tipo: 'regem', ativo, config: {} },
        });
        return { tenantId: t.id, integracaoId: i.id };
      }),
    clique: (id, clique) =>
      sistema(async () => {
        const i =
          clique === undefined
            ? await prisma.integracao.findFirstOrThrow({ where: { id } })
            : await prisma.integracao.update({
                where: { id },
                data: { clique: clique as object },
              });
        return i.clique;
      }),
    totem: (tenantId, dados) =>
      sistema(async () => {
        const d = await prisma.dispositivo.create({
          data: { tenantId, nome: 'Totem 3', pareado: true, ...dados },
        });
        return d.id;
      }),
    sinal: (id, quando) =>
      sistema(async () => {
        await prisma.dispositivo.update({
          where: { id },
          data: { ultimoHeartbeat: quando },
        });
      }),
    limpar: () =>
      sistema(async () => {
        const velhos = await prisma.tenant.findMany({
          where: { nome: { startsWith: 'mister-' } },
          select: { id: true },
        });
        const where = { tenantId: { in: velhos.map((t) => t.id) } };
        await prisma.dispositivo.deleteMany({ where });
        await prisma.integracao.deleteMany({ where });
        await prisma.tenant.deleteMany({
          where: { id: { in: velhos.map((t) => t.id) } },
        });
      }),
    fechar: () => prisma.$disconnect(),
  };
}

const bancos: [string, () => Banco][] = [
  ['banco em memória', bancoEmMemoria],
  ...(URL_PG
    ? ([['Postgres real', bancoDePostgres]] as [string, () => Banco][])
    : []),
];

describe.each(bancos)('avisos ao Mister — %s', (_nome, abrir) => {
  const regem = new RegemDoMister();
  let banco: Banco;
  let agora: number;
  let tokens: number;

  /** Uma cópia da API: o serviço com o relógio da prova e um DMS ID que dá `t1`, `t2`… */
  const copiaDaApi = () => {
    const s = new AvisosAoMisterService(
      banco.prisma,
      new RegemConfigResolver(banco.prisma),
    );
    const dms = new ClienteDmsId({
      emissor: 'https://id.teste/oidc',
      aplicativo: 'app-gogem-de-teste',
      segredo: 'segredo-de-teste-123456',
      recurso: 'https://regem.teste',
      permissoes: [PERMISSAO],
      relogio: () => agora,
      buscar: (async (_u: unknown, init: RequestInit) => {
        expect(new URLSearchParams(String(init.body)).get('scope')).toBe(
          PERMISSAO,
        );
        return new Response(
          JSON.stringify({ access_token: `t${++tokens}`, expires_in: 3600 }),
        );
      }) as typeof fetch,
    });
    s.relogio = () => new Date(agora);
    s.dmsId = () => dms;
    s.ouvindoDesde = new Date(INICIO - 60 * MIN);
    return s;
  };
  let api: AvisosAoMisterService;

  const LOJA = '00000000-0000-4000-8000-0000000000a1';
  const OUTRA = '00000000-0000-4000-8000-0000000000a2';
  const clique = (
    tenantId: string,
    o: { permissoes?: string[]; lojas?: string[]; emUso?: string } = {},
  ): CliqueGuardado => ({
    versao: 1,
    base: regem.base,
    emUso: o.emUso ?? LOJA,
    lojas: (o.lojas ?? [LOJA]).map((lojaId) => ({
      lojaId,
      nome: 'Loja de teste',
      prefixo: null,
      permissoes: o.permissoes ?? [...DO_TOTEM, PERMISSAO],
      ligacao: selarLigacao(
        { tenantId, unidadeId: null, tipo: 'regem' },
        lojaId,
        LIGACAO,
        CHAVE,
      ),
    })),
    conectadoEm: new Date(INICIO).toISOString(),
    conectadoPor: null,
  });
  /** Uma empresa ligada, com um totem que deu o último sinal agora. */
  const empresa = async (o: Parameters<typeof clique>[1] = {}) => {
    const e = await banco.empresa();
    await banco.clique(e.integracaoId, clique(e.tenantId, o));
    const totem = await banco.totem(e.tenantId, {
      ultimoHeartbeat: new Date(agora),
    });
    return { ...e, totem };
  };
  const passa = (min: number) => {
    agora += min * MIN;
  };

  beforeAll(async () => {
    vi.stubEnv(ENV_CHAVE_DOS_SEGREDOS, CHAVE.toString('base64'));
    await regem.subir();
    banco = abrir();
  });
  afterAll(async () => {
    await banco.limpar();
    await banco.fechar();
    await regem.descer();
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    vi.stubEnv('AVISOS_AO_MISTER', '1');
    await banco.limpar();
    agora = INICIO;
    tokens = 0;
    regem.chegou = [];
    regem.tortos = [];
    regem.responder = {};
    regem.agora = () => new Date(agora);
    regem.lojaId = LOJA;
    api = copiaDaApi();
  });
  afterEach(() => {
    expect(regem.tortos).toEqual([]);
  });

  it('começa depois de 10 minutos, repete de hora em hora com o mesmo `desde` e encerra quando volta', async () => {
    const e = await empresa();
    passa(10);
    await api.volta();
    expect(regem.chegou).toEqual([]);

    passa(1);
    await api.volta();
    expect(regem.chegou.map((c) => c.rota)).toEqual(['loja', 'propostas']);
    const primeiro = regem.chegou[1];
    expect(primeiro.ligacao).toBe(LIGACAO);
    expect(primeiro.token).toBe('Bearer t1');
    expect(primeiro.corpo).toMatchObject({
      chave: `gogem/totem/${LOJA}/${e.totem}`,
      empresa: EMPRESA,
      loja: LOJA,
    });
    expect(primeiro.corpo.fatos[1].valor).toBe(new Date(INICIO).toISOString());

    for (let i = 0; i < 29; i++) {
      passa(2);
      await api.volta();
    }
    expect(regem.envios()).toEqual(['aviso']);
    passa(2);
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
    const segundo = regem.chegou[2].corpo;
    expect(segundo.chave).toBe(primeiro.corpo.chave);
    expect(segundo.fatos[1].valor).toBe(primeiro.corpo.fatos[1].valor);
    expect(segundo.numero).not.toBe(primeiro.corpo.numero);
    expect(segundo.fatos[1].lido_em).toBe(new Date(agora).toISOString());

    await banco.sinal(e.totem, new Date(agora));
    await api.volta();
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'aviso', 'encerrar resolvido']);
    expect(regem.chegou.at(-1)!.corpo.chave).toBe(primeiro.corpo.chave);

    // Parou de novo: a mesma chave, com o `desde` novo.
    const voltou = new Date(agora).toISOString();
    passa(11);
    await api.volta();
    expect(regem.chegou.at(-1)!.corpo).toMatchObject({
      chave: primeiro.corpo.chave,
      fatos: [{}, { valor: voltou }, {}],
    });
  });

  it('a rede cai no encerrar: a volta seguinte encerra, mesmo com a API reiniciada', async () => {
    const e = await empresa();
    passa(11);
    await api.volta();
    await banco.sinal(e.totem, new Date(agora));
    regem.responder.encerrar = () => 'cai';
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido']);

    regem.responder = {};
    api = copiaDaApi();
    passa(2);
    await api.volta();
    await api.volta();
    expect(regem.envios()).toEqual([
      'aviso',
      'encerrar resolvido',
      'encerrar resolvido',
    ]);
  });

  it('a resposta do primeiro aviso se perde: repete com a mesma chave, e encerra o que talvez entrou', async () => {
    const e = await empresa();
    passa(11);
    regem.responder.propostas = () => 'cai';
    await api.volta();
    passa(2);
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
    await banco.sinal(e.totem, new Date(agora));
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'aviso', 'encerrar resolvido']);
  });

  it('403 permissão retirada: para na hora, apaga a fila e diz na tela, até um clique novo', async () => {
    const e = await empresa();
    await banco.totem(e.tenantId, { ultimoHeartbeat: new Date(agora) });
    passa(11);
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
    expect(
      resumoDoClique(await banco.clique(e.integracaoId)).avisosAoMister,
    ).toBe('ligados');

    passa(61);
    regem.responder.propostas = () => problema(403, 'permissao-retirada');
    await api.volta();
    expect(regem.envios()).toHaveLength(3);
    const guardado = await banco.clique(e.integracaoId);
    expect(guardado.mister.abertas).toEqual({});
    expect(resumoDoClique(guardado).avisosAoMister).toBe('sem_permissao');

    regem.responder = {};
    for (let i = 0; i < 30; i++) {
      passa(60);
      await api.volta();
    }
    expect(regem.envios()).toHaveLength(3);
  });

  it('a ligação que não vale mais para e pede para ligar de novo', async () => {
    const e = await empresa();
    passa(11);
    regem.responder.propostas = () => problema(401, 'ligacao-invalida');
    await api.volta();
    passa(120);
    await api.volta();
    expect(regem.envios()).toEqual(['aviso']);
    expect(
      resumoDoClique(await banco.clique(e.integracaoId)).avisosAoMister,
    ).toBe('parados');
  });

  it('404 sem o nome do problema: só no dia seguinte', async () => {
    await empresa();
    passa(11);
    regem.responder.propostas = () => ({ status: 404, corpo: {} });
    for (let i = 0; i < 24; i++) {
      await api.volta();
      passa(59);
    }
    expect(regem.envios()).toEqual(['aviso']);
    passa(30);
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
  });

  it('404 dos códigos: lê a loja de novo antes do próximo aviso', async () => {
    await empresa();
    passa(11);
    regem.responder.propostas = () => problema(404, 'nao-encontrado');
    await api.volta();
    regem.responder = {};
    passa(24 * 60 + 1);
    await api.volta();
    expect(regem.chegou.map((c) => c.rota)).toEqual([
      'loja',
      'propostas',
      'loja',
      'propostas',
    ]);
  });

  it('429: espera o que o Regem pediu, também para encerrar', async () => {
    const e = await empresa();
    passa(11);
    regem.responder.propostas = () =>
      problema(429, 'limite-de-chamadas', { 'retry-after': '900' });
    await api.volta();
    regem.responder = {};
    await banco.sinal(e.totem, new Date(agora));
    passa(8);
    await api.volta();
    expect(regem.envios()).toEqual(['aviso']);
    passa(8);
    await banco.sinal(e.totem, new Date(agora));
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido']);
  });

  it('o corpo recusado não vai de novo, e a mesma parada ainda é encerrada', async () => {
    const e = await empresa();
    passa(11);
    regem.responder.propostas = () => problema(422, 'regra-invalida');
    await api.volta();
    passa(180);
    await api.volta();
    expect(regem.envios()).toEqual(['aviso']);
    await banco.sinal(e.totem, new Date(agora));
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido']);
  });

  it('o token recusado é trocado uma vez, com assinatura nova', async () => {
    await empresa();
    passa(11);
    regem.responder.propostas = (c) =>
      c.token === 'Bearer t1' ? problema(401, 'token-invalido') : undefined;
    await api.volta();
    expect(
      regem.chegou.filter((c) => c.rota === 'propostas').map((c) => c.token),
    ).toEqual(['Bearer t1', 'Bearer t2']);

    regem.responder.propostas = () => problema(401, 'token-invalido');
    passa(61);
    await api.volta();
    passa(2);
    await api.volta();
    expect(regem.envios()).toHaveLength(4);
  });

  it('sem a permissão na resposta do clique, nada sai', async () => {
    const e = await empresa({ permissoes: DO_TOTEM });
    passa(11);
    await api.volta();
    expect(regem.chegou).toEqual([]);
    expect(
      resumoDoClique(await banco.clique(e.integracaoId)).avisosAoMister,
    ).toBe('sem_permissao');
  });

  it('com a chave desligada, nada sai, nada se consulta e a tela não muda', async () => {
    vi.stubEnv('AVISOS_AO_MISTER', '');
    const e = await empresa();
    passa(11);
    const consulta = vi.spyOn(banco.prisma.integracao, 'findMany');
    await api.volta();
    expect(consulta).not.toHaveBeenCalled();
    consulta.mockRestore();
    expect(regem.chegou).toEqual([]);
    expect(
      resumoDoClique(await banco.clique(e.integracaoId)),
    ).not.toHaveProperty('avisosAoMister');
  });

  it('não contam: o totem de revisão, o desativado e o que ainda não falou; o guardado encerra', async () => {
    const e = await empresa();
    const sinal = { ultimoHeartbeat: new Date(agora) };
    await banco.totem(e.tenantId, { ...sinal, nome: 'Revisão Google Play' });
    await banco.totem(e.tenantId, { ...sinal, ativo: false });
    await banco.totem(e.tenantId, { ultimoHeartbeat: null });
    passa(11);
    await api.volta();
    expect(regem.envios()).toEqual(['aviso']);
    passa(7 * 24 * 60);
    await api.volta();
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'encerrar cancelado']);
  });

  it('duas cópias da API na mesma volta mandam um aviso só', async () => {
    await empresa();
    const outra = copiaDaApi();
    passa(11);
    await Promise.all([api.volta(), outra.volta()]);
    await Promise.all([outra.volta(), api.volta()]);
    expect(regem.envios()).toEqual(['aviso']);
  });

  it('a empresa que falha não para as outras', async () => {
    const torta = await empresa();
    const c = clique(torta.tenantId);
    c.lojas[0].ligacao = 'v1.nao.abre';
    await banco.clique(torta.integracaoId, c);
    await empresa();
    passa(11);
    await api.volta();
    expect(regem.envios()).toEqual(['aviso']);
  });

  it('trocou a loja do Regem em uso: encerra na antiga e abre na nova', async () => {
    const e = await empresa({ lojas: [LOJA, OUTRA] });
    passa(11);
    await api.volta();
    const guardado = await banco.clique(e.integracaoId);
    await banco.clique(e.integracaoId, { ...guardado, emUso: OUTRA });
    regem.lojaId = OUTRA;
    await api.volta();
    await api.volta();
    expect(regem.envios()).toEqual(['aviso', 'encerrar cancelado', 'aviso']);
    expect(regem.chegou.at(-1)!.corpo).toMatchObject({
      loja: OUTRA,
      // A loja na chave: o Regem recusa a mesma chave vinda de outra loja.
      chave: `gogem/totem/${OUTRA}/${e.totem}`,
    });
  });
});

describe.skipIf(!URL_PG)('a coluna do clique — Postgres real', () => {
  const ENV = {
    GOGEM_REGEM_CLIQUE: 'true',
    GOGEM_REGEM_API_URL: 'https://regem.teste/api/v1',
    GOGEM_PAINEL_URL: 'https://painel.teste',
    DMS_ID_EMISSOR: 'https://id.teste/oidc',
    DMS_ID_APLICATIVO: 'app-gogem-de-teste',
    DMS_ID_SEGREDO: 'segredo-de-teste-123456',
    [ENV_CHAVE_DOS_SEGREDOS]: CHAVE.toString('base64'),
    AVISOS_AO_MISTER: '1',
  };
  let banco: Banco;
  beforeAll(async () => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    banco = bancoDePostgres();
    await banco.limpar();
  });
  afterAll(async () => {
    await banco.limpar();
    await banco.fechar();
    vi.unstubAllEnvs();
  });

  it('trocar a loja conserva o que a rotina guardou; o clique novo conserva só o que falta encerrar', async () => {
    const e = await banco.empresa();
    const loja = (lojaId: string) => ({
      lojaId,
      nome: lojaId,
      prefixo: null,
      permissoes: [...DO_TOTEM, PERMISSAO],
      ligacao: selarLigacao(
        { tenantId: e.tenantId, unidadeId: null, tipo: 'regem' },
        lojaId,
        LIGACAO,
        CHAVE,
      ),
    });
    const mister = {
      lojas: { l1: { parado: { motivo: 'ligacao-suspensa', em: '' } } },
      abertas: {
        'gogem/totem/x': {
          loja: 'l1',
          desde: '2027-03-05T22:00:00.000Z',
          enviadaEm: null,
        },
      },
      vez: 'v',
      vezAte: '2027-03-05T22:05:00.000Z',
    };
    await banco.clique(e.integracaoId, {
      versao: 1,
      base: ENV.GOGEM_REGEM_API_URL,
      emUso: 'l1',
      lojas: [loja('l1'), loja('l2')],
      conectadoEm: '',
      conectadoPor: null,
      mister,
    });
    const s = new RegemCliqueService(
      banco.prisma,
      new RegemConfigResolver(banco.prisma),
      {
        garantirRegistro: async () => ({ detalhe: '' }),
      } as unknown as RegemAvisosService,
    );
    await TenantContext.run({ tenantId: e.tenantId }, async () => {
      const tela = await s.escolher('l2');
      expect(tela).toMatchObject({
        emUso: { id: 'l2' },
        avisosAoMister: 'ligados',
      });
      expect(await banco.clique(e.integracaoId)).toMatchObject({
        emUso: 'l2',
        mister,
      });

      const novo = await (s as any).guardar(
        { userId: 'u1', tenantId: e.tenantId, email: '' },
        ENV.GOGEM_REGEM_API_URL,
        CHAVE,
        [
          {
            lojaId: 'l1',
            nome: 'l1',
            prefixo: null,
            permissoes: [...DO_TOTEM, PERMISSAO],
            ligacao: LIGACAO,
          },
        ],
      );
      expect(novo.clique.mister).toEqual({ abertas: mister.abertas });
      expect(novo.clique.lojas).toHaveLength(1);
      expect(novo.ativo).toBe(true);
    });
  });
});
