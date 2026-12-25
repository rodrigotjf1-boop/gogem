import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConferenciaRegistro } from '../src/pagamentos/conferencia-registro.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { TenantContext } from '../src/tenant/tenant-context';

/**
 * A conferência dos pagamentos do totem contra um Postgres DE VERDADE (opt-in): a migration roda de
 * novo sem erro e traz o passado certo; e as gravações condicionais que seguram as corridas
 * ("aprovado" × "o totem desistiu", duas rotinas na mesma linha, a notícia que chega no meio).
 * Rodar num banco DESCARTÁVEL já migrado (`prisma migrate deploy`):
 *   CONFERENCIA_PG_URL=postgresql://…/banco_descartavel?schema=public npx vitest run test/conferencia-pagamento.pg.spec.ts
 * Apaga as empresas "conferencia-…" desse banco, com tudo o que é delas.
 */
const URL = process.env.CONFERENCIA_PG_URL;
const SQL = readFileSync(
  join(
    __dirname,
    '..',
    'prisma',
    'migrations',
    '20261225000000_pagamento_conferencias',
    'migration.sql',
  ),
  'utf8',
);
/** Os comandos da migration, um por vez (o Prisma não manda vários num comando preparado). */
const comandos = SQL.split(/\r?\n/)
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n')
  .split(/;\s*\n/)
  .map((c) => c.trim())
  .filter(Boolean);

const DIA = 24 * 60 * 60_000;
const haDias = (n: number) => new Date(Date.now() - n * DIA);

