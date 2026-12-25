import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  mensagemDoRegem,
  RegemRecusouError,
  RegemSalesClient,
  senhaComSerie,
} from '../src/integracoes/regem/regem-sales.client';
import { esquecerEsperasDoRegem } from '../src/integracoes/regem/chamada-regem';
import type { RegemConfigResolver } from '../src/integracoes/regem/regem-config.resolver';

/**
 * ERR-009 — a CLASSE do erro do Regem tem de chegar ao totem: recusa definitiva (400/422)
 * não se reenvia; queda (rede, 5xx) se reenvia. Antes tudo era `new Error` e virava 500.
 */
function cliente() {
  const resolver = {
    resolve: vi
      .fn()
      .mockResolvedValue({ base: 'https://regem/api/v1', token: 't' }),
  };
  return new RegemSalesClient(resolver as unknown as RegemConfigResolver);
}

const corpo = {
  idempotencyKey: 'k1',
  itens: [{ codigoPdv: 'X1', quantidade: 1 }],
  pagamentos: [{ forma: 'debito', valor: 10 }],
};

function responde(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
}

describe('RegemSalesClient — classe do erro', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('400 do Regem → RegemRecusouError com a mensagem limpa', async () => {
    responde(400, {
      statusCode: 400,
      message: 'Código(s) PDV não encontrado(s) neste tenant: X1',
      error: 'Bad Request',
    });
    const err = await cliente()
      .lancarVendaExterna(corpo)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RegemRecusouError);
    expect((err as RegemRecusouError).motivo).toBe(
      'Código(s) PDV não encontrado(s) neste tenant: X1',
    );
  });

  it('422 também é recusa definitiva', async () => {
    responde(422, { message: ['campo x inválido', 'campo y inválido'] });
    const err = await cliente()
      .lancarVendaExterna(corpo)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RegemRecusouError);
    expect((err as RegemRecusouError).motivo).toBe(
      'campo x inválido; campo y inválido',
    );
  });

  it('503 do Regem (nota em emissão) → erro PASSAGEIRO, não recusa', async () => {
    responde(503, { message: 'A venda ainda está sendo concluída' });
    const err = await cliente()
      .lancarVendaExterna(corpo)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(RegemRecusouError);
  });

  it('rede fora → erro PASSAGEIRO', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    );
    const err = await cliente()
      .lancarVendaExterna(corpo)
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(RegemRecusouError);
    expect(String(err)).toContain('ECONNREFUSED');
  });

  it('dinheiro: 400 também vira recusa definitiva', async () => {
    responde(400, { message: 'Pedido sem itens.' });
    const err = await cliente()
      .lancarTotemDinheiro({ idempotencyKey: 'k1', itens: [] })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RegemRecusouError);
  });
});

describe('RegemSalesClient — 409 do Regem', () => {
  afterEach(() => vi.unstubAllGlobals());

  // A falha deste pagamento já está gravada lá com a mesma chave: reenviar dá sempre o mesmo, e o
  // cliente ficava com a venda "na fila" para sempre.
  it('PAGAMENTO_REGISTRADO_COMO_FALHA → recusa definitiva (o dinheiro volta)', async () => {
    responde(409, {
      code: 'PAGAMENTO_REGISTRADO_COMO_FALHA',
      message: 'A falha deste pagamento já foi registrada.',
    });
    const err = await cliente()
      .lancarVendaExterna(corpo)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RegemRecusouError);
  });

  it.each([[{ message: 'Conflito' }], [{ code: 'OUTRO' }], ['texto solto']])(
    'outro 409 segue PASSAGEIRO: %j',
    async (corpoDoErro) => {
      responde(409, corpoDoErro);
      const err = await cliente()
        .lancarVendaExterna(corpo)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(RegemRecusouError);
    },
  );
});

