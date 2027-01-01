import { describe, expect, it } from 'vitest';

import { conferirAviso, problemaDaProposta } from '../src/dms/integracao-dms';
import {
  assinarEnvio,
  avisosAoMisterLigados,
  lerEstadoDoMister,
  lerResposta,
  nomeDoTotem,
  passosDaVolta,
  propostaDoTotemParado,
  situacaoDosAvisosAoMister,
  situacaoDoTotem,
  type Aberta,
  type Totem,
} from '../src/integracoes/regem/avisos-ao-mister.regras';
import { EMPRESA, LIGACAO, SEGREDO } from './regem-do-mister';

/** OS AVISOS AO MISTER, sem banco nem rede: o corpo, a assinatura, a conta da volta e as respostas. */
const AGORA = new Date('2027-03-05T22:42:00.000Z');
const LOJA = '00000000-0000-4000-8000-0000000000a1';
const antes = (min: number) => new Date(AGORA.getTime() - min * 60_000);
const totem = (min: number | null, o: Partial<Totem> = {}): Totem => ({
  id: 't3',
  nome: 'Totem 3',
  ultimoSinal: min === null ? null : antes(min),
  conta: true,
  ...o,
});
const proposta = (nome: string) =>
  propostaDoTotemParado({
    numero: 'gog-1',
    chave: `gogem/totem/${LOJA}/t3`,
    empresa: EMPRESA,
    loja: LOJA,
    nome,
    desde: antes(12).toISOString(),
    agora: AGORA,
  });

describe('a chave do produto', () => {
  it('nasce desligada e só liga com um valor de ligar', () => {
    for (const v of [undefined, '', '0', 'false', 'nao']) {
      expect(avisosAoMisterLigados({ AVISOS_AO_MISTER: v })).toBe(false);
    }
    expect(avisosAoMisterLigados({ AVISOS_AO_MISTER: ' 1 ' })).toBe(true);
  });
});

describe('o corpo', () => {
  it('passa na conferência do pacote comum e é o do contrato', () => {
    const p = proposta('Totem 3');
    expect(problemaDaProposta(p)).toBeNull();
    expect(p).toMatchObject({
      tipo: 'totem.parado',
      origem: { produto: 'gogem', regra: 'totem_sem_sinal_ha_10_minutos' },
      se_ninguem_decidir: 'continua_parado',
      vence_em: '2027-03-06T22:42:00.000Z',
    });
    expect(p.fatos.map((f) => [f.fato, f.valor])).toEqual([
      ['aparelho_nome', 'Totem 3'],
      ['desde', '2027-03-05T22:30:00.000Z'],
      ['motivo', 'sem_sinal'],
    ]);
  });

  it.each([
    ['Totem www.exemplo.com.br/x', 'Totem'],
    ['Totem do caixa (11) 90000-0000', 'Totem do caixa'],
    ['Totem "da frente" <b>', 'Totem da frente b'],
    ['contato@exemplo.com', 'Totem'],
    ['   ', 'Totem'],
    ['Totem\u200b 3\n', 'Totem 3'],
    ['Entrada 2 — 1º piso', 'Entrada 2 — 1º piso'],
  ])('o nome %j vira %j e não quebra o corpo', (nome, limpo) => {
    expect(nomeDoTotem(nome)).toBe(limpo);
    expect(problemaDaProposta(proposta(nome))).toBeNull();
  });

  it('o nome comprido é cortado e continua valendo', () => {
    const p = proposta('á'.repeat(300));
    expect(problemaDaProposta(p)).toBeNull();
    expect([...String(p.fatos[0].valor)]).toHaveLength(60);
  });

  it('a assinatura confere com o segredo da própria ligação, sobre o texto que vai', () => {
    const texto = JSON.stringify(proposta('Totem 3'));
    const cab = assinarEnvio(LIGACAO, 'gog-1', texto, AGORA);
    expect(cab['webhook-id']).toBe('gog-1');
    expect(conferirAviso(SEGREDO, cab, texto, AGORA)).toBe(true);
    expect(conferirAviso(SEGREDO, cab, `${texto} `, AGORA)).toBe(false);
    expect(() => assinarEnvio('dms_lg_outro_x', 'n', texto, AGORA)).toThrow(
      TypeError,
    );
  });
});

describe('o totem agora', () => {
  it.each([
    [totem(10), 'com_sinal'],
    [totem(11), 'parado'],
    [totem(7 * 24 * 60), 'parado'],
    [totem(7 * 24 * 60 + 1), 'guardado'],
    [totem(null), 'nao_conta'],
    [totem(11, { conta: false }), 'nao_conta'],
    [undefined, 'nao_conta'],
  ])('caso %#', (t, esperado) => {
    expect(situacaoDoTotem(t, AGORA)).toBe(esperado);
  });
});

