import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  ValidationPipe,
} from '@nestjs/common';
import {
  ErroOrdersPoint,
  lerOrder,
  MercadoPagoPointOrders,
  valorDaOrder,
} from '../src/pagamentos/psp/mercadopago-point.gateway';
import { PointTesteService } from '../src/pagamentos/point-teste.service';
import {
  CriarTesteDto,
  ModoPdvDto,
} from '../src/pagamentos/dto/teste-point.dto';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { PspResolver } from '../src/pagamentos/psp/psp-resolver';
import type { AuditoriaService } from '../src/auditoria/auditoria.service';

const TERMINAL = 'NEWLAND_N950__N950NCB801293324';

/** Resposta falsa do fetch (o que o MP devolveria). */
function resposta(status: number, corpo?: unknown): Response {
  const texto = corpo === undefined ? '' : JSON.stringify(corpo);
  return new Response(texto, { status });
}

function order(status: string, extra: Record<string, unknown> = {}) {
  return {
    id: 'ORD01JQ4S4KY8HWQ6NA5PXB65B3D3',
    type: 'point',
    status,
    status_detail: status,
    transactions: { payments: [{ id: 'PAY01', amount: '1.00', status }] },
    ...extra,
  };
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

/** Chamada N do fetch: [url, init] com os cabeçalhos e o corpo já lidos. */
function chamada(n: number) {
  const [url, init] = fetchMock.mock.calls[n] as [string, RequestInit];
  return {
    url,
    metodo: init.method,
    headers: init.headers as Record<string, string>,
    corpo: init.body ? JSON.parse(String(init.body)) : undefined,
  };
}

describe('Orders API — o que sai para o Mercado Pago (doc mp-point)', () => {
  it('valorDaOrder: centavos inteiros viram texto com 2 casas, sem float', () => {
    expect(valorDaOrder(100)).toBe('1.00');
    expect(valorDaOrder(1505)).toBe('15.05');
    expect(valorDaOrder(7)).toBe('0.07');
    expect(() => valorDaOrder(0)).toThrow();
    expect(() => valorDaOrder(-100)).toThrow();
    expect(() => valorDaOrder(1.5)).toThrow();
  });

  it('criarOrder: POST /v1/orders com type point, terminal no corpo e a chave de idempotência', async () => {
    fetchMock.mockResolvedValue(resposta(201, order('created')));
    const o = await new MercadoPagoPointOrders('tok').criarOrder({
      terminalId: TERMINAL,
      valorCentavos: 500,
      referencia: 'teste-abc',
      expiracao: 'PT2M',
    });
    const c = chamada(0);
    expect(c.url).toBe('https://api.mercadopago.com/v1/orders');
    expect(c.metodo).toBe('POST');
    expect(c.headers['X-Idempotency-Key']).toBe('teste-abc');
    expect(c.headers.Authorization).toBe('Bearer tok');
    expect(c.headers['Content-Type']).toBe('application/json');
    expect(c.corpo).toEqual({
      type: 'point',
      external_reference: 'teste-abc',
      expiration_time: 'PT2M',
      transactions: { payments: [{ amount: '5.00' }] },
      config: { point: { terminal_id: TERMINAL } },
    });
    expect(o).toMatchObject({
      id: 'ORD01JQ4S4KY8HWQ6NA5PXB65B3D3',
      status: 'created',
    });
  });

  it('lerOrder: a forma real só depois de paga (VR na Orders API = voucher_card)', () => {
    const paga = lerOrder(
      order('processed', {
        transactions: {
          payments: [
            {
              id: 'PAY01',
              status: 'processed',
              payment_method: { type: 'debit_card', id: 'debvisa' },
            },
          ],
        },
      }),
    );
    expect(paga).toMatchObject({ forma: 'debito', bandeira: 'debvisa' });

    const vale = lerOrder(
      order('processed', {
        transactions: {
          payments: [{ payment_method: { type: 'voucher_card', id: 'alelo' } }],
        },
      }),
    );
    expect(vale.forma).toBe('voucher');

    const aindaNao = lerOrder(
      order('at_terminal', {
        transactions: {
          payments: [{ payment_method: { type: 'credit_card' } }],
        },
      }),
    );
    expect(aindaNao.forma).toBeNull();
  });

  it('cancelarOrder: cabeçalho at_terminal + chave; 202 = só o pedido aceito', async () => {
    fetchMock.mockResolvedValueOnce(resposta(202, order('at_terminal')));
    const r = await new MercadoPagoPointOrders('tok').cancelarOrder(
      'ORD1',
      'teste-abc-cancelar',
    );
    const c = chamada(0);
    expect(c.url).toBe('https://api.mercadopago.com/v1/orders/ORD1/cancel');
    expect(c.headers['x-allow-cancelable-status']).toBe('at_terminal');
    expect(c.headers['X-Idempotency-Key']).toBe('teste-abc-cancelar');
    expect(c.corpo).toBeUndefined();
    expect(r).toBe('pedido_aceito');

    fetchMock.mockResolvedValueOnce(resposta(200, order('canceled')));
    expect(
      await new MercadoPagoPointOrders('tok').cancelarOrder('ORD1', 'k'),
    ).toBe('cancelada');
  });

  it('reembolsarOrder: estorno total SEM corpo, com a chave', async () => {
    fetchMock.mockResolvedValue(resposta(201, order('refunded')));
    const o = await new MercadoPagoPointOrders('tok').reembolsarOrder(
      'ORD1',
      'teste-abc-estorno',
    );
    const c = chamada(0);
    expect(c.url).toBe('https://api.mercadopago.com/v1/orders/ORD1/refund');
    expect(c.metodo).toBe('POST');
    expect(c.corpo).toBeUndefined();
    expect(c.headers['Content-Type']).toBeUndefined();
    expect(c.headers['X-Idempotency-Key']).toBe('teste-abc-estorno');
    expect(o.status).toBe('refunded');
  });

  it('recusa do MP vira ErroOrdersPoint com o código', async () => {
    fetchMock.mockResolvedValue(
      resposta(409, {
        errors: [{ code: 'already_queued_order_for_terminal', message: 'x' }],
      }),
    );
    const erro = await new MercadoPagoPointOrders('tok')
      .consultarOrder('ORD1')
      .catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroOrdersPoint);
    expect(erro).toMatchObject({
      status: 409,
      codigo: 'already_queued_order_for_terminal',
    });
  });

  it('listarTerminais: segue as páginas por offset até o total', async () => {
    const pagina = (n: number, ini: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `PAX_A910__SMARTPOS${ini + i}`,
        pos_id: 47792476,
        store_id: '47792478',
        operating_mode: 'PDV',
      }));
    fetchMock
      .mockResolvedValueOnce(
        resposta(200, {
          data: { terminals: pagina(50, 0) },
          paging: { total: 51, offset: 0, limit: 50 },
        }),
      )
      .mockResolvedValueOnce(
        resposta(200, {
          data: { terminals: pagina(1, 50) },
          paging: { total: 51, offset: 50, limit: 50 },
        }),
      );
    const lista = await new MercadoPagoPointOrders('tok').listarTerminais();
    expect(lista).toHaveLength(51);
    expect(chamada(0).url).toContain('/terminals/v1/list?limit=50&offset=0');
    expect(chamada(1).url).toContain('offset=50');
    expect(lista[0]).toEqual({
      id: 'PAX_A910__SMARTPOS0',
      posId: '47792476',
      storeId: '47792478',
      externalPosId: null,
      modo: 'PDV',
    });
  });

  it('colocarEmModoPdv: PATCH /terminals/v1/setup com um terminal só', async () => {
    fetchMock.mockResolvedValue(
      resposta(200, { terminals: [{ id: TERMINAL, operating_mode: 'PDV' }] }),
    );
    await new MercadoPagoPointOrders('tok').colocarEmModoPdv(TERMINAL);
    const c = chamada(0);
    expect(c.metodo).toBe('PATCH');
    expect(c.url).toBe('https://api.mercadopago.com/terminals/v1/setup');
    expect(c.corpo).toEqual({
      terminals: [{ id: TERMINAL, operating_mode: 'PDV' }],
    });
  });
});

