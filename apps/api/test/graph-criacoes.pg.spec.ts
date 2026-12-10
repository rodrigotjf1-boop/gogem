import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GraphCriacaoService } from '../src/integracoes/graph/graph-criacao.service';
import type { GraphPortaService } from '../src/integracoes/graph/graph-porta.service';
import { GraphVideoPoller } from '../src/integracoes/graph/graph-video.poller';
import type { MidiaService } from '../src/midia/midia.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { TenantContext } from '../src/tenant/tenant-context';

/**
 * A migration `20261210010000_graph_criacoes` ("Criar com IA" do carrossel, G2) contra um Postgres DE
 * VERDADE (opt-in): roda de novo sem erro (o container a aplica a cada subida — V3), a chave da
 * tentativa é única POR EMPRESA, o isolamento por empresa vale para a tabela nova, e as consultas do
 * serviço (a reserva, a lista, o descartar e a limpeza com `nulls first`) rodam no banco de verdade.
 * A porta do Graph e o armazenamento são dublês. Rodar num banco DESCARTÁVEL já migrado:
 *   GRAPH_PG_URL=postgresql://…/banco_descartavel npx vitest run test/graph-criacoes.pg.spec.ts
 * Apaga os tenants "graph-criacoes-…" desse banco.
 */
const URL = process.env.GRAPH_PG_URL;
const SQL = readFileSync(
  join(
    __dirname,
    '..',
    'prisma',
    'migrations',
    '20261210010000_graph_criacoes',
    'migration.sql',
  ),
  'utf8',
);
const comandos = SQL.split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n')
  .split(/;\s*\n/)
  .map((c) => c.trim())
  .filter(Boolean);

const JPG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(40, 1),
]);
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypisom'),
  Buffer.alloc(40, 4),
]);

/** Os comandos de uma migration (sem as linhas de comentário). */
function comandosDe(pasta: string): string[] {
  return readFileSync(
    join(__dirname, '..', 'prisma', 'migrations', pasta, 'migration.sql'),
    'utf8',
  )
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(/;\s*\n/)
    .map((c) => c.trim())
    .filter(Boolean);
}