describe('os passos da volta', () => {
  const aberta = (o: Partial<Aberta> = {}): Aberta => ({
    loja: LOJA,
    desde: antes(90).toISOString(),
    enviadaEm: antes(61).toISOString(),
    ...o,
  });
  const passos = (o: Partial<Parameters<typeof passosDaVolta>[0]> = {}) =>
    passosDaVolta({
      estado: { lojas: {}, abertas: {} },
      totens: [totem(90)],
      loja: LOJA,
      falar: () => 'sim',
      agora: AGORA,
      ouvindoDesde: antes(600),
      ...o,
    }).map((p) => ('motivo' in p ? `${p.faz} ${p.motivo}` : p.faz));
  const com = (a: Aberta) => ({
    estado: { lojas: {}, abertas: { [`gogem/totem/${LOJA}/t3`]: a } },
  });

  it('começa, repete depois de uma hora e não antes', () => {
    expect(passos()).toEqual(['mandar']);
    expect(passos(com(aberta()))).toEqual(['mandar']);
    expect(passos(com(aberta({ enviadaEm: antes(59).toISOString() })))).toEqual(
      [],
    );
  });

  it('anotado e sem resposta vai de novo; recusado não', () => {
    expect(passos(com(aberta({ enviadaEm: null })))).toEqual(['mandar']);
    expect(passos(com(aberta({ recusada: true })))).toEqual([]);
  });

  it('encerra o que voltou, o guardado e o que não conta mais', () => {
    const a = com(aberta());
    expect(passos({ ...a, totens: [totem(1)] })).toEqual([
      'encerrar resolvido',
    ]);
    expect(passos({ ...a, totens: [totem(7 * 24 * 60 + 1)] })).toEqual([
      'encerrar cancelado',
    ]);
    expect(passos({ ...a, totens: [] })).toEqual(['encerrar cancelado']);
    expect(passos({ ...a, loja: null })).toEqual(['encerrar cancelado']);
  });

  it('sem poder falar: espera, ou esquece', () => {
    const a = { ...com(aberta()), totens: [totem(1)] };
    expect(passos({ ...a, falar: () => 'espere' })).toEqual([]);
    expect(passos({ ...a, falar: () => 'nunca' })).toEqual(['esquecer']);
    expect(passos({ falar: () => 'nunca' })).toEqual([]);
  });

  it('a API que acabou de subir não chama de parada o tempo em que ela esteve fora', () => {
    expect(passos({ ouvindoDesde: antes(9) })).toEqual([]);
    expect(passos({ ouvindoDesde: antes(10) })).toEqual(['mandar']);
    // a parada que já era conhecida continua
    expect(passos({ ...com(aberta()), ouvindoDesde: antes(1) })).toEqual([
      'mandar',
    ]);
  });

  it('nunca passa de 20 abertas na loja', () => {
    const totens = Array.from({ length: 25 }, (_, i) =>
      totem(30, { id: `t${i}` }),
    );
    expect(passos({ totens })).toHaveLength(20);
  });
});

describe('a resposta do Regem', () => {
  const ler = (
    status: number,
    nome?: string,
    retryAfter: string | null = null,
  ) =>
    lerResposta(
      {
        status,
        corpo: nome
          ? { type: `https://x/problemas/${nome}`, detail: 'o motivo' }
          : null,
        retryAfter,
      },
      AGORA,
    );
  const daqui = (ms: number) => new Date(AGORA.getTime() + ms).toISOString();

  it.each([
    [401, 'ligacao-invalida'],
    [403, 'permissao-retirada'],
    [403, 'ligacao-suspensa'],
  ])('%i %s para até um clique novo', (status, nome) => {
    expect(ler(status, nome)).toMatchObject({ tipo: 'parar', motivo: nome });
  });

  it('o token recusado se troca; o corpo recusado não se repete', () => {
    expect(ler(401, 'token-invalido').tipo).toBe('token');
    for (const [s, n] of [
      [400, 'parametro-invalido'],
      [403, 'escopo-insuficiente'],
      [422, 'regra-invalida'],
    ] as const) {
      expect(ler(s, n)).toEqual({
        tipo: 'nao_repetir',
        detalhe: `${s} ${n}: o motivo`,
      });
    }
  });

  it('404: sem o nome do problema, amanhã; com ele, lê os códigos antes', () => {
    expect(ler(404)).toMatchObject({
      tipo: 'esperar',
      ate: daqui(86_400_000),
      reler: false,
    });
    expect(ler(404, 'nao-encontrado')).toMatchObject({
      tipo: 'esperar',
      reler: true,
    });
  });

  it('429 e 503 esperam o Retry-After, ou um minuto; o resto não se sabe', () => {
    expect(ler(429, 'limite-de-chamadas', '900')).toMatchObject({
      ate: daqui(900_000),
    });
    expect(ler(503)).toMatchObject({ tipo: 'esperar', ate: daqui(60_000) });
    expect(ler(500).tipo).toBe('sem_resposta');
    expect(ler(302).tipo).toBe('sem_resposta');
  });
});

describe('o que fica guardado e a linha da tela', () => {
  it('torto ou ausente é vazio', () => {
    const vazio = { lojas: {}, abertas: {} };
    for (const v of [
      null,
      'x',
      [],
      { mister: 1 },
      { mister: { abertas: [] } },
    ]) {
      expect(lerEstadoDoMister(v)).toEqual(vazio);
    }
    expect(
      lerEstadoDoMister({ mister: { abertas: { a: { loja: 'l' } } } }),
    ).toEqual(vazio);
  });

  it('diz o estado dos avisos', () => {
    const em = AGORA.toISOString();
    expect(situacaoDosAvisosAoMister(true, undefined)).toBe('ligados');
    expect(situacaoDosAvisosAoMister(false, undefined)).toBe('sem_permissao');
    expect(
      situacaoDosAvisosAoMister(true, {
        parado: { motivo: 'permissao-retirada', em },
      }),
    ).toBe('sem_permissao');
    expect(
      situacaoDosAvisosAoMister(true, {
        parado: { motivo: 'ligacao-suspensa', em },
      }),
    ).toBe('parados');
  });
});
