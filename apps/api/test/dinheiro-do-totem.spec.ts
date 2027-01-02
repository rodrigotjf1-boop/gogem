import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RegemRecusouError } from '../src/integracoes/regem/regem-sales.client';
import { lojaDeMentira, HORA, MIN, SEG, type Loja } from './totem-de-mentira';

/**
 * O dinheiro do totem, contado do lado do CLIENTE: quem paga leva o pedido ou recebe de volta, e
 * ninguém precisa descobrir isso no balcão. Cada caso é um transtorno que podia acontecer.
 */
let l: Loja;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T22:00:00Z'));
  l = lojaDeMentira();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const cobrarNoCartao = (orderId: string) =>
  l.totem(() =>
    l.point.criar({ orderId, amountCents: 1000 } as never, 'totem-1'),
  );
const cobrarNoPix = (orderId: string) =>
  l.totem(() =>
    l.pix.criarPix({ orderId, amountCents: 1000 } as never, 'totem-1'),
  );
const statusDoCartao = (id: string) => l.totem(() => l.point.status(id));
const statusDoPix = (id: string) => l.totem(() => l.pix.statusPix(id));

describe('cartão na maquininha', () => {
  it('compra normal: aprovado, venda no Regem, e a rotina nunca devolve', async () => {
    const c = await cobrarNoCartao('o1');
    expect(c.status).toBe('pending');
    l.mp.passarCartao('o1');
    expect(await statusDoCartao(c.id)).toMatchObject({
      status: 'approved',
      tipo: 'debito',
    });
    expect(await l.vender('o1')).toMatchObject({ senha: 'T-5' });

    await l.passar(HORA);

    expect(l.conferencia('o1').desfecho).toBe('vendido');
    expect(l.mp.comALoja('o1')).toBe(1000);
    expect(l.mp.estornos).toHaveLength(0);
    expect(l.avisos()).toEqual([]);
  });

  it('paga DEPOIS de o totem desistir (cobrança já na maquininha) → o dinheiro volta sozinho e o balcão sabe', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.aMaquininhaPegou('o1');
    const r = await l.totem(() => l.point.cancelar(c.id));
    expect(r.status).toBe('cancelled'); // é o que o totem ouve
    // …mas no banco ela segue aberta: a maquininha não deixou cancelar.
    expect(l.banco.linhas.pointPayment[0].status).toBe('pending');

    await l.passar(MIN);
    l.mp.passarCartao('o1');
    await l.passar(10 * MIN);

    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.mp.estornos).toHaveLength(1);
    expect(l.conferencia('o1')).toMatchObject({
      desfecho: 'estornado',
      estornoStatus: 'feito',
    });
    expect(l.pedido('o1')).toMatchObject({ status: 'cancelado' });
    expect(l.regem.relatarFalha).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: 'o1:devolvido',
        totalCentavos: 1000,
        motivo: expect.stringContaining('não devolva no caixa'),
      }),
    );
  });

  it('a venda que chega DEPOIS de o dinheiro voltar não entra no Regem (nada de comida de graça)', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.aMaquininhaPegou('o1');
    await l.totem(() => l.point.cancelar(c.id));
    l.mp.passarCartao('o1');
    await l.passar(MIN);
    expect(l.mp.comALoja('o1')).toBe(0);

    const r = await l.vender('o1');

    expect(r).toMatchObject({ cancelado: true });
    expect(l.regem.lancarVendaExterna).not.toHaveBeenCalled();
  });

  it('pago no segundo do cancelamento: o totem que ouve a resposta conclui a venda; o antigo tem o valor devolvido', async () => {
    const novo = await cobrarNoCartao('novo');
    l.mp.passarCartao('novo');
    expect(
      (await l.totem(() => l.point.cancelar(novo.id, { aceitaAprovado: true })))
        .status,
    ).toBe('approved');
    await l.vender('novo');

    const antigo = await cobrarNoCartao('antigo');
    l.mp.passarCartao('antigo');
    expect((await l.totem(() => l.point.cancelar(antigo.id))).status).toBe(
      'cancelled',
    );
    await l.passar(HORA);

    expect(l.mp.comALoja('novo')).toBe(1000);
    expect(l.mp.comALoja('antigo')).toBe(0);
  });

  it('quem já ouviu "aprovado" segue com a venda, mesmo que o cancelamento chegue depois', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id); // aprovado
    expect((await l.totem(() => l.point.cancelar(c.id))).status).toBe(
      'approved',
    );
    await l.vender('o1');
    await l.passar(HORA);
    expect(l.mp.comALoja('o1')).toBe(1000);
  });

  it('a criação não respondeu mas a maquininha ACENDEU: quem pagar nela recebe de volta', async () => {
    l.mp.aoCriar = 'sem_resposta';
    await expect(cobrarNoCartao('o1')).rejects.toMatchObject({ status: 503 });
    l.mp.passarCartao('o1');

    await l.passar(5 * MIN);

    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.conferencia('o1').desfecho).toBe('estornado');
  });

  it('maquininha ocupada → 409 com o que fazer; a cobrança esquecida do mesmo totem é tirada dela antes da próxima', async () => {
    await cobrarNoCartao('velha'); // o totem apagou: ninguém cancelou
    l.mp.aMaquininhaPegou('velha');
    const erro = await cobrarNoCartao('o2').catch((e: unknown) => e);
    expect(erro).toMatchObject({ status: 409 });
    expect(String((erro as Error).message)).toContain('Cancele nela');

    // Enquanto ela ainda não pegou, a limpeza resolve sozinha.
    l.mp.cobranca('velha').state = 'OPEN';
    expect((await cobrarNoCartao('o3')).status).toBe('pending');
    expect(l.mp.cobranca('velha').state).toBe('CANCELED');
  });

  describe('o totem que espera a maquininha (app 0.6.17)', () => {
    const desistir = (id: string) =>
      l.totem(() =>
        l.point.cancelar(id, { aceitaAprovado: true, esperaMaquininha: true }),
      );
    const origens = () =>
      l.banco.linhas.pointJournal.map((j) => String(j.origem));

    it('o valor já está na tela dela: ouve isso, e a cobrança segue valendo até ser cancelada lá', async () => {
      const c = await cobrarNoCartao('o1');
      l.mp.aMaquininhaPegou('o1');

      expect(await desistir(c.id)).toMatchObject({
        status: 'pending',
        naMaquininha: true,
      });
      expect(l.conferencia('o1').desistiuEm ?? null).toBeNull();

      l.mp.cancelarNaMaquininha('o1');
      expect((await statusDoCartao(c.id)).status).toBe('cancelled');
      // A maquininha ficou livre: a do próximo cliente entra.
      expect((await cobrarNoCartao('o2')).status).toBe('pending');
    });

    it('mudou de ideia e pagou nela: leva o pedido, e o dinheiro não volta', async () => {
      const c = await cobrarNoCartao('o1');
      l.mp.aMaquininhaPegou('o1');
      await desistir(c.id);
      await l.passar(MIN);
      l.mp.passarCartao('o1');

      expect((await statusDoCartao(c.id)).status).toBe('approved');
      expect(await l.vender('o1')).toMatchObject({ senha: 'T-5' });
      await l.passar(HORA);

      expect(l.mp.comALoja('o1')).toBe(1000);
      expect(l.mp.estornos).toHaveLength(0);
    });

    it('ninguém cancelou nela e o totem largou a cobrança: quem pagar depois recebe de volta', async () => {
      const c = await cobrarNoCartao('o1');
      l.mp.aMaquininhaPegou('o1');
      await desistir(c.id);
      await l.passar(90 * SEG);
      expect(
        (await l.totem(() => l.point.cancelar(c.id, { aceitaAprovado: true })))
          .status,
      ).toBe('cancelled');

      l.mp.passarCartao('o1');
      await l.passar(10 * MIN);
      expect(l.mp.comALoja('o1')).toBe(0);
      expect(l.conferencia('o1').desfecho).toBe('estornado');
    });

    it('o totem apagou no meio da espera: a rotina resolve sozinha, sem cobrar ninguém', async () => {
      const c = await cobrarNoCartao('o1');
      l.mp.aMaquininhaPegou('o1');
      await desistir(c.id);
      await l.passar(6 * MIN);
      l.mp.passarCartao('o1');
      await l.passar(10 * MIN);
      expect(l.mp.comALoja('o1')).toBe(0);
    });

    it('a maquininha ainda não pegou: cancela de longe, com um pedido só ao Mercado Pago', async () => {
      const c = await cobrarNoCartao('o1');
      const r = await desistir(c.id);
      expect(r.status).toBe('cancelled');
      expect(r.naMaquininha).toBeUndefined();
      expect(l.mp.cobranca('o1').state).toBe('CANCELED');
      await l.passar(MIN);
      expect(l.conferencia('o1').desfecho).toBe('sem_cobranca');
    });

    it('já tinha pago: aprovado, e a venda segue', async () => {
      const c = await cobrarNoCartao('o1');
      l.mp.passarCartao('o1');
      expect((await desistir(c.id)).status).toBe('approved');
    });

    it('maquininha ocupada: repete o MESMO pedido até ela ficar livre, cobra uma vez e vende', async () => {
      await cobrarNoCartao('velha');
      l.mp.aMaquininhaPegou('velha');
      const chaves: string[] = [];
      const original = l.mp.fetch;
      vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
        if (init.method === 'POST' && String(url).includes('payment-intents')) {
          chaves.push(
            String(new Headers(init.headers).get('x-idempotency-key')),
          );
        }
        return original(url, init);
      });

      for (let i = 0; i < 4; i++) {
        await expect(cobrarNoCartao('o2')).rejects.toMatchObject({
          status: 409,
        });
        vi.setSystemTime(Date.now() + 4 * SEG);
      }
      l.mp.cancelarNaMaquininha('velha');
      const c = await cobrarNoCartao('o2');
      expect(c.status).toBe('pending');

      // Cada tentativa é um pedido novo para o Mercado Pago: com a chave repetida, ele poderia
      // devolver o "ocupada" da primeira para sempre.
      expect(new Set(chaves).size).toBe(5);
      // O diário conta a recusa uma vez, não a cada 4 segundos.
      expect(origens().filter((o) => o === 'recusada')).toHaveLength(1);

      l.mp.passarCartao('o2');
      expect((await statusDoCartao(c.id)).status).toBe('approved');
      await l.vender('o2');
      await l.passar(HORA);
      expect(l.mp.comALoja('o2')).toBe(1000);
      expect(l.mp.estornos).toHaveLength(0);
    });

    it('a que ficou SEM resposta repete com a mesma chave: a maquininha não acende duas vezes', async () => {
      const chaves: string[] = [];
      const original = l.mp.fetch;
      vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
        if (init.method === 'POST' && String(url).includes('payment-intents')) {
          chaves.push(
            String(new Headers(init.headers).get('x-idempotency-key')),
          );
        }
        return original(url, init);
      });
      l.mp.aoCriar = 'sem_resposta';
      await expect(cobrarNoCartao('o1')).rejects.toMatchObject({ status: 503 });
      l.mp.aoCriar = 'ok';
      await cobrarNoCartao('o1').catch(() => undefined);
      expect(chaves).toEqual(['o1', 'o1']);
    });
  });

  it('a cobrança de OUTRO totem na mesma maquininha não é derrubada', async () => {
    await cobrarNoCartao('do-totem-1');
    l.banco.por('dispositivo', {
      id: 'totem-2',
      tenantId: 't1',
      pointDeviceId: 'POINT-1',
    });
    await expect(
      l.totem(() =>
        l.point.criar(
          { orderId: 'do-totem-2', amountCents: 500 } as never,
          'totem-2',
        ),
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(l.mp.cobranca('do-totem-1').state).toBe('OPEN');
  });

  it('a cobrança de TESTE do painel não entra na limpeza (é de outra API), nem depois de velha', async () => {
    for (let i = 0; i < 5; i++) {
      l.banco.por('pointPayment', {
        tenantId: 't1',
        orderId: `teste-${i}`,
        deviceId: 'POINT-1',
        intentId: `ORD${i}`,
        amountCents: 100,
        createdAt: new Date(Date.now() - 10 * MIN),
      });
    }
    await cobrarNoCartao('o1');
    expect(l.mp.chamadas.filter((c) => c.startsWith('DELETE'))).toEqual([]);
  });

  it('o Mercado Pago falhou por um instante: a cobrança segue aberta e o aprovado chega ao totem', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    l.mp.foraDoAr = true;
    expect((await statusDoCartao(c.id)).status).toBe('pending'); // antes: "error", para sempre
    l.mp.foraDoAr = false;
    expect((await statusDoCartao(c.id)).status).toBe('approved');
  });

  it('o totem apagou antes de o cliente pagar: a rotina tira a cobrança da maquininha', async () => {
    await cobrarNoCartao('o1');
    await l.passar(5 * MIN);
    expect(l.mp.cobranca('o1').state).toBe('CANCELED');
    expect(l.conferencia('o1').desfecho).toBe('sem_cobranca');
  });

  it('antes de 5 minutos a rotina não mexe: o totem ainda está esperando o cliente', async () => {
    await cobrarNoCartao('o1');
    await l.passar(4 * MIN + 45 * SEG);
    expect(l.mp.cobranca('o1').state).toBe('OPEN');
  });

  it('aprovado e a venda não chega (totem sem rede): avisa UMA vez, não devolve, e a venda que chega depois vale', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);

    await l.passar(3 * HORA, MIN);

    expect(l.mp.estornos).toHaveLength(0);
    expect(l.avisos()).toEqual([
      'Pagamento de R$ 10,00 aprovado no totem e a venda não chegou — confira com o cliente',
    ]);
    expect(l.regem.relatarFalha).toHaveBeenCalledTimes(1);
    expect(l.regem.relatarFalha.mock.calls[0][0].idempotencyKey).toBe(
      'o1:conferir',
    );

    await l.vender('o1');
    await l.passar(2 * HORA, MIN);
    expect(l.conferencia('o1').desfecho).toBe('vendido');
    expect(l.mp.comALoja('o1')).toBe(1000);
  });

  it('o totem relata falha com a venda AINDA sendo enviada: a rotina espera a venda, não devolve', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);
    let responder!: () => void;
    l.regem.lancarVendaExterna.mockImplementationOnce(
      () =>
        new Promise((ok) => {
          responder = () =>
            ok({ comandaId: 'cmd-1', senha: 5, senhaPrefixo: 'T', total: 10 });
        }),
    );
    const venda = l.vender('o1');
    await vi.waitFor(() =>
      expect(l.regem.lancarVendaExterna).toHaveBeenCalled(),
    );

    await l.relatarFalha('o1', 'O sistema da loja não respondeu');
    await l.passar(3 * MIN);
    expect(l.mp.estornos).toHaveLength(0);
    expect(l.pedido('o1')?.status).toBe('pendente');

    responder();
    expect(await venda).toMatchObject({ senha: 'T-5' });
    await l.passar(10 * MIN);
    expect(l.conferencia('o1').desfecho).toBe('vendido');
    expect(l.mp.comALoja('o1')).toBe(1000);
  });

  it('a venda entrou e a marca não foi gravada (o banco caiu ali): a rotina vê a venda e encerra', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);
    vi.spyOn(l.registro, 'vendida').mockRejectedValueOnce(
      new Error('banco caiu'),
    );
    expect(await l.vender('o1')).toMatchObject({ senha: 'T-5' });
    expect(l.conferencia('o1').desfecho).toBeNull();

    await l.passar(HORA, MIN);

    expect(l.conferencia('o1').desfecho).toBe('vendido');
    expect(l.avisos()).toEqual([]);
    expect(l.mp.comALoja('o1')).toBe(1000);
  });

  it('loja com servidor: a venda mora no Regem dela — a rotina entrega e não inventa aviso', async () => {
    l.banco.linhas.dispositivo[0].apiBase = 'https://192.168.0.10:3001';
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);
    await l.passar(HORA, MIN);
    expect(l.conferencia('o1').desfecho).toBe('com_a_loja');
    expect(l.avisos()).toEqual([]);
    expect(l.mp.comALoja('o1')).toBe(1000);
  });
});