describe.skipIf(!URL)('migration graph_criacoes — Postgres real', () => {
  let prisma: PrismaService;
  let tA = '';
  let tB = '';
  // Callback async: com o síncrono a consulta roda fora do contexto (ERR-031).
  const sistema = <T>(fn: () => Promise<T>) =>
    TenantContext.runAsSystem(async () => {
      const r = await fn();
      return r;
    });
  const naEmpresa = <T>(tenantId: string, fn: () => Promise<T>) =>
    TenantContext.run({ tenantId, userId: 'u1' }, async () => {
      const r = await fn();
      return r;
    });
  const linha = (tenantId: string, chave: string) => ({
    tenantId,
    chave,
    tipo: 'imagem',
    ferramenta: 'criar_imagem',
    situacao: 'feita',
    pedidoHash: 'h',
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prisma = new PrismaService();
    await prisma.$connect();
    await sistema(async () => {
      const velhos = await prisma.tenant.findMany({
        where: { nome: { startsWith: 'graph-criacoes-' } },
        select: { id: true },
      });
      const tids = velhos.map((t) => t.id);
      await prisma.graphCriacao.deleteMany({
        where: { tenantId: { in: tids } },
      });
      await prisma.tenant.deleteMany({ where: { id: { in: tids } } });
      tA = (await prisma.tenant.create({ data: { nome: 'graph-criacoes-a' } }))
        .id;
      tB = (await prisma.tenant.create({ data: { nome: 'graph-criacoes-b' } }))
        .id;
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('roda de novo sem erro (idempotente)', async () => {
    expect(comandos).toHaveLength(3);
    for (const c of comandos) await prisma.$executeRawUnsafe(c);
  });

  it('a chave é única por empresa (outra empresa usa a mesma)', async () => {
    await sistema(async () => {
      await prisma.graphCriacao.create({ data: linha(tA, 'chave-unica-1') });
      await expect(
        prisma.graphCriacao.create({ data: linha(tA, 'chave-unica-1') }),
      ).rejects.toMatchObject({ code: 'P2002' });
      await prisma.graphCriacao.create({ data: linha(tB, 'chave-unica-1') });
    });
  });

  it('o isolamento por empresa vale para a tabela nova', async () => {
    const deA = await naEmpresa(tA, () => prisma.graphCriacao.findMany({}));
    expect(deA.length).toBeGreaterThan(0);
    expect(deA.every((c) => c.tenantId === tA)).toBe(true);
    // o create dentro da empresa grava a empresa do contexto
    const criada = await naEmpresa(tB, () =>
      prisma.graphCriacao.create({ data: linha(tB, 'pelo-contexto-1') }),
    );
    expect(criada.tenantId).toBe(tB);
  });

  it('o serviço de verdade no banco: cria, repete sem cobrar, lista, descarta e limpa', async () => {
    const chamar = vi.fn(async () => ({
      tipoArquivo: 'imagem',
      mimeType: 'image/jpeg',
      imagemBase64: JPG.toString('base64'),
      franquia: { usados: 1, total: 100 },
    }));
    const porta = {
      config: () => ({ ligado: true, endereco: 'https://graph.teste/mcp' }),
      ligacaoViva: async () => ({ id: 'l1', segredoCifrado: 'x' }),
      abrirSegredo: () => 'segredo',
      cliente: () => ({ chamar }),
      marcarDesligadaPeloGraph: async () => undefined,
    };
    const apagados: string[] = [];
    const midia = {
      uploadBinario: async (key: string) => `https://cdn.teste/${key}`,
      apagar: async (key: string) => {
        apagados.push(key);
      },
    };
    const servico = new GraphCriacaoService(
      prisma,
      porta as unknown as GraphPortaService,
      midia as unknown as MidiaService,
    );
    const quem = { userId: 'u1', tenantId: tA };
    const dados = (chave: string) =>
      JSON.stringify({
        origem: 'sem',
        pedido: 'Fundo escuro com brasa',
        formato: '9:16',
        chave,
      });

    await naEmpresa(tA, async () => {
      const a = await servico.criarImagem(quem, dados('servico-pg-1'), []);
      const deNovo = await servico.criarImagem(quem, dados('servico-pg-1'), []);
      expect(deNovo.criacao.id).toBe(a.criacao.id);
      expect(chamar).toHaveBeenCalledTimes(1);
      await servico.criarImagem(quem, dados('servico-pg-2'), []);

      const lista = await servico.listar(quem);
      expect(lista.criacoes.map((c) => c.url)).toContain(a.criacao.url);

      await servico.descartar(quem, a.criacao.id);
      expect(apagados).toEqual([`${tA}/carrossel-ia/${a.criacao.id}.jpg`]);
      const depois = await servico.listar(quem);
      expect(depois.criacoes.map((c) => c.id)).not.toContain(a.criacao.id);
    });

    // a vencida (8 dias) perde o arquivo na limpeza
    await sistema(() =>
      prisma.graphCriacao.updateMany({
        where: { tenantId: tA, chave: 'servico-pg-2' },
        data: { criadaEm: new Date(Date.now() - 8 * 24 * 3_600_000) },
      }),
    );
    await naEmpresa(tA, () => servico.limpar(tA));
    const vencida = await sistema(() =>
      prisma.graphCriacao.findFirst({
        where: { tenantId: tA, chave: 'servico-pg-2' },
      }),
    );
    expect(vencida).toMatchObject({ url: null, chaveArmazenamento: null });
    expect(apagados).toHaveLength(2);
  });
});

/**
 * A migration `20261210020000_graph_criacoes_video` (G3) contra o Postgres de verdade: roda de novo
 * sem erro, as colunas e o índice existem, e o vídeo anda no banco de verdade — a vez da consulta pela
 * gravação condicional na data (a lista e a rotina juntas consultam uma vez só), o vídeo da loja até
 * a capa, a rotina que acha as empresas com vídeo em andamento, e a limpeza do MP4 e da capa.
 */
describe.skipIf(!URL)('migration graph_criacoes_video — Postgres real', () => {
  let prisma: PrismaService;
  let tA = '';
  let tB = '';
  const TAREFA = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
  const TAREFA_CAPA = '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b';
  const sistema = <T>(fn: () => Promise<T>) =>
    TenantContext.runAsSystem(async () => {
      const r = await fn();
      return r;
    });
  const naEmpresa = <T>(tenantId: string, fn: () => Promise<T>) =>
    TenantContext.run({ tenantId, userId: 'u1' }, async () => {
      const r = await fn();
      return r;
    });

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prisma = new PrismaService();
    await prisma.$connect();
    await sistema(async () => {
      const velhos = await prisma.tenant.findMany({
        where: { nome: { startsWith: 'graph-video-' } },
        select: { id: true },
      });
      const tids = velhos.map((t) => t.id);
      await prisma.graphCriacao.deleteMany({
        where: { tenantId: { in: tids } },
      });
      await prisma.tenant.deleteMany({ where: { id: { in: tids } } });
      tA = (await prisma.tenant.create({ data: { nome: 'graph-video-a' } })).id;
      tB = (await prisma.tenant.create({ data: { nome: 'graph-video-b' } })).id;
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('roda de novo sem erro; as colunas e o índice existem', async () => {
    const comandos = comandosDe('20261210020000_graph_criacoes_video');
    expect(comandos).toHaveLength(7);
    for (const c of comandos) await prisma.$executeRawUnsafe(c);
    const colunas = await prisma.$queryRawUnsafe<
      { column_name: string; data_type: string }[]
    >(
      `select column_name, data_type from information_schema.columns
        where table_schema = current_schema() and table_name = 'graph_criacoes'
          and column_name in ('tarefa','etapa','consultadaEm','capaUrl','capaChave','duracaoMs')
        order by column_name`,
    );
    expect(colunas).toEqual([
      { column_name: 'capaChave', data_type: 'text' },
      { column_name: 'capaUrl', data_type: 'text' },
      { column_name: 'consultadaEm', data_type: 'timestamp without time zone' },
      { column_name: 'duracaoMs', data_type: 'integer' },
      { column_name: 'etapa', data_type: 'text' },
      { column_name: 'tarefa', data_type: 'text' },
    ]);
    const indices = await prisma.$queryRawUnsafe<{ indexname: string }[]>(
      `select indexname from pg_indexes
        where schemaname = current_schema() and tablename = 'graph_criacoes'
          and indexname = 'graph_criacoes_situacao_tipo_idx'`,
    );
    expect(indices).toHaveLength(1);
  });

  function montarServico() {
    const chamar = vi.fn();
    const porta = {
      config: () => ({
        ligado: true,
        endereco: 'https://graph.teste/mcp',
        origem: 'https://graph.teste',
      }),
      ligacaoViva: async () => ({ id: 'l1', segredoCifrado: 'x' }),
      abrirSegredo: () => 'segredo',
      cliente: () => ({ chamar }),
      marcarDesligadaPeloGraph: async () => undefined,
    };
    const guardados = new Map<string, Buffer>();
    const midia = {
      uploadBinario: async (key: string, b: Buffer) => {
        guardados.set(key, b);
        return `https://cdn.teste/${key}`;
      },
      apagar: async (key: string) => {
        guardados.delete(key);
      },
      ler: async (key: string) => guardados.get(key) ?? null,
    };
    const servico = new GraphCriacaoService(
      prisma,
      porta as unknown as GraphPortaService,
      midia as unknown as MidiaService,
    );
    servico.baixar = async () => ({ bytes: JPG, mimeType: 'image/jpeg' });
    servico.baixarArquivo = async (url) =>
      url.endsWith('.jpg')
        ? { bytes: JPG, mimeType: 'image/jpeg' }
        : { bytes: MP4, mimeType: 'video/mp4' };
    return { servico, chamar, guardados, porta };
  }
  const pronto = (link: string) => ({
    situacao: 'pronto',
    resultado: { link, duracaoSegundos: 6 },
  });
  /** A última consulta foi há 20 s: a próxima pode ler. */
  const passouAVez = (tenantId: string) =>
    sistema(() =>
      prisma.graphCriacao.updateMany({
        where: { tenantId, consultadaEm: { not: null } },
        data: { consultadaEm: new Date(Date.now() - 20_000) },
      }),
    );

  it('o vídeo da loja no banco: a vez da consulta é de um só, o MP4, a capa e a linha feita', async () => {
    const { servico, chamar, guardados } = montarServico();
    const quem = { userId: 'u1', tenantId: tA };
    chamar.mockResolvedValueOnce({ tarefa: TAREFA, situacao: 'processando' });
    const r = await naEmpresa(tA, () =>
      servico.ajustarVideoDaLoja(
        quem,
        JSON.stringify({
          inicio: 0,
          fim: 6,
          encaixe: 'preencher',
          formato: '1:1',
          chave: 'video-loja-pg-1',
        }),
        { buffer: MP4, mimetype: 'video/mp4', size: MP4.length },
      ),
    );
    expect(r.criacao).toMatchObject({ situacao: 'criando', formato: '1:1' });

    // a lista e a rotina juntas: uma consulta só (a vez pela data da última consulta)
    await passouAVez(tA);
    chamar.mockResolvedValue({ tarefa: TAREFA, situacao: 'processando' });
    await naEmpresa(tA, () =>
      Promise.all([
        servico.atualizarEmAndamento(tA),
        servico.atualizarEmAndamento(tA),
      ]),
    );
    expect(
      chamar.mock.calls.filter((c) => c[0] === 'consultar_criacao'),
    ).toHaveLength(1);

    chamar.mockReset();
    await passouAVez(tA);
    chamar.mockResolvedValueOnce(pronto('https://graph.teste/r/v.mp4'));
    chamar.mockResolvedValueOnce({ tarefa: TAREFA_CAPA });
    await naEmpresa(tA, () => servico.atualizarEmAndamento(tA));
    await passouAVez(tA);
    chamar.mockResolvedValueOnce(pronto('https://graph.teste/r/q.jpg'));
    await naEmpresa(tA, () => servico.atualizarEmAndamento(tA));

    const linha = await sistema(() =>
      prisma.graphCriacao.findFirst({
        where: { tenantId: tA, chave: 'video-loja-pg-1' },
      }),
    );
    expect(linha).toMatchObject({
      situacao: 'feita',
      etapa: null,
      tarefa: null,
      mimeType: 'video/mp4',
      duracaoMs: 6000,
      chaveArmazenamento: `${tA}/carrossel-ia/${linha?.id}.mp4`,
      capaChave: `${tA}/carrossel-ia/${linha?.id}-capa.jpg`,
    });
    expect(guardados.size).toBe(2);
    const lista = await naEmpresa(tA, () => servico.listar(quem));
    expect(lista.criacoes[0]).toMatchObject({
      tipo: 'video',
      situacao: 'feita',
      duracaoSegundos: 6,
    });

    // vencida e fora do carrossel: a limpeza tira o MP4 e a capa
    await sistema(() =>
      prisma.graphCriacao.updateMany({
        where: { id: linha?.id },
        data: { criadaEm: new Date(Date.now() - 8 * 24 * 3_600_000) },
      }),
    );
    await naEmpresa(tA, () => servico.limpar(tA));
    expect(guardados.size).toBe(0);
    const limpa = await sistema(() =>
      prisma.graphCriacao.findFirst({ where: { id: linha?.id } }),
    );
    expect(limpa).toMatchObject({
      url: null,
      chaveArmazenamento: null,
      capaUrl: null,
      capaChave: null,
    });
  });

  it('a rotina acha cada empresa com vídeo em andamento uma vez, e só as que estão na janela', async () => {
    const { servico, chamar } = montarServico();
    const linha = (tenantId: string, chave: string, o = {}) => ({
      tenantId,
      chave,
      tipo: 'video',
      ferramenta: 'criar_video',
      situacao: 'criando',
      pedidoHash: 'h',
      etapa: 'video',
      tarefa: TAREFA,
      ...o,
    });
    await sistema(async () => {
      await prisma.graphCriacao.createMany({
        data: [
          linha(tA, 'rotina-a1'),
          linha(tA, 'rotina-a2'),
          linha(tB, 'rotina-b1'),
          linha(tB, 'rotina-b-velha', {
            criadaEm: new Date(Date.now() - 27 * 3_600_000),
          }),
          linha(tB, 'rotina-b-sem-etapa', { etapa: null }),
        ],
      });
    });
    const vistas: string[] = [];
    const criacoes = {
      atualizarEmAndamento: vi.fn(async (t: string) => {
        vistas.push(t);
      }),
    };
    const poller = new GraphVideoPoller(
      prisma,
      { config: () => ({ ligado: true }) } as unknown as GraphPortaService,
      criacoes as unknown as GraphCriacaoService,
    );
    await poller.passada();
    expect(vistas.filter((t) => t === tA)).toHaveLength(1);
    expect(vistas.filter((t) => t === tB)).toHaveLength(1);

    // e o serviço de verdade, pela rotina: consulta os vídeos da empresa no contexto dela
    chamar.mockResolvedValue({ tarefa: TAREFA, situacao: 'processando' });
    const deVerdade = new GraphVideoPoller(
      prisma,
      { config: () => ({ ligado: true }) } as unknown as GraphPortaService,
      servico,
    );
    await deVerdade.passada();
    const consultadas = await sistema(() =>
      prisma.graphCriacao.findMany({
        where: {
          tenantId: { in: [tA, tB] },
          chave: { startsWith: 'rotina-' },
          consultadaEm: { not: null },
        },
        select: { chave: true },
        orderBy: { chave: 'asc' },
      }),
    );
    expect(consultadas.map((c) => c.chave)).toEqual([
      'rotina-a1',
      'rotina-a2',
      'rotina-b1',
    ]);
  });
});
