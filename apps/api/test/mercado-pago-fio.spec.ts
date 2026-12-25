import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MaquininhaOcupadaError,
  MercadoPagoPointGateway,
} from '../src/pagamentos/psp/mercadopago-point.gateway';
import {
  dataParaOMercadoPago,
  MercadoPagoPspGateway,
  VALIDADE_DO_PIX_MS,
} from '../src/pagamentos/psp/mercadopago-psp.gateway';
import {
  PspRecusouError,
  PspSemRespostaError,
} from '../src/pagamentos/psp/psp-gateway';

/**
 * O que sai e o que volta no fio do Mercado Pago. A regra que atravessa tudo: "não respondeu" nunca
 * vira uma situação da cobrança — quem chama guarda como estava e pergunta de novo.
 */
type Resposta = [status: number, corpo?: unknown] | Error;

/** Responde na ordem; a última se repete. Corpo em texto = resposta cortada no meio. */
function rede(...respostas: Resposta[]) {
  let i = 0;
  const chamadas: Array<{
    metodo: string;
    caminho: string;
    cabecalhos: Headers;
    corpo: any;
  }> = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    chamadas.push({
      metodo: init.method ?? 'GET',
      caminho: u.pathname + u.search,
      cabecalhos: new Headers(init.headers),
      corpo: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const r = respostas[Math.min(i++, respostas.length - 1)];
    if (r instanceof Error) throw r;
    const [status, corpo] = r;
    return new Response(
      typeof corpo === 'string' ? corpo : JSON.stringify(corpo ?? {}),
      { status },
    );
  });
  return chamadas;
}