describe('o totem que reinicia pergunta pelo que ficou no meio', () => {
  const recuperar = (orderId: string) =>
    l.totem(() => l.point.statusPorOrder(orderId, 'totem-1'));

  it('poucos minutos depois: "aprovado", e a venda segue', async () => {
    await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await l.passar(2 * MIN);
    expect((await recuperar('o1'))?.status).toBe('approved');
    await l.vender('o1');
    await l.passar(HORA, MIN);
    expect(l.mp.comALoja('o1')).toBe(1000);
  });

  it('apagou logo depois do "aprovado" e voltou em 5 minutos: a compra segue, o dinheiro não volta', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id); // o "aprovado" saiu, e o totem apagou antes de ler
    await l.passar(5 * MIN);
    expect((await recuperar('o1'))?.status).toBe('approved');
    await l.vender('o1');
    await l.passar(HORA, MIN);
    expect(l.mp.comALoja('o1')).toBe(1000);
    expect(l.conferencia('o1').desfecho).toBe('vendido');
  });

  it('horas depois: o cliente já foi embora — o dinheiro volta em vez de a cozinha fazer o pedido', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id); // o "aprovado" saiu, e o totem apagou antes de ler
    await l.passar(2 * HORA, MIN);
    expect((await recuperar('o1'))?.status).toBe('cancelled');
    await l.passar(10 * MIN);
    expect(l.mp.comALoja('o1')).toBe(0);
  });

  it('a venda que já foi enviada não é desfeita pela recuperação', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);
    await l.vender('o1');
    await l.passar(2 * HORA, MIN);
    expect((await recuperar('o1'))?.status).toBe('approved');
    await l.passar(HORA, MIN);
    expect(l.mp.comALoja('o1')).toBe(1000);
  });

  it.each(['cartão', 'PIX'])(
    '%s pago semanas atrás, antes de existir a conferência: não vira pedido, e uma pessoa fica sabendo',
    async (meio) => {
      if (meio === 'PIX') {
        await cobrarNoPix('o1');
        l.mp.pagarPix('o1');
      } else {
        await cobrarNoCartao('o1');
        l.mp.passarCartao('o1');
      }
      l.banco.linhas.pagamentoConferencia.length = 0;
      vi.setSystemTime(Date.now() + 20 * 24 * HORA);

      const resposta = await (meio === 'PIX'
        ? l.totem(() => l.pix.statusPixPorOrder('o1', 'totem-1'))
        : recuperar('o1'));
      await l.passar(10 * MIN);

      expect(resposta?.status).toBe('cancelled');
      expect(l.avisos()).toEqual([
        'Pagamento de R$ 10,00 aprovado no totem e a venda não chegou — confira com o cliente',
      ]);
      expect(l.conferencia('o1')).toMatchObject({
        desfecho: 'manual',
        dispositivoId: 'totem-1',
      });
      // A loja pode já ter devolvido no balcão: nada volta sozinho.
      expect(l.mp.comALoja('o1')).toBe(1000);
    },
  );
});

