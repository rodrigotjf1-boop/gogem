import { describe, expect, it } from 'vitest';
import { gerarChave } from '../src/dms/integracao-dms';
import {
  cnpjValido,
  escopoDoPedido,
  fraseDaVolta,
  lerCapacidades,
  lerConfigDoGraph,
  permissoesDaTroca,
  segredoValido,
  urlDaPagina,
} from '../src/integracoes/graph/graph.regras';

/**
 * O DMS GRAPH NO GOGEM (G1), as regras sem rede: a configuração da distribuição, o conjunto de
 * permissões de cada pedido, o CNPJ, o segredo da ligação e a leitura do `capacidades`. Valores
 * fictícios.
 */

const BASE = {
  GOGEM_GRAPH_LIGADO: 'true',
  DMS_ID_EMISSOR: 'https://id.teste/oidc/',
  DMS_ID_APLICATIVO: 'app-gogem-de-teste',
  DMS_ID_SEGREDO: 'segredo-de-teste-123456',
};

/** Os dígitos do CNPJ pela conta da Receita, escrita aqui à parte (pesos explícitos). */
function comDigitos(base12: string): string {
  const conta = (s: string, pesos: number[]) => {
    const soma = [...s].reduce((t, c, i) => t + Number(c) * pesos[i], 0);
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  const d1 = conta(base12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = conta(base12 + d1, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return `${base12}${d1}${d2}`;
}

describe('lerConfigDoGraph', () => {
  it('nasce desligado: sem GOGEM_GRAPH_LIGADO nada do Graph aparece', () => {
    expect(lerConfigDoGraph({ ...BASE, GOGEM_GRAPH_LIGADO: '' })).toEqual({
      ligado: false,
      motivo: null,
    });
    expect(lerConfigDoGraph({ ...BASE, GOGEM_GRAPH_LIGADO: 'talvez' })).toEqual(
      { ligado: false, motivo: null },
    );
  });

  it('ligado: a porta de produção, a origem (o iss da volta) e a volta no painel', () => {
    const c = lerConfigDoGraph(BASE);
    expect(c).toEqual({
      ligado: true,
      endereco: 'https://graph.dmstecnologias.com/mcp',
      origem: 'https://graph.dmstecnologias.com',
      volta: 'https://app.gogem.com.br/integracoes/graph/volta',
      emissor: 'https://id.teste/oidc',
      aplicativo: 'app-gogem-de-teste',
      segredo: 'segredo-de-teste-123456',
    });
  });

  it('a porta tem de ser https e terminar em /mcp; a máquina local só fora de produção', () => {
    const com = (url: string, extra: Record<string, string> = {}) =>
      lerConfigDoGraph({ ...BASE, GOGEM_GRAPH_MCP_URL: url, ...extra });
    expect(com('https://graph.teste/mcp/').ligado).toBe(true);
    expect(com('https://graph.teste/outra').ligado).toBe(false);
    expect(com('http://graph.teste/mcp').ligado).toBe(false);
    expect(com('https://usuario:senha@graph.teste/mcp').ligado).toBe(false);
    expect(com('http://localhost:3100/mcp').ligado).toBe(true);
    expect(
      com('http://localhost:3100/mcp', { NODE_ENV: 'production' }),
    ).toEqual(expect.objectContaining({ ligado: false }));
    expect(com('https://10.0.0.5/mcp', { NODE_ENV: 'production' }).ligado).toBe(
      false,
    );
  });

  it('sem a credencial do GoGeM no DMS ID não liga, e diz o motivo', () => {
    for (const falta of [
      'DMS_ID_EMISSOR',
      'DMS_ID_APLICATIVO',
      'DMS_ID_SEGREDO',
    ]) {
      const c = lerConfigDoGraph({ ...BASE, [falta]: '' });
      expect(c.ligado).toBe(false);
      expect(c.ligado ? '' : c.motivo).toContain(falta);
    }
    const torto = lerConfigDoGraph({
      ...BASE,
      GOGEM_PAINEL_URL: 'https://painel.teste/x',
    });
    expect(torto.ligado).toBe(false);
  });
});

describe('escopoDoPedido', () => {
  it('a primeira ligação pede tudo o que o GoGeM pode ter (as opcionais chegam desligadas lá)', () => {
    expect(escopoDoPedido(null, undefined)).toEqual({
      escopo: [
        'imagens.editar',
        'imagens.criar',
        'videos.criar',
        'videos.ajustar',
      ],
    });
  });

  it('"Pedir mais" leva o conjunto inteiro: o que já tem e o novo', () => {
    expect(escopoDoPedido(['imagens.editar'], ['videos.criar'])).toEqual({
      escopo: ['imagens.editar', 'videos.criar'],
    });
    expect(
      escopoDoPedido(['imagens.editar', 'imagens.criar'], ['videos.ajustar']),
    ).toEqual({
      escopo: ['imagens.editar', 'imagens.criar', 'videos.ajustar'],
    });
  });

  it('recusa o que já está liberado, o que não existe e o pedido vazio com a ligação viva', () => {
    expect(
      escopoDoPedido(['imagens.editar', 'videos.criar'], ['videos.criar']),
    ).toHaveProperty('erro');
    expect(
      escopoDoPedido(['imagens.editar'], ['arquivos.analisar']),
    ).toHaveProperty('erro');
    expect(
      escopoDoPedido(['imagens.editar'], ['imagens.editar']),
    ).toHaveProperty('erro');
    expect(escopoDoPedido(['imagens.editar'], 'videos.criar')).toHaveProperty(
      'erro',
    );
    expect(escopoDoPedido(['imagens.editar'], [])).toHaveProperty('erro');
  });
});

describe('cnpjValido', () => {
  it('aceita os dígitos certos, com ou sem pontuação', () => {
    const cnpj = comDigitos('123456780001');
    expect(cnpjValido(cnpj)).toBe(true);
    const pontuado = `${cnpj.slice(0, 2)}.${cnpj.slice(2, 5)}.${cnpj.slice(5, 8)}/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`;
    expect(cnpjValido(pontuado)).toBe(true);
    expect(cnpjValido(comDigitos('987654320002'))).toBe(true);
  });

  it('recusa dígito errado, tamanho errado e dígitos todos iguais', () => {
    const cnpj = comDigitos('123456780001');
    const errado = `${cnpj.slice(0, 13)}${(Number(cnpj[13]) + 1) % 10}`;
    expect(cnpjValido(errado)).toBe(false);
    expect(cnpjValido(cnpj.slice(1))).toBe(false);
    expect(cnpjValido('00000000000000')).toBe(false);
    expect(cnpjValido(null)).toBe(false);
  });
});

describe('o segredo e a página', () => {
  it('só a ligação do Graph com os dígitos de conferência vale', () => {
    expect(segredoValido(gerarChave('lg', 'graph').chave)).toBe(true);
    expect(segredoValido(gerarChave('lg', 'regem').chave)).toBe(false);
    expect(segredoValido(gerarChave('ap', 'graph').chave)).toBe(false);
    // O último caractere é sorteado (resumo em base64url): trocar por um fixo
    // empata com a chave boa 1 vez em 64 — troca sempre por um diferente.
    for (let i = 0; i < 200; i++) {
      const boa = gerarChave('lg', 'graph').chave;
      const ultimo = boa.endsWith('x') ? 'y' : 'x';
      expect(segredoValido(`${boa.slice(0, -1)}${ultimo}`)).toBe(false);
    }
  });

  it('a página que o Graph devolve vale só na origem dele', () => {
    const numero = `urn:ietf:params:oauth:request_uri:gph_${'n'.repeat(43)}`;
    const u = new URL(
      urlDaPagina(
        'https://graph.teste/autorizar',
        'https://graph.teste',
        'app-1',
        numero,
      ),
    );
    expect(u.origin + u.pathname).toBe('https://graph.teste/autorizar');
    expect(u.searchParams.get('client_id')).toBe('app-1');
    expect(u.searchParams.get('request_uri')).toBe(numero);
    const outra = new URL(
      urlDaPagina(
        'https://outro.teste/autorizar',
        'https://graph.teste',
        'app-1',
        numero,
      ),
    );
    expect(outra.origin).toBe('https://graph.teste');
  });
});

describe('o que a porta diz', () => {
  it('lê as permissões do GoGeM e as duas franquias do capacidades', () => {
    const c = lerCapacidades({
      permissoes: [
        { id: 'imagens.editar', concedida: true, disponivel: true },
        { id: 'videos.criar', concedida: false, disponivel: false },
        { id: 'arquivos.analisar', concedida: true, disponivel: true },
      ],
      franquias: {
        leitura: { usados: 1, total: 100, unidade: 'usos' },
        imagem: { usados: 12, total: 60, unidade: 'imagens' },
        video_ia: { usados: 18, total: 120, unidade: 'segundos' },
      },
    });
    expect(c?.permissoes).toEqual([
      { id: 'imagens.editar', concedida: true, disponivel: true },
      { id: 'imagens.criar', concedida: false, disponivel: false },
      { id: 'videos.criar', concedida: false, disponivel: false },
      { id: 'videos.ajustar', concedida: false, disponivel: false },
    ]);
    expect(c?.franquias).toEqual({
      imagem: { usados: 12, total: 60 },
      video: { usados: 18, total: 120 },
    });
  });

  it('fora do formato não vira franquia inventada', () => {
    expect(lerCapacidades(null)).toBeNull();
    expect(lerCapacidades({ franquias: {} })).toBeNull();
    expect(
      lerCapacidades({
        permissoes: [],
        franquias: { imagem: { usados: -1, total: 5 } },
      })?.franquias,
    ).toEqual({ imagem: null, video: null });
  });

  it('as permissões da troca: só as do GoGeM, sem repetir', () => {
    expect(
      permissoesDaTroca([
        'videos.criar',
        'imagens.editar',
        'videos.criar',
        'audio.falar',
        3,
      ]),
    ).toEqual(['imagens.editar', 'videos.criar']);
    expect(permissoesDaTroca('imagens.editar')).toEqual([]);
  });

  it('cada volta sem ligação tem a sua frase', () => {
    const motivos = [
      'access_denied',
      'nao_autorizou_mais',
      'vencido',
      'outra_sessao',
      'emissor',
      'desligado',
      'erro',
    ] as const;
    const frases = new Set(motivos.map((m) => fraseDaVolta(m)));
    expect(frases.size).toBe(motivos.length);
  });
});