const QUEDA = new TypeError('fetch failed');
const CORTADA = '{"id":"12';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PIX', () => {
  const AGORA = Date.UTC(2026, 11, 24, 22, 0, 0);
  const gw = () => new MercadoPagoPspGateway('tk', () => AGORA);
  const criado = {
    id: 77,
    date_of_expiration: '2026-12-24T19:35:00.000-03:00',
    point_of_interaction: { transaction_data: { qr_code: '00020126' } },
  };

  it('nasce com 35 minutos de validade, o fuso escrito e a referência do pedido', async () => {
    const c = rede([201, criado]);
    const r = await gw().criarPix({ amountCents: 1990, orderId: 'o1' });
    expect(c).toHaveLength(1);
    expect(c[0].corpo).toMatchObject({
      transaction_amount: 19.9,
      external_reference: 'o1',
      date_of_expiration: '2026-12-24T22:35:00.000+00:00',
    });
    expect(c[0].cabecalhos.get('x-idempotency-key')).toBe('o1');
    expect(r.expiresAt?.getTime()).toBe(AGORA + VALIDADE_DO_PIX_MS);
  });

  it('a validade fica acima do mínimo que o Mercado Pago aceita (30 min)', () => {
    expect(VALIDADE_DO_PIX_MS).toBeGreaterThan(30 * 60_000);
    expect(dataParaOMercadoPago(new Date(AGORA))).not.toContain('Z');
  });

  it('data recusada → cria sem ela, com OUTRA chave (a primeira ficou com a recusa)', async () => {
    const c = rede([400, { message: 'date' }], [201, criado]);
    await gw().criarPix({ amountCents: 1990, orderId: 'o1' });
    expect(c[1].corpo.date_of_expiration).toBeUndefined();
    expect(c[1].corpo.external_reference).toBe('o1');
    expect(c[1].cabecalhos.get('x-idempotency-key')).toBe('o1-24h');
  });

  it.each([
    [500, {}],
    [429, {}],
    [404, {}],
    [200, CORTADA],
  ])('consulta %i %j → "sem resposta", nunca "erro"', async (status, corpo) => {
    rede([status, corpo]);
    await expect(gw().consultar('77')).rejects.toBeInstanceOf(
      PspSemRespostaError,
    );
  });

  it.each([
    ['approved', '', 'approved'],
    ['pending', '', 'pending'],
    ['in_process', '', 'pending'],
    ['cancelled', 'expired', 'expired'],
    ['cancelled', 'by_collector', 'cancelled'],
    ['rejected', '', 'error'],
    ['refunded', '', 'refunded'],
    ['charged_back', '', 'refunded'],
  ])('situação %s %s → %s', async (status, status_detail, esperado) => {
    rede([200, { status, status_detail }]);
    expect(await gw().consultar('77')).toBe(esperado);
  });

  describe('cancelar', () => {
    it('aceito → o QR deixa de valer', async () => {
      const c = rede([200, { status: 'cancelled' }]);
      expect(await gw().cancelarPix('77')).toBe('cancelled');
      expect(c).toHaveLength(1);
      expect(c[0]).toMatchObject({
        metodo: 'PUT',
        caminho: '/v1/payments/77',
        corpo: { status: 'cancelled' },
      });
    });

    it('recusado porque o cliente acabou de pagar → "approved"', async () => {
      rede([400, {}], [200, { status: 'approved' }]);
      expect(await gw().cancelarPix('77')).toBe('approved');
    });

    it('sem resposta ao cancelar → a consulta decide; sem nenhuma, "sem resposta"', async () => {
      rede(QUEDA, [200, { status: 'pending' }]);
      expect(await gw().cancelarPix('77')).toBe('pending');
      rede(QUEDA);
      await expect(gw().cancelarPix('77')).rejects.toBeInstanceOf(
        PspSemRespostaError,
      );
    });
  });

  describe('estornar', () => {
    it('leva a chave e pede para ver o estorno em processamento', async () => {
      const c = rede([201, { id: 9, status: 'in_process' }]);
      expect(await gw().reembolsar('77', 'refund_o1')).toEqual({
        refundId: '9',
        status: 'in_process',
      });
      expect(c[0].caminho).toBe('/v1/payments/77/refunds');
      expect(c[0].corpo).toEqual({}); // sem valor = estorno total
      expect(c[0].cabecalhos.get('x-idempotency-key')).toBe('refund_o1');
      expect(c[0].cabecalhos.get('x-render-in-process-refunds')).toBe('true');
    });

    it.each([400, 401, 404])('%i → recusou', async (status) => {
      rede([status, { message: 'x' }]);
      await expect(gw().reembolsar('77', 'k')).rejects.toBeInstanceOf(
        PspRecusouError,
      );
    });

    it.each([408, 429, 500, 503])(
      '%i → sem resposta (repete com a mesma chave)',
      async (status) => {
        rede([status, {}]);
        await expect(gw().reembolsar('77', 'k')).rejects.toBeInstanceOf(
          PspSemRespostaError,
        );
      },
    );

    it('rede fora ou resposta cortada → nunca "recusou"', async () => {
      for (const r of [QUEDA, [201, CORTADA]] as Resposta[]) {
        rede(r);
        const e = await gw()
          .reembolsar('77', 'k')
          .catch((x: unknown) => x);
        expect(e).toBeInstanceOf(Error);
        expect(e).not.toBeInstanceOf(PspRecusouError);
      }
    });
  });

  describe('o dinheiro voltou?', () => {
    const pago = (extra: object) => ({
      status: 'approved',
      transaction_amount: 103,
      transaction_amount_refunded: 0,
      ...extra,
    });

    it('pelo pagamento: devolvido inteiro = feito', async () => {
      rede([200, pago({ status: 'refunded' })]);
      expect(await gw().consultarEstorno('77', '9')).toBe('feito');
      rede([200, pago({ transaction_amount_refunded: 103 })]);
      expect(await gw().consultarEstorno('77', '9')).toBe('feito');
    });

    it.each([
      ['approved', 'feito'],
      ['in_process', 'processando'],
      ['rejected', 'negado'],
      ['cancelled', 'negado'],
      [undefined, 'processando'],
    ])('pelo estorno: %s → %s', async (status, esperado) => {
      const c = rede([200, pago({})], [200, { id: 9, status }]);
      expect(await gw().consultarEstorno('77', '9')).toBe(esperado);
      expect(c[1].caminho).toBe('/v1/payments/77/refunds/9');
    });

    it('devolvido só em parte não é "voltou"', async () => {
      rede([200, pago({ transaction_amount_refunded: 50 })]);
      expect(await gw().consultarEstorno('77', null)).toBe('processando');
    });
  });
});