describe('PIX', () => {
  it('o totem cancela: o QR deixa de valer na hora', async () => {
    const c = await cobrarNoPix('p1');
    expect((await l.totem(() => l.pix.cancelarPix(c.id))).status).toBe(
      'cancelled',
    );
    expect(l.mp.pagarPix('p1')).toBe(false); // o celular do cliente recusa
    await l.passar(MIN);
    expect(l.conferencia('p1').desfecho).toBe('sem_cobranca');
  });

  it('pago no último segundo: o cancelamento responde "aprovado" e a venda sai', async () => {
    const c = await cobrarNoPix('p1');
    l.mp.pagarPix('p1');
    expect((await l.totem(() => l.pix.cancelarPix(c.id))).status).toBe(
      'approved',
    );
    await l.vender('p1', 'pix');
    await l.passar(HORA, MIN);
    expect(l.mp.comALoja('p1')).toBe(1000);
  });

  it('o APK antigo desiste calado e o cliente paga 6 minutos depois → o valor volta', async () => {
    await cobrarNoPix('p1');
    await l.passar(6 * MIN);
    expect(l.mp.pagarPix('p1')).toBe(true);
    await l.passar(10 * MIN);
    expect(l.mp.comALoja('p1')).toBe(0);
    expect(l.conferencia('p1').desfecho).toBe('estornado');
  });

  it('o totem relata a desistência → a rotina derruba o QR em segundos', async () => {
    await cobrarNoPix('p1');
    await l.relatarFalha('p1', 'Tempo esgotado', 'pix');
    await l.passar(30 * SEG);
    expect(l.mp.pagarPix('p1')).toBe(false);
  });

  it('o QR do Mercado Pago nasce com validade de 35 minutos, com o fuso escrito (não 24 horas)', async () => {
    const c = await cobrarNoPix('p1');
    expect(l.mp.pagamentos[0].date_of_expiration).toBe(
      '2026-12-24T22:35:00.000+00:00',
    );
    expect(c.expiresAt).toEqual(new Date('2026-12-24T22:35:00Z'));
  });

  it('se ele recusar a validade, o PIX sai mesmo assim (com outra chave)', async () => {
    l.mp.recusaValidade = true;
    expect((await cobrarNoPix('p1')).status).toBe('pending');
    expect(l.mp.pagamentos[0].date_of_expiration).toBeUndefined();
  });

  it('vencido no relógio mas PAGO no Mercado Pago: vale o que ele diz', async () => {
    const c = await cobrarNoPix('p1');
    l.mp.pagarPix('p1');
    vi.setSystemTime(Date.now() + 36 * MIN);
    // A rotina não rodou; o totem pergunta agora.
    expect((await statusDoPix(c.id)).status).toBe('approved');
  });
});

