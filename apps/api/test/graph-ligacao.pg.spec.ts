import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service';
import { TenantContext } from '../src/tenant/tenant-context';

/**
 * A migration `20261210000000_graph_ligacao` (DMS Graph, G1) contra um Postgres DE VERDADE (opt-in):
 * ela roda de novo sem erro (o container a aplica a cada subida — V3), o CNPJ da empresa grava, e o
 * índice único PARCIAL deixa só UMA ligação viva por empresa (as desligadas ficam). Rodar num banco
 * DESCARTÁVEL já migrado (`prisma migrate deploy`):
 *   GRAPH_PG_URL=postgresql://…/banco_descartavel npx vitest run test/graph-ligacao.pg.spec.ts
 * Apaga os tenants "graph-…" desse banco.
 */
const URL = process.env.GRAPH_PG_URL;
const SQL = readFileSync(
  join(
    __dirname,
    '..',
    'prisma',
    'migrations',
    '20261210000000_graph_ligacao',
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

describe.skipIf(!URL)('migration graph_ligacao — Postgres real', () => {
  let prisma: PrismaService;
  let tenantId = '';
  // Callback async: com o síncrono a consulta roda fora do contexto (ERR-031).
  const sistema = <T>(fn: () => Promise<T>) =>
    TenantContext.runAsSystem(async () => {
      const r = await fn();
      return r;
    });
  const ligacao = (n: number) => ({
    tenantId,
    segredoCifrado: `v1.cifrado-${n}`,
    prefixo: `dms_lg_graph_${n}`,
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prisma = new PrismaService();
    await prisma.$connect();
    await sistema(async () => {
      const velhos = await prisma.tenant.findMany({
        where: { nome: { startsWith: 'graph-' } },
        select: { id: true },
      });
      const tids = velhos.map((t) => t.id);
      await prisma.graphLigacao.deleteMany({
        where: { tenantId: { in: tids } },
      });
      await prisma.graphCliquePedido.deleteMany({
        where: { tenantId: { in: tids } },
      });
      await prisma.tenant.deleteMany({ where: { id: { in: tids } } });
      tenantId = (await prisma.tenant.create({ data: { nome: 'graph-a' } })).id;
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('roda de novo sem erro (idempotente)', async () => {
    expect(comandos.length).toBeGreaterThanOrEqual(7);
    for (const c of comandos) await prisma.$executeRawUnsafe(c);
  });

  it('o CNPJ da empresa grava e lê', async () => {
    await sistema(async () => {
      await prisma.tenant.update({
        where: { id: tenantId },
        data: { cnpj: '00000000000000' },
      });
      const t = await prisma.tenant.findUnique({ where: { id: tenantId } });
      expect(t?.cnpj).toBe('00000000000000');
    });
  });

  it('uma ligação viva por empresa; as desligadas ficam', async () => {
    await sistema(async () => {
      const primeira = await prisma.graphLigacao.create({ data: ligacao(1) });
      await expect(
        prisma.graphLigacao.create({ data: ligacao(2) }),
      ).rejects.toMatchObject({ code: 'P2002' });
      await prisma.graphLigacao.update({
        where: { id: primeira.id },
        data: { revogadaEm: new Date(), revogadaOrigem: 'troca' },
      });
      await prisma.graphLigacao.create({ data: ligacao(3) });
      // a troca em lote, como o serviço faz: derruba a viva e cria a nova na mesma transação
      await prisma.$transaction([
        prisma.graphLigacao.updateMany({
          where: { tenantId, revogadaEm: null },
          data: { revogadaEm: new Date(), revogadaOrigem: 'troca' },
        }),
        prisma.graphLigacao.create({ data: ligacao(4) }),
      ]);
      const todas = await prisma.graphLigacao.findMany({
        where: { tenantId },
      });
      expect(todas).toHaveLength(3);
      expect(todas.filter((l) => l.revogadaEm === null)).toHaveLength(1);
      expect(todas.find((l) => l.revogadaEm === null)?.prefixo).toBe(
        'dms_lg_graph_4',
      );
      expect(todas[0].permissoes).toEqual([]);
    });
  });

  it('o pedido do clique: o resumo do state é único', async () => {
    await sistema(async () => {
      const dados = {
        tenantId,
        usuarioId: 'u1',
        estadoHash: `hash-${tenantId}`,
        verificadorCifrado: 'v1.x',
        venceEm: new Date(Date.now() + 600_000),
      };
      await prisma.graphCliquePedido.create({ data: dados });
      await expect(
        prisma.graphCliquePedido.create({ data: dados }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });
  });
});
