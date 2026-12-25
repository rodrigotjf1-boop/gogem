import { describe, expect, it, vi } from 'vitest';
import { ClienteDmsId } from '../src/integracoes/regem/dms-id.cliente';

/**
 * O token do DMS ID com que o GoGeM fala com o Regem. Ele era trocado no último minuto da vida, dentro
 * da compra de um cliente: o DMS ID fora do ar naquele minuto parava os totens com uma credencial que
 * ainda valia.
 */

const MINUTO = 60_000;

/** O DMS ID de mentira dá um token novo a cada pedido; o relógio é do teste. */
function montar(duraSeg = 3600) {
  const est = { agora: 1_000_000, fora: false, pedidos: 0 };
  let segurar: Promise<void> | null = null;
  const cliente = new ClienteDmsId({
    emissor: 'https://id.exemplo/oidc',
    aplicativo: 'app-de-teste',
    segredo: 'segredo-de-teste',
    recurso: 'https://regem/api/v1/integracao',
    relogio: () => est.agora,
    buscar: vi.fn(async () => {
      const n = ++est.pedidos;
      if (segurar) await segurar;
      if (est.fora) throw new Error('ECONNREFUSED');
      return new Response(
        JSON.stringify({ access_token: `token-${n}`, expires_in: duraSeg }),
      );
    }),
  });
  return {
    cliente,
    est,
    passar: (ms: number) => {
      est.agora += ms;
    },
    /** O DMS ID aceita o pedido e só responde quando `soltar` for chamado. */
    prender: () => {
      let soltar!: () => void;
      segurar = new Promise((ok) => (soltar = ok));
      return soltar;
    },
  };
}

/** Deixa correr o que ficou por trás (a renovação). */
const porTras = () => new Promise((ok) => setTimeout(ok, 0));

describe('ClienteDmsId', () => {
  it('na metade da vida troca o token por trás: quem chama não espera', async () => {
    const { cliente, est, passar, prender } = montar();
    expect(await cliente.token()).toBe('token-1');
    passar(29 * MINUTO);
    expect(await cliente.token()).toBe('token-1');
    expect(est.pedidos).toBe(1);

    passar(2 * MINUTO);
    const soltar = prender(); // o DMS ID demora: a chamada sai com o que está guardado
    expect(await cliente.token()).toBe('token-1');
    expect(est.pedidos).toBe(2);
    soltar();
    await porTras();
    expect(await cliente.token()).toBe('token-2');
    expect(est.pedidos).toBe(2);
  });

  it('DMS ID fora do ar: o guardado serve até o fim da vida dele', async () => {
    const { cliente, est, passar } = montar();
    await cliente.token();
    est.fora = true;
    passar(59 * MINUTO);
    expect(await cliente.token()).toBe('token-1');
    passar(50_000); // faltam 10 s
    expect(await cliente.token()).toBe('token-1');
    passar(6_000); // faltam 4 s: venceria no caminho
    await expect(cliente.token()).rejects.toThrow('O DMS ID não deu o token');
    est.fora = false;
    expect(await cliente.token()).toMatch(/^token-/);
  });

  it('com o DMS ID fora, a renovação é tentada uma vez por minuto, e não a cada chamada', async () => {
    const { cliente, est, passar } = montar();
    await cliente.token();
    est.fora = true;
    passar(31 * MINUTO);
    for (let i = 0; i < 5; i++) {
      await cliente.token();
      await porTras();
    }
    expect(est.pedidos).toBe(2);
    passar(MINUTO);
    await cliente.token();
    expect(est.pedidos).toBe(3);
  });

  it('a conferência pede um token que dure até a venda; a venda usa o que há', async () => {
    const { cliente, est, passar } = montar();
    await cliente.token();
    est.fora = true;
    passar(55 * MINUTO); // faltam 5 min
    await expect(cliente.token(6 * MINUTO)).rejects.toThrow('DMS ID');
    expect(await cliente.token()).toBe('token-1');
    await porTras();
    est.fora = false;
    expect(await cliente.token(6 * MINUTO)).not.toBe('token-1');
  });

  it('token de vida curta: a folga pedida não passa de um quarto dela (senão nenhum serviria)', async () => {
    const { cliente, est, passar } = montar(300);
    expect(await cliente.token(6 * MINUTO)).toBe('token-1');
    passar(2 * MINUTO);
    expect(await cliente.token(6 * MINUTO)).toBe('token-1');
    expect(est.pedidos).toBe(1);
  });

  it('o que o Regem recusou é trocado; sem outro no lugar, segue ele, sem esperar o DMS ID a cada chamada', async () => {
    const { cliente, est } = montar();
    await cliente.token();
    cliente.esquecer();
    expect(await cliente.token()).toBe('token-2');

    est.fora = true;
    cliente.esquecer();
    expect(await cliente.token()).toBe('token-2');
    expect(est.pedidos).toBe(3);
    expect(await cliente.token()).toBe('token-2');
    expect(est.pedidos).toBe(3);
  });

  it('pedidos ao mesmo tempo viram um só', async () => {
    const { cliente, est } = montar();
    const tokens = await Promise.all(
      Array.from({ length: 5 }, () => cliente.token()),
    );
    expect(new Set(tokens)).toEqual(new Set(['token-1']));
    expect(est.pedidos).toBe(1);
  });
});