describe('o que o totem ouve de um pagamento já devolvido', () => {
  it.each(['cartão', 'PIX'])(
    '%s: "cancelado" — a palavra "devolvido" ele não conhece, e deixaria o pedido preso',
    async (meio) => {
      const pix = meio === 'PIX';
      const cobrar = () => (pix ? cobrarNoPix('o1') : cobrarNoCartao('o1'));
      const c = await cobrar();
      const status = () => (pix ? statusDoPix(c.id) : statusDoCartao(c.id));
      const recuperar = () =>
        l.totem<{ status: string } | null>(() =>
          pix ? l.pix.statusPixPorOrder('o1') : l.point.statusPorOrder('o1'),
        );
      if (pix) l.mp.pagarPix('o1');
      else l.mp.passarCartao('o1');
      expect((await status()).status).toBe('approved');

      await l.pedirEstorno('o1');

      expect((await status()).status).toBe('cancelled');
      expect((await recuperar())?.status).toBe('cancelled');
      expect((await cobrar()).status).toBe('cancelled');
    },
  );
});

describe('o Regem recusou a venda depois de o cliente pagar', () => {
  beforeEach(() => {
    l.regem.lancarVendaExterna.mockRejectedValue(
      new RegemRecusouError(400, 'total diferente', 'Venda no Regem: 400'),
    );
  });

  async function pagarERecusar() {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);
    await expect(l.vender('o1')).rejects.toMatchObject({ status: 422 });
  }

  it('o totem pede o estorno → UM estorno, acompanhado até o Mercado Pago confirmar', async () => {
    await pagarERecusar();
    expect(await l.pedirEstorno('o1')).toMatchObject({
      estorno: { feito: true },
    });
    await l.passar(10 * MIN);
    expect(l.mp.estornos).toHaveLength(1);
    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.conferencia('o1').desfecho).toBe('estornado');
  });

  it('o totem apagou antes de pedir → a rotina pede por ele depois de um minuto', async () => {
    await pagarERecusar();
    await l.passar(45 * SEG);
    expect(l.mp.estornos).toHaveLength(0); // a vez é do totem
    await l.passar(5 * MIN);
    expect(l.mp.estornos).toHaveLength(1);
    expect(l.mp.comALoja('o1')).toBe(0);
  });

  it('o totem e a rotina pedem ao mesmo tempo → um estorno só (a mesma chave)', async () => {
    await pagarERecusar();
    vi.setSystemTime(Date.now() + 2 * MIN);
    await Promise.all([l.rotina.tick(), l.pedirEstorno('o1')]);
    await l.passar(10 * MIN);
    expect(l.mp.estornos).toHaveLength(1);
    expect(l.mp.comALoja('o1')).toBe(0);
  });

  describe('o cliente vai ao balcão com o papel na mão', () => {
    it('o atendente acha o caso em Cupons, com o motivo, e sabe que não devolve no caixa', async () => {
      await pagarERecusar();
      await l.pedirEstorno('o1', 'Venda recusada pelo sistema da loja');
      await vi.waitFor(() =>
        expect(l.aoBalcao()).toEqual([
          [
            'o1:devolvido',
            'Pago no totem (R$ 10,00) e sem pedido: O sistema da loja recusou a venda: total diferente. O valor volta ao cliente pelo Mercado Pago — não devolva no caixa.',
          ],
        ]),
      );
      expect(l.regem.relatarFalha.mock.calls[0][0]).toMatchObject({
        totalCentavos: 1000,
        senhaPlataforma: '42',
        itens: [{ codigoPdv: 'X1', quantidade: 1 }],
      });

      await l.passar(HORA, MIN);
      expect(l.aoBalcao()).toHaveLength(1);
    });

    it('o Mercado Pago recusou: Cupons manda devolver, e o totem que repete o pedido não devolve outra vez', async () => {
      await pagarERecusar();
      l.mp.aoEstornar = 'recusa';
      await l.pedirEstorno('o1');
      await vi.waitFor(() =>
        expect(l.aoBalcao()).toEqual([
          [
            'o1:devolver',
            'O Mercado Pago não devolveu R$ 10,00, pago no totem em 24/12. Confira com o cliente e devolva por outro meio.',
          ],
        ]),
      );

      l.mp.aoEstornar = 'aprova'; // o saldo voltou, e o balcão já devolveu em dinheiro
      const r = await l.pedirEstorno('o1');
      expect(r.estorno).toMatchObject({ feito: false, situacao: 'negado' });
      await l.passar(24 * HORA, 10 * MIN);
      expect(l.mp.estornos).toHaveLength(0);
    });

    it('o Regem demora a gravar o aviso: o totem não fica esperando', async () => {
      await pagarERecusar();
      l.regem.relatarFalha.mockReturnValue(new Promise(() => undefined));
      expect(await l.pedirEstorno('o1')).toMatchObject({
        estorno: { feito: true },
      });
    });

    it('o aviso que falha não vira erro para o totem', async () => {
      await pagarERecusar();
      l.regem.relatarFalha.mockRejectedValue(new Error('caiu'));
      expect(await l.pedirEstorno('o1')).toMatchObject({
        estorno: { feito: true },
      });
      await vi.waitFor(() => expect(l.regem.relatarFalha).toHaveBeenCalled());
    });
  });
});