// ── a porta (o mesmo ValidationPipe do main.ts) ──────────────────────────────

describe('DTOs do teste — o id da maquininha como o MP devolve (ERR-053)', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });
  const passar = (metatype: any, value: unknown) =>
    pipe.transform(value, { type: 'body', metatype });

  it('aceita o serial com hífen (Point real: PAX_Q92__Q92-…) e os da doc', async () => {
    for (const terminalId of [
      'PAX_Q92__Q92-1234567890',
      'NEWLAND_N950__N950NCB801293324',
      'PAX_A910__SMARTPOS1495357742',
    ]) {
      await expect(
        passar(CriarTesteDto, { terminalId, valorCentavos: 100 }),
      ).resolves.toMatchObject({ terminalId });
      await expect(passar(ModoPdvDto, { terminalId })).resolves.toMatchObject({
        terminalId,
      });
    }
  });

  it('recusa o que não é id de maquininha', async () => {
    for (const terminalId of [
      'PAX A910__X1',
      'SEMSEPARADOR',
      'PAX_A910__X/1',
      '__X1',
      'PAX_A910__',
    ]) {
      await expect(
        passar(CriarTesteDto, { terminalId, valorCentavos: 100 }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });
});

// ── serviço ──────────────────────────────────────────────────────────────────

function makeService() {
  const linhas: Record<string, any>[] = [];
  const prisma = {
    pointPayment: {
      create: vi.fn(async ({ data }: any) => {
        const l = {
          id: '0b6f1d7c-7a5e-4a40-9a39-6b0f2f0f3b11',
          tenantId: 't-1',
          intentId: null,
          bandeira: null,
          paymentId: null,
          createdAt: new Date('2026-12-03T12:00:00Z'),
          ...data,
        };
        linhas.push(l);
        return l;
      }),
      update: vi.fn(async ({ data }: any) => Object.assign(linhas[0], data)),
      findFirst: vi.fn(
        async (): Promise<Record<string, any> | null> => linhas[0] ?? null,
      ),
    },
    pointJournal: { create: vi.fn().mockResolvedValue({}) },
    dispositivo: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const pspResolver = { tokenMercadoPago: vi.fn().mockResolvedValue('tok') };
  const auditoria = { registrar: vi.fn().mockResolvedValue(undefined) };
  const service = new PointTesteService(
    prisma as unknown as PrismaService,
    pspResolver as unknown as PspResolver,
    auditoria as unknown as AuditoriaService,
  );
  return { service, prisma, auditoria, linhas };
}

describe('PointTesteService — a cobrança de teste do admin', () => {
  it('grava a linha ANTES de chamar o MP; orderId "teste-", sem paymentId (o backfill não a lê)', async () => {
    const { service, prisma, auditoria } = makeService();
    fetchMock.mockImplementation(async () => {
      expect(prisma.pointPayment.create).toHaveBeenCalledTimes(1);
      return resposta(201, order('created'));
    });
    const v = await service.criar({ terminalId: TERMINAL, valorCentavos: 100 });
    const criada = prisma.pointPayment.create.mock.calls[0][0].data;
    expect(criada.orderId).toMatch(/^teste-[0-9a-f-]{36}$/);
    expect(criada).not.toHaveProperty('paymentId');
    expect(chamada(0).headers['X-Idempotency-Key']).toBe(criada.orderId);
    expect(v).toMatchObject({
      situacao: 'created',
      valorCentavos: 100,
      terminalId: TERMINAL,
    });
    expect(prisma.pointPayment.update).toHaveBeenLastCalledWith({
      where: { id: v.id },
      data: { intentId: 'ORD01JQ4S4KY8HWQ6NA5PXB65B3D3', status: 'pending' },
    });
    expect(auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({ acao: 'point.teste.criar' }),
    );
  });

  it('valor fora dos permitidos é recusado antes de gravar', async () => {
    const { service, prisma } = makeService();
    await expect(
      service.criar({ terminalId: TERMINAL, valorCentavos: 300 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.pointPayment.create).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maquininha com cobrança na fila (409) → linha "error" e o motivo em português', async () => {
    const { service, linhas } = makeService();
    fetchMock.mockResolvedValue(
      resposta(409, {
        errors: [{ code: 'already_queued_order_for_terminal' }],
      }),
    );
    const erro = await service
      .criar({ terminalId: TERMINAL, valorCentavos: 100 })
      .catch((e) => e);
    expect(erro).toBeInstanceOf(ConflictException);
    expect(erro.message).toContain('já tem uma cobrança esperando');
    expect(linhas[0].status).toBe('error');
    expect(fetchMock).toHaveBeenCalledTimes(1); // recusa do MP não se repete
  });

  it('sem resposta na 1ª: repete UMA vez com a MESMA chave', async () => {
    const { service } = makeService();
    fetchMock
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(resposta(201, order('created')));
    const v = await service.criar({ terminalId: TERMINAL, valorCentavos: 200 });
    expect(v.situacao).toBe('created');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(chamada(1).headers['X-Idempotency-Key']).toBe(
      chamada(0).headers['X-Idempotency-Key'],
    );
  });

  it('sem resposta nas duas: avisa que a cobrança PODE ter chegado (503)', async () => {
    const { service, linhas } = makeService();
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const erro = await service
      .criar({ terminalId: TERMINAL, valorCentavos: 100 })
      .catch((e) => e);
    expect(erro).toBeInstanceOf(ServiceUnavailableException);
    expect(erro.message).toContain('Se a cobrança aparecer na maquininha');
    expect(linhas[0].status).toBe('error');
  });

  it('só acha linha de TESTE (o filtro "teste-" vai no where)', async () => {
    const { service, prisma } = makeService();
    prisma.pointPayment.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.consultar('0b6f1d7c-7a5e-4a40-9a39-6b0f2f0f3b11'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.pointPayment.findFirst).toHaveBeenCalledWith({
      where: {
        id: '0b6f1d7c-7a5e-4a40-9a39-6b0f2f0f3b11',
        orderId: { startsWith: 'teste-' },
      },
    });
  });

  it('paga: grava approved com a forma real, e NUNCA o paymentId', async () => {
    const { service, prisma, linhas } = makeService();
    fetchMock.mockResolvedValueOnce(resposta(201, order('created')));
    const v = await service.criar({ terminalId: TERMINAL, valorCentavos: 100 });
    fetchMock.mockResolvedValueOnce(
      resposta(
        200,
        order('processed', {
          transactions: {
            payments: [
              {
                id: 'PAY01',
                status: 'processed',
                payment_method: { type: 'credit_card', id: 'master' },
              },
            ],
          },
        }),
      ),
    );
    const paga = await service.consultar(v.id);
    expect(paga).toMatchObject({
      situacao: 'processed',
      forma: 'credito',
      bandeira: 'master',
    });
    expect(linhas[0]).toMatchObject({
      status: 'approved',
      tipo: 'credito',
      paymentId: null,
    });
    const ultimo = prisma.pointPayment.update.mock.calls.at(-1)![0].data;
    expect(ultimo).not.toHaveProperty('paymentId');
  });

  it('estornar sem estar paga → 409 e o MP não recebe o estorno', async () => {
    const { service } = makeService();
    fetchMock.mockResolvedValueOnce(resposta(201, order('created')));
    const v = await service.criar({ terminalId: TERMINAL, valorCentavos: 100 });
    fetchMock.mockResolvedValueOnce(resposta(200, order('at_terminal')));
    await expect(service.estornar(v.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).endsWith('/refund')),
    ).toBe(false);
  });

  it('estornar paga: refund com a chave "-estorno", auditoria e status refunded', async () => {
    const { service, auditoria, linhas } = makeService();
    fetchMock.mockResolvedValueOnce(resposta(201, order('created')));
    const v = await service.criar({ terminalId: TERMINAL, valorCentavos: 500 });
    fetchMock
      .mockResolvedValueOnce(resposta(200, order('processed')))
      .mockResolvedValueOnce(resposta(201, order('refunded')));
    const r = await service.estornar(v.id);
    const refund = chamada(2);
    expect(refund.url).toMatch(/\/refund$/);
    expect(refund.headers['X-Idempotency-Key']).toBe(
      `${linhas[0].orderId}-estorno`,
    );
    expect(r.situacao).toBe('refunded');
    expect(linhas[0].status).toBe('refunded');
    expect(auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        acao: 'point.teste.estornar',
        detalhe: { valorCentavos: 500 },
      }),
    );
  });

  it('cancelar com a maquininha já com a cobrança (202) avisa que vale quando ela confirmar', async () => {
    const { service } = makeService();
    fetchMock.mockResolvedValueOnce(resposta(201, order('created')));
    const v = await service.criar({ terminalId: TERMINAL, valorCentavos: 100 });
    fetchMock
      .mockResolvedValueOnce(resposta(200, order('at_terminal')))
      .mockResolvedValueOnce(resposta(202, order('at_terminal')))
      .mockResolvedValueOnce(resposta(200, order('at_terminal')));
    const r = await service.cancelar(v.id);
    expect(r.mensagem).toContain('vale quando ela confirmar');
  });

  it('token recusado pelo MP (401) volta como 400 — o 401 cru deslogaria o admin', async () => {
    const { service } = makeService();
    fetchMock.mockResolvedValue(resposta(401, { message: 'invalid token' }));
    const erro = await service.terminais().catch((e) => e);
    expect(erro).toBeInstanceOf(BadRequestException);
    expect(erro.getStatus()).toBe(400);
  });

  it('terminais: marca qual totem da loja usa cada maquininha', async () => {
    const { service, prisma } = makeService();
    prisma.dispositivo.findMany.mockResolvedValue([
      { nome: 'Totem 2', pointDeviceId: TERMINAL },
    ]);
    fetchMock.mockResolvedValue(
      resposta(200, {
        data: {
          terminals: [
            { id: TERMINAL, operating_mode: 'PDV' },
            { id: 'PAX_A910__X1', operating_mode: 'STANDALONE' },
          ],
        },
        paging: { total: 2 },
      }),
    );
    const lista = await service.terminais();
    expect(lista.map((t) => [t.id, t.totem, t.modo])).toEqual([
      [TERMINAL, 'Totem 2', 'PDV'],
      ['PAX_A910__X1', null, 'STANDALONE'],
    ]);
  });
});