describe('cartão na maquininha', () => {
  const gw = () => new MercadoPagoPointGateway('tk', 'POINT-1');
  const criar = () =>
    gw().criarIntent({ amountCents: 10300, orderId: 'o1', tipo: 'credit' });

  it('a cobrança leva centavos e a referência do pedido (é por ela que se acha o pagamento depois)', async () => {
    const c = rede([201, { id: 'int-1', state: 'OPEN' }]);
    expect(await criar()).toEqual({ intentId: 'int-1', state: 'OPEN' });
    expect(c[0].corpo).toEqual({
      amount: 10300,
      additional_info: { external_reference: 'o1', print_on_terminal: true },
    });
  });

  it.each([
    [409, { message: 'conflict' }, MaquininhaOcupadaError],
    [
      400,
      { message: 'There is already a queued intent for the device' },
      MaquininhaOcupadaError,
    ],
    [400, { message: 'invalid amount' }, PspRecusouError],
    [404, {}, PspRecusouError],
    // Daqui para baixo a maquininha PODE ter acendido: alguém pode pagar nela.
    [500, {}, PspSemRespostaError],
    [429, {}, PspSemRespostaError],
    [201, {}, PspSemRespostaError],
    [201, CORTADA, PspSemRespostaError],
  ])('criar %i %j → %o', async (status, corpo, classe) => {
    rede([status, corpo]);
    await expect(criar()).rejects.toBeInstanceOf(classe);
  });

  it('criar com a rede fora → pode ter acendido', async () => {
    rede(QUEDA);
    await expect(criar()).rejects.toBeInstanceOf(PspSemRespostaError);
  });

  describe('consultar', () => {
    const intent = (state: string, comPagamento = true) => [
      200,
      { id: 'int-1', state, ...(comPagamento ? { payment: { id: 5 } } : {}) },
    ];
    const pagamento = (status: string) => [
      200,
      {
        id: 5,
        status,
        payment_type_id: 'debit_card',
        payment_method_id: 'debmaster',
      },
    ];

    it.each([
      ['FINISHED', 'approved', 'approved'],
      ['FINISHED', 'rejected', 'error'],
      // Estado final que a documentação manda conferir no pagamento.
      ['CONFIRMATION_REQUIRED', 'approved', 'approved'],
      ['CONFIRMATION_REQUIRED', 'rejected', 'error'],
      // Recusado com a cobrança ainda na tela: o cliente pode passar outro cartão.
      ['ON_TERMINAL', 'rejected', 'pending'],
      ['PROCESSING', 'in_process', 'pending'],
      ['CANCELED', 'approved', 'approved'],
      ['FINISHED', 'refunded', 'refunded'],
      ['FINISHED', 'charged_back', 'refunded'],
    ])(
      'cobrança %s com pagamento %s → %s',
      async (estado, status, esperado) => {
        rede(intent(estado) as Resposta, pagamento(status) as Resposta);
        expect(await gw().consultar('int-1')).toEqual({
          status: esperado,
          paymentId: '5',
          tipo: 'debito',
          bandeira: 'debmaster',
        });
      },
    );

    it.each([
      ['OPEN', 'pending'],
      ['ON_TERMINAL', 'pending'],
      ['CANCELED', 'cancelled'],
      ['ABANDONED', 'cancelled'],
      ['ERROR', 'error'],
      ['FINISHED', 'approved'],
    ])('cobrança %s sem pagamento → %s', async (estado, esperado) => {
      rede(intent(estado, false) as Resposta);
      expect((await gw().consultar('int-1')).status).toBe(esperado);
    });

    it('o pagamento não respondeu: finalizada vale; nos outros estados pergunta de novo', async () => {
      rede(intent('FINISHED') as Resposta, [500, {}]);
      expect(await gw().consultar('int-1')).toEqual({
        status: 'approved',
        paymentId: '5',
      });
      rede(intent('CONFIRMATION_REQUIRED') as Resposta, QUEDA);
      expect((await gw().consultar('int-1')).status).toBe('pending');
    });

    it.each([500, 429, 404])(
      'resposta %i → "sem resposta", nunca "erro"',
      async (status) => {
        rede([status, {}]);
        await expect(gw().consultar('int-1')).rejects.toBeInstanceOf(
          PspSemRespostaError,
        );
      },
    );

    it('resposta cortada no meio → "sem resposta"', async () => {
      rede([200, CORTADA]);
      await expect(gw().consultar('int-1')).rejects.toBeInstanceOf(
        PspSemRespostaError,
      );
    });
  });

  it.each([
    [200, 'cancelada'],
    [204, 'cancelada'],
    [409, 'recusada'],
    [400, 'recusada'],
    [404, 'recusada'],
    [429, 'sem_resposta'],
    [500, 'sem_resposta'],
  ])('cancelar %i → %s', async (status, esperado) => {
    vi.stubGlobal('fetch', async () => new Response(null, { status }));
    expect(await gw().cancelar('int-1')).toBe(esperado);
  });

  it('cancelar com a rede fora → sem resposta', async () => {
    rede(QUEDA);
    expect(await gw().cancelar('int-1')).toBe('sem_resposta');
  });

  it('acha o pagamento aprovado do pedido pela referência; recusado não conta', async () => {
    const c = rede([
      200,
      {
        results: [
          { id: 1, status: 'rejected' },
          {
            id: 2,
            status: 'approved',
            payment_type_id: 'credit_card',
            payment_method_id: 'visa',
          },
        ],
      },
    ]);
    expect(await gw().acharAprovadoPorPedido('o1')).toEqual({
      id: '2',
      status: 'approved',
      tipo: 'credito',
      bandeira: 'visa',
    });
    expect(c[0].caminho).toContain('external_reference=o1');
    rede([200, { results: [] }]);
    expect(await gw().acharAprovadoPorPedido('o1')).toBeNull();
  });

  it('modo integrado: só a recusa de verdade impede a cobrança', async () => {
    for (const r of [[200], [409], [500], QUEDA] as Resposta[]) {
      rede(r);
      await expect(gw().garantirModoPdv()).resolves.toBeUndefined();
    }
    rede([400, { message: 'device not found' }]);
    await expect(gw().garantirModoPdv()).rejects.toThrow('400');
  });
});