describe('o estorno pedido pelo totem que o balcão não precisa ouvir pelo GoGeM', () => {
  async function pagarNoCartao() {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);
  }
  /** O aviso sai depois da resposta: dá a ele o tempo de sair, se fosse sair. */
  const umInstante = () => new Promise((ok) => setTimeout(ok, 20));

  it('a venda existe no Regem: é por ela que o balcão acha o cliente', async () => {
    await pagarNoCartao();
    await l.vender('o1');
    await l.pedirEstorno('o1', 'pedido cancelado no sistema da loja');
    await umInstante();
    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.aoBalcao()).toEqual([]);
  });

  it('… mas se o Mercado Pago recusar, quem devolve é o balcão: aí ele precisa ouvir', async () => {
    await pagarNoCartao();
    await l.vender('o1');
    l.mp.aoEstornar = 'recusa';
    await l.pedirEstorno('o1', 'a nota não saiu');
    await vi.waitFor(() =>
      expect(l.aoBalcao().map(([chave]) => chave)).toEqual(['o1:devolver']),
    );
  });

  it('loja com servidor: a venda mora no Regem dela', async () => {
    l.banco.linhas.dispositivo[0].apiBase = 'https://192.168.0.10:3001';
    await pagarNoCartao();
    await l.pedirEstorno('o1', 'a nota não saiu');
    await umInstante();
    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.aoBalcao()).toEqual([]);
  });

  it('nada foi pago: a cobrança ficou aberta, ou nem existiu', async () => {
    await cobrarNoCartao('aberta');
    for (const orderId of ['aberta', 'nenhuma']) {
      const r = await l.pedirEstorno(orderId);
      expect(r.estorno.feito).toBe(false);
    }
    await umInstante();
    expect(l.aoBalcao()).toEqual([]);
  });
});

describe('a mesma venda chega mais de uma vez no mesmo instante', () => {
  it('é um pedido só, e todas as chamadas levam a mesma senha', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);

    const r = await Promise.all([
      l.vender('o1'),
      l.vender('o1'),
      l.vender('o1'),
    ]);

    expect(r.map((x) => x.senha)).toEqual(['T-5', 'T-5', 'T-5']);
    expect(l.banco.linhas.pedido).toHaveLength(1);
    await l.passar(10 * MIN);
    expect(l.conferencia('o1').desfecho).toBe('vendido');
    expect(l.mp.estornos).toHaveLength(0);
  });
});