describe('RegemSalesClient — pedido em dinheiro', () => {
  afterEach(() => vi.unstubAllGlobals());

  const lancar = () =>
    cliente().lancarTotemDinheiro({
      idempotencyKey: 'k1',
      itens: corpo.itens,
      consumo: 'viagem',
    });

  it('a senha é a GRAVADA no pedido (displayId): no reenvio, a nova não seria chamada por ninguém', async () => {
    responde(201, { displayId: '6', senha: 9, senhaPrefixo: 'T' });
    expect(await lancar()).toMatchObject({ senha: 6, senhaPrefixo: 'T' });
    const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body)).consumo).toBe('viagem');
  });

  it('displayId que não é número → a senha', async () => {
    responde(201, { displayId: 'A1B2', senha: 9 });
    expect(await lancar()).toMatchObject({ senha: 9, senhaPrefixo: null });
  });
});

describe('senhaComSerie', () => {
  it('com a série, "T-5"; sem ela, o número; sem senha, nada', () => {
    expect(senhaComSerie(5, 'T')).toBe('T-5');
    expect(senhaComSerie(5, null)).toBe(5);
    expect(senhaComSerie(5, undefined)).toBe(5);
    expect(senhaComSerie(null, 'T')).toBeNull();
    expect(senhaComSerie(undefined, 'T')).toBeNull();
  });
});