describe('os prazos cabem na espera do totem', () => {
  /** O que cada chamada espera, na ordem. */
  async function prazos(fn: () => Promise<unknown>): Promise<number[]> {
    const ms: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((n: number) => {
      ms.push(n);
      return new AbortController().signal;
    });
    rede(QUEDA);
    await fn().catch(() => undefined);
    return ms;
  }
  const soma = (l: number[]) => l.reduce((s, n) => s + n, 0);

  it('cartão: preparar a maquininha + criar < 15 s; consultar ≤ 12 s', async () => {
    const gw = new MercadoPagoPointGateway('tk', 'POINT-1');
    const modo = soma(await prazos(() => gw.garantirModoPdv()));
    const limpar = soma(await prazos(() => gw.cancelar('i')));
    const criar = soma(
      await prazos(() =>
        gw.criarIntent({ amountCents: 1, orderId: 'o', tipo: 'credit' }),
      ),
    );
    expect(Math.max(modo, limpar) + criar).toBeLessThan(15_000);
    // A consulta são duas idas: a cobrança e o pagamento.
    const consulta = soma(await prazos(() => gw.consultarPagamento('5')));
    expect(consulta * 2).toBeLessThan(12_000);
  });

  it('PIX: criar < 15 s; consultar < 12 s', async () => {
    const gw = new MercadoPagoPspGateway('tk');
    const criar = soma(
      await prazos(() => gw.criarPix({ amountCents: 1, orderId: 'o' })),
    );
    expect(criar).toBeLessThan(15_000);
    expect(soma(await prazos(() => gw.consultar('1')))).toBeLessThan(12_000);
  });
});