describe('o estorno que não sai de primeira', () => {
  async function pagoSemVenda() {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);
  }

  it('Mercado Pago sem resposta: diz que está voltando, e a rotina repete até sair — uma vez só', async () => {
    await pagoSemVenda();
    l.mp.foraDoAr = true;
    const r = await l.pedirEstorno('o1');
    // "Devolva no balcão" aqui pagaria duas vezes quando o pedido tivesse chegado lá.
    expect(r.estorno).toMatchObject({ feito: true, situacao: 'processando' });
    await l.passar(3 * MIN);
    l.mp.foraDoAr = false;
    await l.passar(30 * MIN);
    expect(l.mp.estornos).toHaveLength(1);
    expect(l.conferencia('o1').desfecho).toBe('estornado');
  });

  it('o pedido chegou e a resposta se perdeu: a repetição usa a mesma chave', async () => {
    await pagoSemVenda();
    l.mp.aoEstornar = 'sem_resposta';
    await l.pedirEstorno('o1');
    l.mp.aoEstornar = 'aprova';
    await l.passar(30 * MIN);
    expect(l.mp.estornos).toHaveLength(1);
    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.conferencia('o1').desfecho).toBe('estornado');
  });

  it('RECUSADO a quem pediu: o balcão devolve, e a rotina não devolve de novo', async () => {
    await pagoSemVenda();
    l.mp.aoEstornar = 'recusa';
    const r = await l.pedirEstorno('o1');
    expect(r.estorno).toMatchObject({ feito: false, situacao: 'negado' });
    expect(l.avisos()).toEqual([
      'O Mercado Pago recusou o estorno de R$ 10,00 — devolver no balcão',
    ]);
    l.mp.aoEstornar = 'aprova';
    await l.passar(24 * HORA, 10 * MIN);
    expect(l.mp.estornos).toHaveLength(0);
    expect(l.conferencia('o1').desfecho).toBe('manual');
  });

  it('recusado à ROTINA (sem saldo na conta): avisa e tenta de novo, até sair', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    l.mp.aoEstornar = 'recusa';
    await l.totem(() => l.point.cancelar(c.id));
    await l.passar(5 * MIN);
    expect(l.avisos()).toEqual([
      'O Mercado Pago recusou o estorno automático de R$ 10,00 — o GoGeM tenta de novo',
    ]);
    // Se o cliente voltar agora, o balcão sabe que não é para devolver em dinheiro sem olhar.
    expect(l.aoBalcao()).toEqual([
      [
        'o1:recusado',
        'O Mercado Pago ainda não aceitou devolver R$ 10,00, pago no totem em 24/12. O GoGeM continua tentando: antes de devolver por outro meio, confira no Mercado Pago.',
      ],
    ]);
    l.mp.aoEstornar = 'aprova'; // entrou saldo
    await l.passar(HORA, MIN);
    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.mp.estornos[0].chave).toBe('refund_o1_2');
    expect(l.conferencia('o1').desfecho).toBe('estornado');
    expect(l.aoBalcao().map(([chave]) => chave)).toEqual([
      'o1:recusado',
      'o1:devolvido',
    ]);
  });

  it('recusado à rotina TODAS as vezes: para de tentar e pede que uma pessoa devolva', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    l.mp.aoEstornar = 'recusa';
    await l.totem(() => l.point.cancelar(c.id));
    await l.passar(4 * 24 * HORA, 10 * MIN);
    expect(l.avisos()).toEqual([
      'O Mercado Pago recusou o estorno automático de R$ 10,00 — o GoGeM tenta de novo',
      'O Mercado Pago recusou o estorno automático de R$ 10,00 6 vezes — confira com o cliente e devolva por outro meio',
    ]);
    expect(l.aoBalcao().map(([chave]) => chave)).toEqual([
      'o1:recusado',
      'o1:devolver',
    ]);
    expect(l.conferencia('o1')).toMatchObject({
      desfecho: 'manual',
      estornoStatus: 'negado',
    });
    // Voltou a ter saldo depois: ninguém devolve sozinho o que a loja já resolveu.
    l.mp.aoEstornar = 'aprova';
    await l.passar(24 * HORA, 10 * MIN);
    expect(l.mp.estornos).toHaveLength(0);
  });

  it('aceito "em processamento" e NEGADO depois: o pagamento volta a valer e alguém fica sabendo', async () => {
    await pagoSemVenda();
    l.mp.aoEstornar = 'processa';
    await l.pedirEstorno('o1');
    await l.passar(10 * MIN);
    expect(l.conferencia('o1')).toMatchObject({
      estornoStatus: 'pedido',
      desfecho: null,
    });
    l.mp.terminarEstornos(false);
    await l.passar(30 * MIN);
    expect(l.banco.linhas.pointPayment[0].status).toBe('approved');
    expect(l.avisos()[0]).toContain('aceitou e depois negou o estorno');

    l.mp.aoEstornar = 'aprova';
    await l.passar(3 * HORA, MIN);
    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.conferencia('o1').desfecho).toBe('estornado');
  });

  it('negado HORAS depois de aceito: a loja pode já ter devolvido em dinheiro — uma pessoa decide', async () => {
    await pagoSemVenda();
    l.mp.aoEstornar = 'processa';
    await l.pedirEstorno('o1');
    await l.passar(7 * HORA, 10 * MIN);
    l.mp.terminarEstornos(false);
    l.mp.aoEstornar = 'aprova';

    await l.passar(24 * HORA, 10 * MIN);

    expect(l.mp.estornos).toHaveLength(1); // só o que foi negado: ninguém pediu de novo
    expect(l.conferencia('o1')).toMatchObject({
      desfecho: 'manual',
      estornoStatus: 'negado',
    });
    expect(l.avisos()).toEqual([
      'O Mercado Pago aceitou e depois negou o estorno de R$ 10,00 — confira com o cliente e devolva por outro meio',
    ]);
    // Primeiro ouviu que voltava; agora, que não voltou.
    expect(l.aoBalcao().map(([chave]) => chave)).toEqual([
      'o1:devolvido',
      'o1:devolver',
    ]);
    expect(l.aoBalcao()[1][1]).toBe(
      'O Mercado Pago não devolveu R$ 10,00, pago no totem em 24/12. Confira com o cliente e devolva por outro meio.',
    );
  });

  it('a conta do Mercado Pago foi desligada: não diz que devolveu', async () => {
    await pagoSemVenda();
    l.banco.linhas.integracao[0].ativo = false;
    const r = await l.pedirEstorno('o1');
    expect(r.estorno.situacao).toBe('processando'); // antes: o sandbox "aprovava" o estorno
    expect(l.banco.linhas.pointPayment[0].status).toBe('approved');
    l.banco.linhas.integracao[0].ativo = true;
    await l.passar(HORA, MIN);
    expect(l.mp.comALoja('o1')).toBe(0);
  });

  it('a loja devolveu pelo app do Mercado Pago: a venda atrasada do totem não entra', async () => {
    await pagoSemVenda();
    const p = l.mp.pagamentos[0];
    p.status = 'refunded';
    p.transaction_amount_refunded = p.transaction_amount;
    await l.passar(HORA, MIN);
    expect(l.conferencia('o1').desfecho).toBe('estornado');
    expect(await l.vender('o1')).toMatchObject({ cancelado: true });
    expect(l.regem.lancarVendaExterna).not.toHaveBeenCalled();
    expect(l.mp.estornos).toHaveLength(0);
  });

  it('venda feita e cancelada depois no Regem: o dinheiro também é acompanhado até voltar', async () => {
    await pagoSemVenda();
    await l.vender('o1');
    await l.passar(10 * MIN);
    expect(l.conferencia('o1').desfecho).toBe('vendido');
    l.mp.aoEstornar = 'processa';
    await l.totem(() =>
      l.cancelamento.cancelarPorChave(
        { idempotencyKey: 'o1' },
        'desistiu',
        'regem',
      ),
    );
    expect(l.conferencia('o1')).toMatchObject({
      estornoStatus: 'pedido',
      desfecho: null,
    });
    l.mp.terminarEstornos(true);
    await l.passar(10 * MIN);
    expect(l.conferencia('o1').desfecho).toBe('estornado');
  });
});