describe('RegemSalesClient.conferirVenda — não cobra o que o Regem não receberia', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    esquecerEsperasDoRegem(); // o 429 faz esperar 60 s: não pode vazar para o caso seguinte
  });

  const conferir = () =>
    cliente().conferirVenda({ itens: corpo.itens, totalCentavos: 1000 });

  it('o Regem respondeu: repassa o que ele disse', async () => {
    responde(200, { confere: true, totalCentavos: 1000 });
    expect(await conferir()).toEqual({ situacao: 'confere', pausados: [] });
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toBe(
      'https://regem/api/v1/vendas/externa-pdv/conferir',
    );

    responde(200, {
      confere: false,
      code: 'TOTAL_DIFERENTE_DO_COBRADO',
      message: 'total 157,00',
    });
    expect(await conferir()).toEqual({
      situacao: 'nao_confere',
      codigo: 'TOTAL_DIFERENTE_DO_COBRADO',
      mensagem: 'total 157,00',
    });
  });

  // Defeito só da conferência (Regem sem a rota, resposta estranha): a loja segue vendendo.
  it.each([404, 403])('%i → não se sabe, e segue', async (status) => {
    responde(status, { message: 'x' });
    expect(await conferir()).toEqual({ situacao: 'nao_se_sabe' });
    expect(fetch).toHaveBeenCalledTimes(1); // nem pergunta a saúde: o Regem respondeu
  });

  it('resposta sem "confere" → não se sabe', async () => {
    for (const corpoEstranho of [{ ok: true }, null, { confere: 'sim' }]) {
      responde(200, corpoEstranho);
      expect(await conferir()).toEqual({ situacao: 'nao_se_sabe' });
    }
  });

  it('loja sem a integração do Regem → não se sabe, sem chamar ninguém', async () => {
    responde(200, { confere: true });
    const semIntegracao = new RegemSalesClient({
      resolve: () => Promise.reject(new Error('sem integração')),
    } as unknown as RegemConfigResolver);
    expect(
      await semIntegracao.conferirVenda({
        itens: corpo.itens,
        totalCentavos: 1000,
      }),
    ).toEqual({ situacao: 'nao_se_sabe' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('o que a loja tirou do totem vem junto; campo estranho vale como nenhum', async () => {
    responde(200, { confere: true, pausados: [' 10 ', 7, null, '', '3001'] });
    expect(await conferir()).toEqual({
      situacao: 'confere',
      pausados: ['10', '3001'],
    });
    responde(200, { confere: true, pausados: 'X1' });
    expect(await conferir()).toEqual({ situacao: 'confere', pausados: [] });
  });

  // A venda usa a mesma credencial: seria recusada também, com o cliente já pago.
  it.each([401, 429])(
    '%i → a venda não entraria agora: indisponível',
    async (status) => {
      responde(status, { message: 'x' });
      expect(await conferir()).toMatchObject({ situacao: 'indisponivel' });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('credencial já recusada antes → indisponível, sem chamar o Regem', async () => {
    responde(200, { confere: true });
    const recusado = new RegemSalesClient({
      resolve: () =>
        Promise.resolve({
          base: 'https://regem/api/v1',
          token: '',
          tokenIntegracao: `rgm_it_${'a'.repeat(43)}`,
          credencialRecusada: {
            status: 401,
            detalhe: 'Token revogado.',
            em: new Date().toISOString(),
          },
        }),
    } as unknown as RegemConfigResolver);
    const r = await recusado.conferirVenda({
      itens: corpo.itens,
      totalCentavos: 1000,
    });
    expect(r).toMatchObject({
      situacao: 'indisponivel',
      mensagem: expect.stringContaining('Token revogado'),
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  describe('sem resposta → pergunta se o Regem está de pé', () => {
    /** A conferência falha de um jeito; a saúde responde de outro. */
    const regem = (
      conferencia: () => Promise<Response>,
      saude: () => Promise<Response>,
    ) =>
      vi.stubGlobal(
        'fetch',
        vi.fn((url: unknown) =>
          String(url).endsWith('/health') ? saude() : conferencia(),
        ),
      );
    /** O Regem responde JSON; o proxy e a Cloudflare, texto. */
    const json = (status: number, b: unknown) => () =>
      Promise.resolve(
        new Response(typeof b === 'string' ? b : JSON.stringify(b), { status }),
      );
    const caiu = () => Promise.reject(new Error('ECONNRESET'));

    it('de pé, com o banco: foi só esta chamada → segue com a venda', async () => {
      for (const conferencia of [
        caiu,
        json(500, { statusCode: 500, message: 'erro só desta rota' }),
        json(502, 'Bad Gateway'),
        json(503, 'no available server'),
        json(521, '<html>Web server is down</html>'),
      ]) {
        regem(conferencia, json(200, { status: 'ok', banco: true }));
        expect(await conferir()).toEqual({ situacao: 'nao_se_sabe' });
      }
      const saude = vi
        .mocked(fetch)
        .mock.calls.find((c) => String(c[0]).endsWith('/health'));
      expect(saude?.[0]).toBe('https://regem/api/v1/health');
      // Rota pública: a credencial da loja não vai nela.
      expect(JSON.stringify(saude?.[1]?.headers)).not.toMatch(
        /token|authorization/i,
      );
    });

    it.each([
      ['a saúde também não responde', caiu],
      ['o proxy responde 502 na saúde', json(502, 'Bad Gateway')],
      ['a Cloudflare responde pelo servidor caído', json(521, '<html>')],
      ['de pé, mas sem o banco', json(200, { status: 'ok', banco: false })],
    ])('%s → indisponível', async (_nome, saude) => {
      // 520 a 530: com o servidor do Regem fora do ar, quem responde é a Cloudflare, na frente dele.
      for (const status of [500, 502, 503, 504, 520, 521, 522, 523, 530]) {
        regem(json(status, 'x'), saude);
        expect(await conferir()).toMatchObject({ situacao: 'indisponivel' });
      }
      regem(caiu, saude);
      expect(await conferir()).toMatchObject({ situacao: 'indisponivel' });
    });

    // O próprio Regem diz que não atende: ele está de pé, mas a venda ouviria o mesmo 503.
    it.each([
      { statusCode: 503, message: 'Integração em manutenção.' },
      { status: 503, detail: 'Integração em manutenção.' },
    ])('503 dito pelo Regem → indisponível (%#)', async (corpoDo503) => {
      regem(json(503, corpoDo503), json(200, { status: 'ok', banco: true }));
      expect(await conferir()).toEqual({
        situacao: 'indisponivel',
        mensagem: 'O Regem respondeu 503: Integração em manutenção.',
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });
});

describe('mensagemDoRegem', () => {
  it('corpo que não é JSON → o próprio texto, cortado', () => {
    expect(mensagemDoRegem('Bad Gateway')).toBe('Bad Gateway');
    expect(mensagemDoRegem('')).toBe('sem detalhe');
  });
});

describe('RegemSalesClient — o GoGeM se identifica ao Regem', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('toda chamada leva X-Integrador: gogem ao lado do token', async () => {
    responde(201, { comandaId: 'c1', senha: 1 });
    await cliente().lancarVendaExterna(corpo);
    const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit;
    expect(init.headers).toMatchObject({
      'X-Sync-Token': 't',
      'X-Integrador': 'gogem',
    });
  });
});