describe.skipIf(!URL)('conferência dos pagamentos — Postgres real', () => {
  let prisma: PrismaService;
  let registro: ConferenciaRegistro;
  let a = '';
  let b = '';

  const da = <T>(tenantId: string, fn: () => Promise<T>) =>
    TenantContext.run({ tenantId }, async () => await fn());
  const conferencias = (tenantId: string) =>
    da(tenantId, () =>
      prisma.pagamentoConferencia.findMany({ orderBy: { orderId: 'asc' } }),
    );
  const linha = (tenantId: string, orderId: string) =>
    da(tenantId, () =>
      prisma.pagamentoConferencia.findFirstOrThrow({ where: { orderId } }),
    );
  const migrar = async () => {
    for (const c of comandos) await prisma.$executeRawUnsafe(c);
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prisma = new PrismaService();
    await prisma.$connect();
    registro = new ConferenciaRegistro(prisma);
    await TenantContext.runAsSystem(async () => {
      await prisma.tenant.deleteMany({
        where: { nome: { startsWith: 'conferencia-' } },
      });
      a = (await prisma.tenant.create({ data: { nome: 'conferencia-a' } })).id;
      b = (await prisma.tenant.create({ data: { nome: 'conferencia-b' } })).id;
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('a migration roda de novo sem erro (o contêiner a aplica a cada subida)', async () => {
    expect(comandos).toHaveLength(11);
    await migrar();
    await migrar();
  });

  it('traz o passado: os estornos a confirmar e as cobranças não pagas — sem devolver nada sozinha', async () => {
    const cartao = (
      orderId: string,
      status: string,
      dias: number,
      mais: { intentId?: string | null; paymentId?: string | null } = {},
    ) => ({
      tenantId: a,
      orderId,
      deviceId: 'POINT-1',
      amountCents: 1000,
      status,
      intentId: `int-${orderId}`,
      createdAt: haDias(dias),
      ...mais,
    });
    const pix = (
      orderId: string,
      status: string,
      dias: number,
      psp = 'mercadopago',
    ) => ({
      tenantId: a,
      orderId,
      amountCents: 1000,
      status,
      psp,
      pspRef: `ref-${orderId}`,
      createdAt: haDias(dias),
    });
    await da(a, () =>
      prisma.pointPayment.createMany({
        data: [
          cartao('c-devolvido', 'refunded', 80, { paymentId: 'p1' }),
          cartao('c-devolvido-antigo', 'refunded', 95, { paymentId: 'p2' }),
          cartao('c-devolvido-sem-numero', 'refunded', 1),
          cartao('c-vendido', 'approved', 1, { paymentId: 'p3' }),
          cartao('c-cancelado', 'cancelled', 29),
          cartao('c-cancelado-antigo', 'cancelled', 31),
          cartao('c-nem-acendeu', 'error', 1, { intentId: null }),
          cartao('teste-1', 'pending', 1),
        ],
      }),
    );
    await da(a, () =>
      prisma.pixCharge.createMany({
        data: [
          pix('x-devolvido', 'refunded', 80),
          pix('x-vencido', 'expired', 29),
          pix('x-vencido-antigo', 'expired', 31),
          pix('x-de-bancada', 'refunded', 1, 'sandbox'),
        ],
      }),
    );

    await migrar();
    await migrar(); // de novo: nada em dobro

    const linhas = await conferencias(a);
    expect(
      linhas.map((l) => [l.orderId, l.meio, l.estornoStatus, l.desfecho]),
    ).toEqual([
      ['c-cancelado', 'point', null, null],
      ['c-devolvido', 'point', 'pedido', null],
      ['x-devolvido', 'pix', 'pedido', null],
      ['x-vencido', 'pix', null, null],
    ]);
    // "avisado" preenchido = a rotina só avisa. É o que impede devolver sozinha o que a loja já
    // pode ter resolvido no balcão.
    expect(linhas.every((l) => l.avisadoEm && !l.desistiuEm)).toBe(true);
  });

  it('a migration de novo não desfaz o que a rotina já decidiu', async () => {
    const c = await linha(a, 'c-cancelado');
    await da(a, () => registro.encerrar(c, 'sem_cobranca'));
    await migrar();
    expect((await linha(a, 'c-cancelado')).desfecho).toBe('sem_cobranca');
  });

  it('as regras da tabela recusam o valor que o código não conhece', async () => {
    for (const mudanca of [
      `"meio" = 'cheque'`,
      `"desfecho" = 'perdido'`,
      `"estornoStatus" = 'talvez'`,
    ]) {
      await expect(
        prisma.$executeRawUnsafe(
          `update "pagamento_conferencias" set ${mudanca} where "tenantId" = '${a}'`,
        ),
        mudanca,
      ).rejects.toThrow(/check/i);
    }
  });

  it('A CORRIDA: "aprovado" e "o totem desistiu" ao mesmo tempo — só uma das duas vale', async () => {
    for (let i = 0; i < 25; i++) {
      const orderId = `corrida-${i}`;
      await da(a, () =>
        registro.abrir({ orderId, meio: 'point', amountCents: 1000 }),
      );
      const [avisou, desistiu] = await Promise.all([
        da(a, () => registro.avisar(orderId)),
        da(a, () => registro.desistir(orderId, 'cancelou')),
      ]);
      expect(avisou !== desistiu, orderId).toBe(true);
      const c = await linha(a, orderId);
      expect([!!c.avisadoEm, !!c.desistiuEm], orderId).toEqual([
        avisou,
        desistiu,
      ]);
    }
  });

  it('a mesma cobrança aberta duas vezes ao mesmo tempo dá uma linha só', async () => {
    const abrir = () =>
      da(a, () =>
        registro.abrir({ orderId: 'dobro', meio: 'pix', amountCents: 1000 }),
      );
    await Promise.all([abrir(), abrir(), abrir(), abrir()]);
    const r = (await conferencias(a)).filter((l) => l.orderId === 'dobro');
    expect(r).toHaveLength(1);
  });

  it('dez rotinas na mesma linha: UMA a leva', async () => {
    await da(a, () =>
      registro.abrir({ orderId: 'fila', meio: 'point', amountCents: 1000 }),
    );
    const c = await linha(a, 'fila');
    const r = await Promise.all(
      Array.from({ length: 10 }, () => da(a, () => registro.pegar(c, 60_000))),
    );
    expect(r.filter(Boolean)).toHaveLength(1);
  });

  it('a notícia que chega durante a conferida não é apagada por quem estava olhando', async () => {
    await da(a, async () => {
      await registro.abrir({
        orderId: 'noticia',
        meio: 'point',
        amountCents: 1000,
      });
      const c = await registro.pegar(await linha(a, 'noticia'), 60_000);
      await registro.desistir('noticia', 'o totem cancelou');
      await registro.encerrar(c!, 'sem_cobranca'); // olhava o retrato de antes
    });
    expect((await linha(a, 'noticia')).desfecho).toBeNull();

    // Sem notícia no meio, o recibo do empréstimo volta igual do banco e a linha encerra.
    await da(a, async () => {
      const c = await registro.pegar(await linha(a, 'noticia'), 60_000);
      await registro.encerrar(c!, 'sem_cobranca');
    });
    expect((await linha(a, 'noticia')).desfecho).toBe('sem_cobranca');
  });

  it('duas empresas com o mesmo número de pedido: uma não mexe na outra', async () => {
    for (const t of [a, b]) {
      await da(t, () =>
        registro.abrir({ orderId: 'igual', meio: 'pix', amountCents: 1000 }),
      );
    }
    await da(a, () => registro.desistir('igual', 'cancelou'));
    expect(await da(b, () => registro.avisar('igual'))).toBe(true);
    expect((await linha(a, 'igual')).avisadoEm).toBeNull();
    expect((await linha(b, 'igual')).desistiuEm).toBeNull();
  });
});