describe('cancelada no Regem, e o Mercado Pago recusa devolver (conta sem saldo)', () => {
  const cancelarNoRegem = () =>
    l.totem(() =>
      l.cancelamento.cancelarPorChave(
        { idempotencyKey: 'o1' },
        'o cliente desistiu',
        'regem',
      ),
    );
  const pedidosAoMercadoPago = () =>
    l.mp.chamadas.filter((c) => /^POST .*\/refunds$/.test(c)).length;

  beforeEach(async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await statusDoCartao(c.id);
    await l.vender('o1');
    l.mp.aoEstornar = 'recusa';
  });

  it('o GoGeM tenta de novo sozinho; o Regem, que reenvia o aviso, só ouve em que pé está', async () => {
    const primeira = await cancelarNoRegem();
    expect(primeira.estorno).toMatchObject({
      feito: false,
      situacao: 'processando',
    });
    expect(primeira.estorno.mensagem).toContain('não devolva no caixa');
    for (const minutos of [1, 2, 5, 10]) {
      await l.passar(minutos * MIN);
      expect((await cancelarNoRegem()).estorno).toMatchObject({
        feito: false,
        situacao: 'processando',
      });
    }
    expect(pedidosAoMercadoPago()).toBe(1);

    l.mp.aoEstornar = 'aprova'; // entrou saldo
    await l.passar(HORA, MIN);

    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.mp.estornos.map((e) => e.chave)).toEqual(['refund_o1_2']);
    expect((await cancelarNoRegem()).estorno.feito).toBe(true);
    expect(l.avisos()).toEqual([
      'O Mercado Pago recusou o estorno de R$ 10,00, venda cancelada no Regem — o GoGeM tenta de novo',
    ]);
    expect(l.aoBalcao()).toEqual([
      [
        'o1:devolvido',
        'O Mercado Pago aceitou devolver R$ 10,00, pago no totem em 24/12 — não devolva no caixa.',
      ],
    ]);
  });

  it('recusado todas as vezes: a loja é avisada para devolver, e o reenvio não devolve outra vez', async () => {
    await cancelarNoRegem();
    await l.passar(4 * 24 * HORA, 10 * MIN);
    expect(l.aoBalcao().map(([chave]) => chave)).toEqual(['o1:devolver']);
    expect(l.conferencia('o1').desfecho).toBe('manual');

    l.mp.aoEstornar = 'aprova'; // o saldo voltou, e a loja já devolveu em dinheiro
    expect((await cancelarNoRegem()).estorno).toMatchObject({
      feito: false,
      situacao: 'negado',
    });
    await l.passar(24 * HORA, 10 * MIN);
    expect(l.mp.estornos).toHaveLength(0);
  });

  it('sem resposta dele não é recusa: o Regem ouve que está voltando, também no reenvio', async () => {
    l.mp.foraDoAr = true;
    for (let vez = 0; vez < 2; vez++) {
      expect((await cancelarNoRegem()).estorno).toMatchObject({
        feito: true,
        situacao: 'processando',
      });
    }
    l.mp.foraDoAr = false;
    l.mp.aoEstornar = 'aprova';
    await l.passar(30 * MIN);
    expect(l.mp.estornos).toHaveLength(1);
    expect(l.mp.comALoja('o1')).toBe(0);
  });

  it('o totem já mandou o cliente ao balcão: o cancelamento no Regem, depois, não devolve outra vez', async () => {
    await l.pedirEstorno('o1', 'o cupom não imprimiu');
    l.mp.aoEstornar = 'aprova';
    const r = await cancelarNoRegem();
    expect(r.estorno).toMatchObject({ feito: false, situacao: 'negado' });
    expect(r.estorno.mensagem).toContain('devolva ao cliente por outro meio');
    await l.passar(24 * HORA, 10 * MIN);
    expect(l.mp.estornos).toHaveLength(0);
  });

  it('o Regem pediu primeiro e o totem mandou o cliente ao balcão: a rotina para', async () => {
    await cancelarNoRegem();
    const r = await l.pedirEstorno('o1', 'o cupom não imprimiu');
    expect(r.estorno.situacao).toBe('negado');
    l.mp.aoEstornar = 'aprova';
    await l.passar(24 * HORA, 10 * MIN);
    expect(l.mp.estornos).toHaveLength(0);
    expect(l.conferencia('o1').desfecho).toBe('manual');
  });
});

describe('a corrida entre "aprovado" e "o totem desistiu"', () => {
  it('só uma das duas vale, em qualquer ordem', async () => {
    for (let i = 0; i < 40; i++) {
      const orderId = `corrida-${i}`;
      await l.totem(() =>
        l.registro.abrir({ orderId, meio: 'point', amountCents: 1000 }),
      );
      const acoes = [
        () => l.registro.avisar(orderId),
        () => l.registro.desistir(orderId, 'cancelou'),
      ];
      if (i % 2) acoes.reverse();
      const r = await l.totem(() => Promise.all(acoes.map((a) => a())));
      expect(r.filter(Boolean), orderId).toHaveLength(1);
      const c = l.conferencia(orderId);
      expect(!!c.avisadoEm !== !!c.desistiuEm, orderId).toBe(true);
    }
  });

  it('a venda e a devolução ao mesmo tempo: ou vende, ou devolve — nunca as duas', async () => {
    for (let i = 0; i < 20; i++) {
      const loja = lojaDeMentira();
      const orderId = `o${i}`;
      const c = await loja.totem(() =>
        loja.point.criar({ orderId, amountCents: 1000 } as never, 'totem-1'),
      );
      loja.mp.passarCartao(orderId);
      await loja.totem(() => loja.point.status(c.id));
      await loja.relatarFalha(orderId, 'desistiu');
      vi.setSystemTime(Date.now() + MIN);
      await Promise.all(
        i % 2
          ? [loja.vender(orderId), loja.rotina.tick()]
          : [loja.rotina.tick(), loja.vender(orderId)],
      );
      await loja.passar(HORA, MIN);
      const vendeu = loja.regem.lancarVendaExterna.mock.calls.length > 0;
      expect(loja.mp.comALoja(orderId), orderId).toBe(vendeu ? 1000 : 0);
    }
  });
});

