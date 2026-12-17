import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { trocarEnderecosNoBanco } from '../src/midia/trocar-enderecos';

/**
 * A troca dos endereços dos arquivos contra um Postgres DE VERDADE (opt-in): texto, varchar, json e
 * jsonb trocam; a auditoria e a visão ficam; o endereço de outro Supabase (o do Regem) não muda; a
 * segunda passada não acha mais nada. Roda num esquema próprio, apagado no fim:
 *   MIDIA_PG_URL=postgresql://…/banco_descartavel npx vitest run test/midia-enderecos.pg.spec.ts
 */
const URL_BASE = process.env.MIDIA_PG_URL;
const ANTIGO = 'https://ref.supabase.co/storage/v1/object/public/gogem-midia/';
const NOVO = 'https://api.gogem.com.br/arquivos/';
const DO_REGEM =
  'https://outro.supabase.co/storage/v1/object/public/produtos/x.jpg';

describe.skipIf(!URL_BASE)('troca dos endereços — Postgres real', () => {
  const esquema = `midia_teste_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let base: PrismaClient;
  let db: PrismaClient;

  beforeAll(async () => {
    base = new PrismaClient({ datasources: { db: { url: URL_BASE } } });
    await base.$executeRawUnsafe(`create schema "${esquema}"`);
    const u = new URL(URL_BASE as string);
    u.searchParams.set('schema', esquema);
    db = new PrismaClient({ datasources: { db: { url: u.toString() } } });
    for (const sql of [
      'create table produtos (id int primary key, "imagemUrl" text)',
      'create table categorias (id int primary key, arte varchar(500))',
      'create table menu_versions (id int primary key, snapshot jsonb not null)',
      'create table aparencias (id int primary key, "descansoMidias" json not null)',
      'create table auditorias (id int primary key, detalhe text)',
      'create view vitrine as select * from produtos',
    ])
      await db.$executeRawUnsafe(sql);
    await db.$executeRawUnsafe(
      `insert into produtos values (1, $1), (2, $2), (3, null)`,
      `${ANTIGO}t/produtos/a.jpg`,
      DO_REGEM,
    );
    await db.$executeRawUnsafe(
      `insert into categorias values (1, $1)`,
      `${ANTIGO}t/produtos/c.png`,
    );
    await db.$executeRawUnsafe(
      `insert into menu_versions values (1, $1::jsonb)`,
      JSON.stringify({
        categorias: [
          {
            produtos: [
              { imagemUrl: `${ANTIGO}t/produtos/a.jpg` },
              { imagemUrl: DO_REGEM },
            ],
          },
        ],
      }),
    );
    await db.$executeRawUnsafe(
      `insert into aparencias values (1, $1::json)`,
      JSON.stringify([{ url: `${ANTIGO}t/carrossel-ia/v.mp4`, tipo: 'video' }]),
    );
    await db.$executeRawUnsafe(
      `insert into auditorias values (1, $1)`,
      `trocou a foto para ${ANTIGO}t/produtos/a.jpg`,
    );
  });

  afterAll(async () => {
    await db?.$disconnect();
    await base?.$executeRawUnsafe(`drop schema if exists "${esquema}" cascade`);
    await base?.$disconnect();
  });

  it('troca em texto, varchar, json e jsonb; a auditoria e o endereço do Regem ficam', async () => {
    const trocas = await trocarEnderecosNoBanco(db, ANTIGO, NOVO);
    expect(trocas).toEqual([
      { tabela: 'aparencias', coluna: 'descansoMidias', linhas: 1 },
      { tabela: 'categorias', coluna: 'arte', linhas: 1 },
      { tabela: 'menu_versions', coluna: 'snapshot', linhas: 1 },
      { tabela: 'produtos', coluna: 'imagemUrl', linhas: 1 },
    ]);

    const produtos = await db.$queryRawUnsafe<
      { id: number; imagemUrl: string | null }[]
    >('select id, "imagemUrl" from produtos order by id');
    expect(produtos).toEqual([
      { id: 1, imagemUrl: `${NOVO}t/produtos/a.jpg` },
      { id: 2, imagemUrl: DO_REGEM },
      { id: 3, imagemUrl: null },
    ]);
    const [menu] = await db.$queryRawUnsafe<{ snapshot: unknown }[]>(
      'select snapshot from menu_versions',
    );
    expect(menu.snapshot).toEqual({
      categorias: [
        {
          produtos: [
            { imagemUrl: `${NOVO}t/produtos/a.jpg` },
            { imagemUrl: DO_REGEM },
          ],
        },
      ],
    });
    const [ap] = await db.$queryRawUnsafe<{ m: string }[]>(
      'select "descansoMidias"::text as m from aparencias',
    );
    expect(JSON.parse(ap.m)).toEqual([
      { url: `${NOVO}t/carrossel-ia/v.mp4`, tipo: 'video' },
    ]);
    const [aud] = await db.$queryRawUnsafe<{ detalhe: string }[]>(
      'select detalhe from auditorias',
    );
    expect(aud.detalhe).toContain(ANTIGO);
  });

  it('a segunda passada não acha mais nada', async () => {
    expect(await trocarEnderecosNoBanco(db, ANTIGO, NOVO)).toEqual([]);
  });
});
