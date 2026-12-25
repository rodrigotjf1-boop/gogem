import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeviceUser } from '../src/auth/device-token.guard';
import { DispositivoDeviceController } from '../src/dispositivo/dispositivo-device.controller';
import { DispositivoService } from '../src/dispositivo/dispositivo.service';
import { HeartbeatDto } from '../src/dispositivo/dto/heartbeat.dto';
import { AtualizacaoTotemService } from '../src/kiosk-release/atualizacao-totem.service';
import { KioskReleaseService } from '../src/kiosk-release/kiosk-release.service';
import type { MidiaService } from '../src/midia/midia.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { TenantContext } from '../src/tenant/tenant-context';

/**
 * A vez de atualizar contra um Postgres DE VERDADE (opt-in): a migration roda de novo sem erro, o
 * índice parcial decide a corrida entre os totens e a lista do console sai sem segredo. Rodar num
 * banco DESCARTÁVEL já migrado (`prisma migrate deploy`):
 *   ATUALIZACAO_PG_URL=postgresql://…/banco_descartavel?schema=public npx vitest run test/atualizacao-totem.pg.spec.ts
 * Apaga as versões e os tenants "vez-…" desse banco.
 */
const URL = process.env.ATUALIZACAO_PG_URL;
/** O mesmo ValidationPipe do main.ts: o banco recebe o sinal como a API o entrega. */
const entrada = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});
const SQL = readFileSync(
  join(
    __dirname,
    '..',
    'prisma',
    'migrations',
    '20261225010000_atualizacoes_totem',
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

describe.skipIf(!URL)('a vez de atualizar — Postgres real', () => {
  let prisma: PrismaService;
  let porta: DispositivoDeviceController;
  let vez: AtualizacaoTotemService;
  let loja: string;
  let totens: string[];
  const VERSAO = 990_046;

  const sistema = <T>(fn: () => Promise<T>) =>
    TenantContext.runAsSystem(async () => {
      const r = await fn();
      return r;
    });
  const limpar = () =>
    sistema(async () => {
      await prisma.dispositivo.deleteMany({
        where: { nome: { startsWith: 'vez-' } },
      });
      await prisma.tenant.deleteMany({
        where: { nome: { startsWith: 'vez-' } },
      });
      await prisma.kioskRelease.deleteMany({ where: { versionCode: VERSAO } });
    });
  const sinal = (deviceId: string, build: number, mais = {}) =>
    TenantContext.run({ tenantId: loja }, async () => {
      const corpo = {
        impressoraOk: true,
        appVersao: `0.6.14+${build}`,
        atualizacao: {
          modo: 'silencioso',
          situacao: 'pronta',
          ligadoHaSeg: 700,
          versionCode: VERSAO,
          pedeVez: true,
          ...mais,
        },
      };
      const dto = (await entrada.transform(corpo, {
        type: 'body',
        metatype: HeartbeatDto,
      })) as HeartbeatDto;
      const r = await porta.heartbeat({ deviceId } as DeviceUser, dto);
      return r.atualizacao;
    });

  beforeAll(async () => {
    process.env.DATABASE_URL = URL;
    prisma = new PrismaService();
    await prisma.$connect();
    await limpar();
    const releases = new KioskReleaseService(prisma, {} as MidiaService);
    vez = new AtualizacaoTotemService(prisma, releases);
    porta = new DispositivoDeviceController(
      new DispositivoService(prisma),
      vez,
    );
    await sistema(async () => {
      loja = (await prisma.tenant.create({ data: { nome: 'vez-loja' } })).id;
      totens = [];
      for (let i = 1; i <= 8; i++) {
        const d = await prisma.dispositivo.create({
          data: {
            tenantId: loja,
            nome: `vez-${i}`,
            pareado: true,
            tokenHash: `sha256:vez-${i}`,
          },
        });
        totens.push(d.id);
      }
      await prisma.kioskRelease.create({
        data: {
          versionCode: VERSAO,
          versionName: '9.9.9',
          apkUrl: 'https://exemplo/a.apk',
          sha256: 'a'.repeat(64),
        },
      });
    });
  });
  afterAll(async () => {
    await limpar();
    await prisma.$disconnect();
  });

  it('a migration roda de novo sem erro', async () => {
    for (const c of comandos) await prisma.$executeRawUnsafe(c);
    expect(comandos).toHaveLength(7);
  });

  it('oito totens pedindo juntos, dez vezes: a vez é sempre de um só', async () => {
    for (let rodada = 0; rodada < 10; rodada++) {
      await sistema(() =>
        prisma.atualizacaoTotem.deleteMany({ where: { tenantId: loja } }),
      );
      const r = await Promise.all(totens.map((id) => sinal(id, 45)));
      expect(r.filter((x) => x.vez)).toHaveLength(1);
      const comAVez = await sistema(() =>
        prisma.atualizacaoTotem.count({
          where: { tenantId: loja, situacao: 'instalando' },
        }),
      );
      expect(comAVez).toBe(1);
    }
  });

  it('o mesmo totem pedindo em paralelo não quebra nem perde a vez', async () => {
    await sistema(() =>
      prisma.atualizacaoTotem.deleteMany({ where: { tenantId: loja } }),
    );
    const r = await Promise.all([1, 2, 3, 4].map(() => sinal(totens[0], 45)));
    expect(r.some((x) => x.vez)).toBe(true);
    expect(await sinal(totens[0], 45)).toEqual({ vez: true, motivo: null });
  });

  it('depois da troca, a venda do primeiro libera o segundo', async () => {
    await sinal(totens[0], VERSAO, { pedeVez: false });
    expect((await sinal(totens[1], 45)).motivo).toBe(
      'esperando o vez-1 fazer a primeira venda na versão nova',
    );
    await sinal(totens[0], VERSAO, { pedeVez: false, vendeu: true });
    expect(await sinal(totens[1], 45)).toEqual({ vez: true, motivo: null });
  });

  it('o console vê a versão e a situação de cada totem, sem o token', async () => {
    const lista = (await vez.totens()).filter((t) => t.loja === 'vez-loja');
    expect(lista.map((t) => t.nome)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `vez-${n}`),
    );
    expect(lista[0]).toMatchObject({
      appVersao: `0.6.14+${VERSAO}`,
      modo: 'silencioso',
      ultimoSinal: expect.any(Date),
    });
    expect(JSON.stringify(lista)).not.toContain('sha256:');
  });

  it('o banco recusa situação desconhecida, e a linha sai com o totem', async () => {
    await expect(
      sistema(() =>
        prisma.atualizacaoTotem.updateMany({
          where: { dispositivoId: totens[1] },
          data: { situacao: 'inventada' },
        }),
      ),
    ).rejects.toThrow();
    await sistema(() =>
      prisma.dispositivo.delete({ where: { id: totens[1] } }),
    );
    const sobrou = await sistema(() =>
      prisma.atualizacaoTotem.count({ where: { dispositivoId: totens[1] } }),
    );
    expect(sobrou).toBe(0);
  });
});