describe('os avisos (webhooks) do Mercado Pago', () => {
  const SEGREDO = 'assinatura-de-teste';
  const assinar = (texto: string) =>
    createHmac('sha256', SEGREDO).update(texto).digest('hex');

  /** Outra empresa ANTES desta na tabela: sem o filtro, o resolvedor pegava a conta dela. */
  function comOutraEmpresaNaFrente() {
    l.banco.linhas.integracao.unshift({
      id: 'x',
      tenantId: 't0',
      tipo: 'mercadopago',
      ativo: true,
      config: {
        accessToken: 'mp-de-outra-loja',
        deviceId: 'POINT-0',
        segredoDosAvisos: 'segredo-de-outra-loja',
      },
    });
    l.banco.linhas.integracao[1].config.segredoDosAvisos = SEGREDO;
  }

  it('cartão: usa a conta e a assinatura DA EMPRESA da cobrança', async () => {
    comOutraEmpresaNaFrente();
    await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    l.mp.tokens.clear();

    await l.point.webhook(
      { topic: 'point_integration_wh', id: l.mp.cobranca('o1').id },
      {},
      {
        xSignature: `ts=1,v1=${assinar('request-id:r1;ts:1;')}`,
        xRequestId: 'r1',
      },
    );

    expect([...l.mp.tokens]).toEqual(['Bearer mp-t1']);
    expect(l.banco.linhas.pointPayment[0].status).toBe('approved');
  });

  it('PIX: usa a conta e a assinatura DA EMPRESA da cobrança', async () => {
    comOutraEmpresaNaFrente();
    await cobrarNoPix('p1');
    l.mp.pagarPix('p1');
    l.mp.tokens.clear();
    const id = l.mp.pagamentos[0].id;

    await l.pix.webhook(
      { type: 'payment', data: { id } },
      { 'data.id': id },
      {
        xSignature: `ts=1,v1=${assinar(`id:${id};request-id:r1;ts:1;`)}`,
        xRequestId: 'r1',
      },
    );

    expect([...l.mp.tokens]).toEqual(['Bearer mp-t1']);
    expect(l.banco.linhas.pixCharge[0].status).toBe('approved');
  });

  it('"pago" depois de encerrada sem cobrança → a rotina a retoma e devolve', async () => {
    l.banco.linhas.integracao[0].config.segredoDosAvisos = SEGREDO;
    await cobrarNoCartao('o1');
    await l.passar(5 * MIN);
    expect(l.conferencia('o1').desfecho).toBe('sem_cobranca');
    const { id } = l.mp.cobranca('o1');
    l.mp.passarCartao('o1'); // a maquininha cobrou assim mesmo

    await l.point.webhook(
      { topic: 'point_integration_wh', id },
      {},
      {
        xSignature: `ts=1,v1=${assinar('request-id:r1;ts:1;')}`,
        xRequestId: 'r1',
      },
    );
    await l.passar(10 * MIN);

    expect(l.mp.comALoja('o1')).toBe(0);
    expect(l.conferencia('o1').desfecho).toBe('estornado');
  });
});

describe('a rotina', () => {
  it('uma cobrança com erro não segura as outras', async () => {
    const a = await cobrarNoCartao('a');
    l.mp.aMaquininhaPegou('a');
    await l.totem(() => l.point.cancelar(a.id));
    l.mp.passarCartao('a');
    // Uma linha quebrada na frente da fila (sem o pagamento e sem a empresa certa).
    l.banco.por('pagamentoConferencia', {
      tenantId: 't1',
      orderId: 'quebrada',
      meio: 'point',
      amountCents: 1,
      proximaEm: new Date(0),
    });
    const erro = vi
      .spyOn(l.point, 'reconsultar')
      .mockRejectedValueOnce(new Error('banco caiu'));
    await l.passar(MIN);
    expect(erro).toHaveBeenCalled();
    expect(l.mp.comALoja('a')).toBe(0);
  });

  it('a notícia que chega DURANTE a conferida não se perde', async () => {
    await cobrarNoCartao('o1');
    vi.setSystemTime(Date.now() + 5 * MIN);
    // No meio da conferida (a consulta já disse "pendente"), o Mercado Pago avisa que foi pago.
    const original = l.point.cancelarAbandonada.bind(l.point);
    vi.spyOn(l.point, 'cancelarAbandonada').mockImplementationOnce(
      async (orderId) => {
        const r = await original(orderId);
        l.mp.passarCartao(orderId);
        vi.setSystemTime(Date.now() + SEG);
        await l.registro.apareceuPaga(orderId);
        return r;
      },
    );
    await l.rotina.tick();
    expect(l.conferencia('o1').desfecho).toBeNull(); // segue aberta
    await l.passar(10 * MIN);
    expect(l.mp.comALoja('o1')).toBe(0);
  });

  it('"pago" chegando enquanto ela deixa para depois: volta na volta seguinte, não daqui a um minuto', async () => {
    await cobrarNoCartao('o1');
    l.mp.aMaquininhaPegou('o1'); // daqui em diante só se cancela nela
    vi.setSystemTime(Date.now() + 5 * MIN);
    const original = l.point.cancelarAbandonada.bind(l.point);
    vi.spyOn(l.point, 'cancelarAbandonada').mockImplementationOnce(
      async (orderId) => {
        const r = await original(orderId);
        l.mp.passarCartao(orderId);
        vi.setSystemTime(Date.now() + SEG);
        await l.registro.apareceuPaga(orderId);
        return r;
      },
    );
    await l.rotina.tick();
    await l.passar(15 * SEG);
    expect(l.mp.comALoja('o1')).toBe(0);
  });

  it('duas APIs no ar (troca de versão): cada cobrança é resolvida por uma só, com um aviso só', async () => {
    const c = await cobrarNoCartao('o1');
    l.mp.passarCartao('o1');
    await l.totem(() => l.point.cancelar(c.id));
    vi.setSystemTime(Date.now() + MIN);

    await Promise.all([l.rotina.tick(), l.criarRotina().tick()]);

    expect(
      l.mp.chamadas.filter(
        (x) => x.startsWith('POST') && x.endsWith('refunds'),
      ),
    ).toHaveLength(1);
    expect(l.avisos()).toHaveLength(1);
    expect(l.aoBalcao()).toHaveLength(1);
  });
});
