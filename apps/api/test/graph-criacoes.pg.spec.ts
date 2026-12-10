import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GraphCriacaoService } from '../src/integracoes/graph/graph-criacao.service';
import type { GraphPortaService } from '../src/integracoes/graph/graph-porta.service';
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
