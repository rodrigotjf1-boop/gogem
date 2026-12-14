import { BadRequestException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// O sorteio do código fica sob controle: a prova de que o código normal nunca sai igual ao
// do revisor precisa que o sorteio TIRE o código do revisor primeiro.
const sorteio = vi.hoisted(() => ({ fila: [] as number[] }));
vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>();
  return {
    ...real,
    randomInt: (min: number, max: number) =>
      sorteio.fila.length ? sorteio.fila.shift()! : real.randomInt(min, max),
  };
});

import { DispositivoService } from '../src/dispositivo/dispositivo.service';
import {
  NOME_DO_TOTEM_DE_REVISAO,
  ehCodigoDeRevisao,
  lerRevisaoDaPlay,
} from '../src/dispositivo/revisao-da-play';
import { resumoDoTokenDoDispositivo } from '../src/auth/token-do-dispositivo';
import type { PrismaService } from '../src/prisma/prisma.service';

/**
 * O código fixo do revisor da Google Play (ERR-058): a Play exige acesso completo ao app, e o
 * código normal de pareamento vale 15 min e uma vez.
 */

const ID = '0b6f3a52-9c1d-4e8a-b7f2-5d4c3b2a1908';

function makeService() {
  const prisma = {
    dispositivo: {
      create: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  const service = new DispositivoService(prisma as unknown as PrismaService);
  return { service, prisma };
}

const totemDaRevisao = (extra: Record<string, unknown> = {}) => ({
  id: ID,
  nome: NOME_DO_TOTEM_DE_REVISAO,
  ativo: true,
  pareado: true,
  codigoExpiraEm: null,
  apiBase: null,
  caPem: null,
  ...extra,
});

describe('lerRevisaoDaPlay', () => {
  it('lê "<6 dígitos>:<id do totem>", sem espaço nas pontas e com o id em minúsculas', () => {
    expect(lerRevisaoDaPlay(` 482913:${ID.toUpperCase()} `)).toEqual({
      codigo: '482913',
      dispositivoId: ID,
    });
  });

  it('vazia ou malformada = desligado', () => {
    for (const v of [
      undefined,
      '',
      '482913',
      `48291:${ID}`,
      `4829131:${ID}`,
      `abcdef:${ID}`,
      '482913:totem-1',
      `482913:${ID}:extra`,
    ]) {
      expect(lerRevisaoDaPlay(v), String(v)).toBeNull();
    }
  });
});

describe('ehCodigoDeRevisao', () => {
  const revisao = { codigo: '482913', dispositivoId: ID };
  it('só o código exato, e nunca com a revisão desligada', () => {
    expect(ehCodigoDeRevisao('482913', revisao)).toBe(true);
    expect(ehCodigoDeRevisao('482914', revisao)).toBe(false);
    expect(ehCodigoDeRevisao('48291', revisao)).toBe(false);
    expect(ehCodigoDeRevisao('4829130', revisao)).toBe(false);
    expect(ehCodigoDeRevisao('482913', null)).toBe(false);
  });
});

describe('DispositivoService.parear com o código do revisor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PLAY_REVISAO_TOTEM = `482913:${ID}`;
  });
  afterEach(() => {
    delete process.env.PLAY_REVISAO_TOTEM;
    sorteio.fila.length = 0;
  });

  it('pareia de novo o totem da revisão (mesmo já pareado) com token novo', async () => {
    const { service, prisma } = makeService();
    prisma.dispositivo.findFirst.mockResolvedValue(totemDaRevisao());
    prisma.dispositivo.updateMany.mockResolvedValue({ count: 1 });

    const res = await service.parear('482913');

    expect(res.nome).toBe(NOME_DO_TOTEM_DE_REVISAO);
    expect(res.modo).toBe('nuvem');
    expect(res.token).toMatch(/^[0-9a-f]{64}$/);
    // ERR-059: o celular do revisor não tem a impressora do totem — o app só abre o
    // cardápio com a impressora simulada, que esta marca liga.
    expect(res.demonstracao).toBe(true);
    // Procura pelo id da variável, nunca pelo código.
    expect(prisma.dispositivo.findFirst.mock.calls[0][0]).toEqual({
      where: { id: ID },
    });
    const upd = prisma.dispositivo.updateMany.mock.calls[0][0];
    expect(upd.where).toEqual({
      id: ID,
      ativo: true,
      nome: NOME_DO_TOTEM_DE_REVISAO,
    });
    expect(upd.data.tokenHash).toBe(resumoDoTokenDoDispositivo(res.token));
    expect(JSON.stringify(upd.data)).not.toContain(res.token);
    expect(upd.data.pareado).toBe(true);

    // Outra vez (outro aparelho do revisor): token diferente.
    const res2 = await service.parear('482913');
    expect(res2.token).not.toBe(res.token);
  });

  it('o id aponta para um totem de loja (outro nome) → 400 genérico, nada gravado', async () => {
    const { service, prisma } = makeService();
    prisma.dispositivo.findFirst.mockResolvedValue(
      totemDaRevisao({ nome: 'Totem entrada' }),
    );
    await expect(service.parear('482913')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.dispositivo.updateMany).not.toHaveBeenCalled();
  });

  it('totem da revisão desativado ou inexistente → 400, nada gravado', async () => {
    const { service, prisma } = makeService();
    prisma.dispositivo.findFirst.mockResolvedValueOnce(
      totemDaRevisao({ ativo: false }),
    );
    await expect(service.parear('482913')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    prisma.dispositivo.findFirst.mockResolvedValueOnce(null);
    await expect(service.parear('482913')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.dispositivo.updateMany).not.toHaveBeenCalled();
  });

  it('mudaram o nome no meio (a gravação não pegou a linha) → 400', async () => {
    const { service, prisma } = makeService();
    prisma.dispositivo.findFirst.mockResolvedValue(totemDaRevisao());
    prisma.dispositivo.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.parear('482913')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('outro código segue o pareamento normal (busca pelo código)', async () => {
    const { service, prisma } = makeService();
    prisma.dispositivo.findFirst.mockResolvedValue(null);
    await expect(service.parear('111111')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.dispositivo.findFirst.mock.calls[0][0]).toEqual({
      where: { codigoPareamento: '111111' },
    });
  });

  it('sem a variável, o código da revisão é um código comum (não pareia nada)', async () => {
    delete process.env.PLAY_REVISAO_TOTEM;
    const { service, prisma } = makeService();
    prisma.dispositivo.findFirst.mockResolvedValue(null);
    await expect(service.parear('482913')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.dispositivo.findFirst.mock.calls[0][0]).toEqual({
      where: { codigoPareamento: '482913' },
    });
    expect(prisma.dispositivo.updateMany).not.toHaveBeenCalled();
  });

  it('o código sorteado para um totem nunca é o do revisor', async () => {
    const { service, prisma } = makeService();
    prisma.dispositivo.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'd-1',
        nome: data.nome,
        codigoPareamento: data.codigoPareamento,
        codigoExpiraEm: data.codigoExpiraEm,
      }),
    );
    sorteio.fila.push(482913, 75);
    const res = await service.create({ nome: 'Totem entrada' });
    expect(res.codigoPareamento).toBe('000075');
  });
});
