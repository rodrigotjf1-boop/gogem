import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GraphCriacaoService } from '../src/integracoes/graph/graph-criacao.service';
import type { GraphPortaService } from '../src/integracoes/graph/graph-porta.service';
import { GraphVideoPoller } from '../src/integracoes/graph/graph-video.poller';
import type { PrismaService } from '../src/prisma/prisma.service';
import { TenantContext } from '../src/tenant/tenant-context';

/**
 * A rotina dos vídeos do "Criar com IA" (G3): cada empresa com vídeo em andamento é consultada no
 * contexto DELA, uma empresa que falha não para as outras, a passada nunca lança (fire-and-forget) e
 * não roda duas vezes junto. Desligada em teste, com o Graph desligado e com o intervalo zero.
 */

function montar(empresas: { tenantId: string }[] = []) {
  const findMany = vi.fn(async () => empresas);
  const prisma = { graphCriacao: { findMany } };
  const config = vi.fn(() => ({ ligado: true }));
  const contextos: (string | null)[] = [];
  const atualizarEmAndamento = vi.fn<(t: string) => Promise<void>>(async () => {
    contextos.push(TenantContext.getTenantId());
  });
  const poller = new GraphVideoPoller(
    prisma as unknown as PrismaService,
    { config } as unknown as GraphPortaService,
    { atualizarEmAndamento } as unknown as GraphCriacaoService,
  );
  return { poller, findMany, config, atualizarEmAndamento, contextos };
}

describe('GraphVideoPoller', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('consulta cada empresa no contexto dela, só vídeo em andamento na janela de 26 h', async () => {
    const m = montar([{ tenantId: 't1' }, { tenantId: 't2' }]);
    await m.poller.passada();
    const where = (
      m.findMany.mock.calls[0] as unknown as [{ where: Record<string, any> }]
    )[0].where;
    expect(where).toMatchObject({
      situacao: 'criando',
      tipo: 'video',
      etapa: { not: null },
      descartadaEm: null,
    });
    const janela = Date.now() - (where.criadaEm.gte as Date).getTime();
    expect(janela).toBeGreaterThanOrEqual(26 * 3_600_000);
    expect(janela).toBeLessThan(26 * 3_600_000 + 5_000);
    expect(m.atualizarEmAndamento.mock.calls.map((c) => c[0])).toEqual([
      't1',
      't2',
    ]);
    expect(m.contextos).toEqual(['t1', 't2']);
  });

  it('uma empresa que falha não para as outras, e a passada nunca lança', async () => {
    const m = montar([{ tenantId: 't1' }, { tenantId: 't2' }]);
    m.atualizarEmAndamento.mockRejectedValueOnce(new Error('Graph fora'));
    await expect(m.poller.passada()).resolves.toBeUndefined();
    expect(m.atualizarEmAndamento).toHaveBeenCalledTimes(2);

    m.findMany.mockRejectedValueOnce(new Error('banco fora'));
    await expect(m.poller.passada()).resolves.toBeUndefined();
  });

  it('não roda duas passadas juntas', async () => {
    const m = montar([{ tenantId: 't1' }]);
    let soltar = () => undefined as void;
    m.atualizarEmAndamento.mockImplementationOnce(
      () => new Promise<void>((r) => (soltar = r)),
    );
    const primeira = m.poller.passada();
    await vi.waitFor(() => expect(m.atualizarEmAndamento).toHaveBeenCalled());
    await m.poller.passada();
    expect(m.findMany).toHaveBeenCalledTimes(1);
    soltar();
    await primeira;
    await m.poller.passada();
    expect(m.findMany).toHaveBeenCalledTimes(2);
  });

  it('desligada em teste, com o Graph desligado e com o intervalo zero', () => {
    vi.useFakeTimers();
    const espiar = vi.spyOn(global, 'setInterval');
    // em teste (NODE_ENV=test): nunca liga
    montar().poller.onModuleInit();
    expect(espiar).not.toHaveBeenCalled();

    vi.stubEnv('NODE_ENV', 'production');
    const desligado = montar();
    desligado.config.mockReturnValue({ ligado: false } as never);
    desligado.poller.onModuleInit();
    expect(espiar).not.toHaveBeenCalled();

    vi.stubEnv('GOGEM_GRAPH_VIDEO_INTERVALO_S', '0');
    montar().poller.onModuleInit();
    expect(espiar).not.toHaveBeenCalled();

    vi.stubEnv('GOGEM_GRAPH_VIDEO_INTERVALO_S', '30');
    const ligado = montar();
    ligado.poller.onModuleInit();
    expect(espiar).toHaveBeenCalledWith(expect.any(Function), 30_000);
    ligado.poller.onModuleDestroy();
    espiar.mockRestore();
  });
});
