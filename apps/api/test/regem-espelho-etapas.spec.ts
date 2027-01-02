import { describe, expect, it, vi } from 'vitest';
import { RegemImportService } from '../src/integracoes/regem/regem-import.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import type { CardapioService } from '../src/cardapio/cardapio.service';
import type { RegemCatalogClient } from '../src/integracoes/regem/regem-catalog.client';

/**
 * ERR-097 — o Regem separou a etapa de um produto em duas, e o totem ficou com a antiga (o preço de outro
 * tamanho) ou sem etapa nenhuma (o produto por R$ 0,00): o ciclo só levava os valores do que já tinha sido
 * importado. Cada caso roda o ciclo inteiro num banco em memória e compara o cardápio do totem com o do Regem.
 */

interface Opcao {
  id: string;
  grupoId: string;
  nome: string;
  precoCentavosDelta: number;
  disponivel: boolean;
  imagemUrl: string | null;
  ordem: number;
  externalRefs: unknown;
}
interface Grupo {
  id: string;
  nome: string;
  min: number;
  max: number | null;
  obrigatorio: boolean;
  permiteRepetir: boolean;
}
interface Link {
  id: string;
  produtoId: string;
  grupoId: string;
  ordem: number;
}
interface Produto {
  id: string;
  nome: string;
  descricao: string | null;
  precoCentavos: number;
  disponivel: boolean;
  externalRefs: unknown;
}
type Linha = { id: string };

const regem = (codigo: string, id?: string) => [
  { sistema: 'regem', codigo_pdv: codigo, ...(id ? { regem_id: id } : {}) },
];

/** O cadastro do totem em memória, com as chamadas do Prisma que o ciclo usa. */
function totem(config: Record<string, string> = {}) {
  const t = {
    produtos: [] as Produto[],
    links: [] as Link[],
    grupos: [] as Grupo[],
    opcoes: [] as Opcao[],
  };
  let n = 0;
  let gravacoes = 0;
  const um = <T extends Linha>(lista: T[], id: string): T => {
    const achado = lista.find((x) => x.id === id);
    if (!achado) throw new Error(`Record to update not found (${id})`);
    return achado;
  };
  // Cada chamada devolve a vez, como o banco: dois ciclos ao mesmo tempo se misturam de verdade.
  const vez = () => new Promise<void>((ok) => setTimeout(ok, 0));
  const grava = <T extends Linha>(lista: T[]) => ({
    create: async ({ data }: { data: Omit<T, 'id'> }) => {
      await vez();
      gravacoes += 1;
      const novo = { id: `novo-${++n}`, ...data } as T;
      lista.push(novo);
      return novo;
    },
    update: async (a: { where: { id: string }; data: Partial<T> }) => {
      await vez();
      gravacoes += 1;
      return Object.assign(um(lista, a.where.id), a.data);
    },
    updateMany: async (a: {
      where: { id: { in: string[] } };
      data: Partial<T>;
    }) => {
      await vez();
      gravacoes += 1;
      for (const id of a.where.id.in) Object.assign(um(lista, id), a.data);
    },
    delete: async ({ where }: { where: { id: string } }) => {
      await vez();
      gravacoes += 1;
      lista.splice(lista.indexOf(um(lista, where.id)), 1);
    },
  });
  const grupo = (id: string) => ({
    ...um(t.grupos, id),
    opcoes: t.opcoes.filter((o) => o.grupoId === id).map((o) => ({ ...o })),
    _count: { produtos: t.links.filter((l) => l.grupoId === id).length },
  });
  const complementos = (produtoId: string) =>
    t.links
      .filter((l) => l.produtoId === produtoId)
      .sort((a, b) => a.ordem - b.ordem)
      .map((l) => ({ ...l, grupo: grupo(l.grupoId) }));
  const prisma = {
    integracao: { findFirst: async () => ({ id: 'i-1', config }) },
    catalogoConflito: {
      findMany: async () => [],
      create: async () => ({}),
    },
    produto: {
      ...grava(t.produtos),
      findMany: async () => {
        await vez();
        return t.produtos.map((p) => ({
          ...p,
          complementos: complementos(p.id),
        }));
      },
    },
    produtoComplemento: {
      ...grava(t.links),
      findMany: async () => {
        await vez();
        return t.links.map((l) => ({
          ...l,
          produto: { ...um(t.produtos, l.produtoId) },
          grupo: grupo(l.grupoId),
        }));
      },
    },
    complementoGrupo: grava(t.grupos),
    complementoOpcao: {
      ...grava(t.opcoes),
      findMany: async () => {
        await vez();
        return t.opcoes.map((o) => ({ ...o }));
      },
    },
  };
  const client = { fetchCatalogo: vi.fn() };
  const service = new RegemImportService(
    prisma as unknown as PrismaService,
    client as unknown as RegemCatalogClient,
    {
      resolverAlvo: async () => 'card-1',
    } as unknown as CardapioService,
  );

  const api = {
    t,
    prisma,
    service,
    client,
    gravacoes: () => gravacoes,
    produto(id: string, codigo: string, extra: Partial<Produto> = {}) {
      t.produtos.push({
        id,
        nome: id,
        descricao: null,
        precoCentavos: 0,
        disponivel: true,
        externalRefs: regem(codigo, `r-${id}`),
        ...extra,
      });
      return api;
    },
    /** Uma etapa do totem, em um ou mais produtos. Opção: [nome, reais, código do Regem]. */
    etapa(
      id: string,
      produtos: string[],
      nome: string,
      opcoes: [nome: string, reais: number, codigo?: string][],
      extra: Partial<Grupo> = {},
    ) {
      t.grupos.push({
        id,
        nome,
        min: 1,
        max: 1,
        obrigatorio: true,
        permiteRepetir: false,
        ...extra,
      });
      for (const produtoId of produtos)
        t.links.push({
          id: `${produtoId}/${id}`,
          produtoId,
          grupoId: id,
          ordem: t.links.filter((l) => l.produtoId === produtoId).length,
        });
      opcoes.forEach(([nomeDaOpcao, reais, codigo], ordem) =>
        t.opcoes.push({
          id: `${id}.${ordem}`,
          grupoId: id,
          nome: nomeDaOpcao,
          precoCentavosDelta: reais * 100,
          disponivel: true,
          imagemUrl: null,
          ordem,
          externalRefs: codigo ? regem(codigo, `v1-${id}.${ordem}`) : [],
        }),
      );
      return api;
    },
    async ciclo(...produtos: ReturnType<typeof rp>[]) {
      client.fetchCatalogo.mockResolvedValue({
        geradoEm: 'x',
        categorias: [],
        produtos,
      });
      return service.sincronizarLinkados();
    },
    /** O que o totem mostra do produto: cada etapa com as opções, o código e o preço. */
    mostra: (produtoId: string) =>
      Object.fromEntries(
        complementos(produtoId).map(({ grupo: g }) => [
          g.nome,
          g.opcoes.map(
            (o) =>
              `${o.nome} ${codigoDe(o.externalRefs)} ${o.precoCentavosDelta}`,
          ),
        ]),
      ),
  };
  return api;
}

const codigoDe = (refs: unknown) =>
  (refs as { codigo_pdv: string }[])[0]?.codigo_pdv ?? '-';

/** Produto do Regem (o par de `produto(id, …)`) com as etapas dadas. */
const rp = (
  id: string,
  codigo: string,
  grupos: unknown,
  extra: object = {},
) => ({
  id: `r-${id}`,
  codigo,
  nome: id,
  descricao: null,
  precoVenda: '0',
  ativo: true,
  disponivelCardapio: true,
  grupos,
  ...extra,
});

/** Etapa do Regem. O id das opções muda a cada chamada, como lá. */
let versao = 1;
const rg = (
  nome: string,
  opcoes: [nome: string, reais: number | null | undefined, codigo?: string][],
  extra: object = {},
) => {
  versao += 1;
  return {
    id: `g${versao}`,
    nome,
    min: 1,
    max: 1,
    obrigatorio: true,
    regra: 'uma',
    ordem: 0,
    opcoes: opcoes.map(([nomeDaOpcao, reais, codigo], ordem) => ({
      id: `v${versao}-${nome}.${ordem}`,
      nome: nomeDaOpcao,
      codigoPdv: codigo ?? null,
      precoDelta: reais == null ? reais : reais.toFixed(2),
      disponivel: true,
      ordem,
    })),
    ...extra,
  };
};

describe('o ciclo deixa as etapas do totem iguais às do Regem (ERR-097)', () => {
  it('o caso da loja: a etapa virou duas, uma por tamanho — cada produto fica com a dele', async () => {
    const loja = totem()
      .produto('suco-500', '900')
      .produto('suco-700', '901')
      .etapa('e1', ['suco-700'], 'Escolha o sabor', [
        ['Uva', 15, '71'],
        ['Manga', 18, '72'],
      ]);

    const r = await loja.ciclo(
      rp('suco-500', '900', [
        rg('Sabor de 500 ml', [
          ['Uva', 12, '51'],
          ['Manga', 14, '52'],
        ]),
      ]),
      rp('suco-700', '901', [
        rg('Sabor de 700 ml', [
          ['Uva', 15, '71'],
          ['Manga', 18, '72'],
        ]),
      ]),
    );

    expect(loja.mostra('suco-500')).toEqual({
      'Sabor de 500 ml': ['Uva 51 1200', 'Manga 52 1400'],
    });
    expect(loja.mostra('suco-700')).toEqual({
      'Sabor de 700 ml': ['Uva 71 1500', 'Manga 72 1800'],
    });
    // A que só mudou de nome é a mesma etapa, com as mesmas opções (a foto posta no painel fica).
    expect(loja.t.links.find((l) => l.produtoId === 'suco-700')?.grupoId).toBe(
      'e1',
    );
    expect(r.alterados).toBeGreaterThan(0);
  });

  it('a etapa de outro tamanho, sem nada em comum, dá lugar à certa', async () => {
    const loja = totem()
      .produto('vitamina-500', '900')
      .etapa('e1', ['vitamina-500'], 'Escolha o sabor', [['Uva', 15, '71']]);

    await loja.ciclo(
      rp('vitamina-500', '900', [rg('Sabor de 500 ml', [['Uva', 12, '51']])]),
    );

    expect(loja.mostra('vitamina-500')).toEqual({
      'Sabor de 500 ml': ['Uva 51 1200'],
    });
    // Sai do produto, não do cadastro: a etapa segue na biblioteca do painel.
    expect(loja.t.grupos.map((g) => g.id)).toContain('e1');
  });

  it('a opção que entrou, a que saiu, a que mudou de preço e de código, e os limites', async () => {
    const loja = totem()
      .produto('lanche', '100')
      .etapa('e1', ['lanche'], 'Adicionais', [
        ['Bacon', 4, '1'],
        ['Ovo', 2, '2'],
        ['Cheddar', 3, '3'],
      ]);

    const r = await loja.ciclo(
      rp('lanche', '100', [
        rg(
          'Adicionais',
          [
            ['Bacon', 5, '1'],
            ['Cheddar', 3, '33'],
            ['Picles', 1, '4'],
          ],
          { min: 0, max: 5, obrigatorio: false, regra: 'varias_com_repeticao' },
        ),
      ]),
    );

    expect(loja.mostra('lanche')).toEqual({
      Adicionais: ['Bacon 1 500', 'Cheddar 33 300', 'Picles 4 100'],
    });
    expect(loja.t.grupos[0]).toMatchObject({
      min: 0,
      max: 5,
      obrigatorio: false,
      permiteRepetir: true,
    });
    expect(r.alterados).toBeGreaterThan(0);
  });

  it('o Regem refez as opções com ids novos e nada mais: guarda os ids e não republica', async () => {
    const loja = totem()
      .produto('lanche', '100')
      .etapa('e1', ['lanche'], 'Adicionais', [['Bacon', 4, '1']]);
    const grupo = rg('Adicionais', [['Bacon', 4, '1']]);
    const igual = rp('lanche', '100', [grupo]);
    expect((await loja.ciclo(igual)).alterados).toBe(0);
    expect(loja.t.opcoes[0].externalRefs).toEqual(
      regem('1', grupo.opcoes[0].id),
    );

    const antes = loja.gravacoes();
    expect((await loja.ciclo(igual)).alterados).toBe(0);
    expect(loja.gravacoes()).toBe(antes);
  });

  it('a etapa e a opção montadas no painel, sem código do Regem, ficam', async () => {
    const loja = totem()
      .produto('lanche', '100')
      .etapa('e1', ['lanche'], 'Adicionais', [
        ['Bacon', 4, '1'],
        ['Sem cebola', 0],
      ])
      .etapa('e2', ['lanche'], 'Ponto da carne', [['Ao ponto', 0]]);

    await loja.ciclo(
      rp('lanche', '100', [rg('Adicionais', [['Bacon', 5, '1']])]),
    );

    expect(loja.mostra('lanche')).toEqual({
      Adicionais: ['Bacon 1 500', 'Sem cebola - 0'],
      'Ponto da carne': ['Ao ponto - 0'],
    });
  });

  it('a etapa que serve a dois produtos: o que mudou ganha a dele, e o outro não muda', async () => {
    const loja = totem()
      .produto('lanche-a', '100')
      .produto('lanche-b', '101')
      .etapa('e1', ['lanche-a', 'lanche-b'], 'Adicionais', [['Bacon', 4, '1']]);

    await loja.ciclo(
      rp('lanche-a', '100', [rg('Adicionais', [['Bacon', 5, '1']])]),
      rp('lanche-b', '101', [rg('Adicionais', [['Bacon', 4, '1']])]),
    );

    expect(loja.mostra('lanche-a')).toEqual({ Adicionais: ['Bacon 1 500'] });
    expect(loja.mostra('lanche-b')).toEqual({ Adicionais: ['Bacon 1 400'] });
  });
});

describe('o que o espelho não faz', () => {
  const lanche = () =>
    totem()
      .produto('lanche', '100')
      .etapa('e1', ['lanche'], 'Adicionais', [['Bacon', 4, '1']]);
  const comBacon = { Adicionais: ['Bacon 1 400'] };

  it('o Regem estava refazendo o produto (a etapa veio sem opções): nada sai neste ciclo', async () => {
    const loja = lanche().etapa('e2', ['lanche'], 'Molho', [['Alho', 1, '9']]);

    const r = await loja.ciclo(rp('lanche', '100', [rg('Adicionais', [])]));

    expect(loja.mostra('lanche')).toEqual({
      ...comBacon,
      Molho: ['Alho 9 100'],
    });
    expect(r.alterados).toBe(0);
  });

  it('o catálogo não traz as etapas do produto: as do totem ficam', async () => {
    const loja = lanche();
    await loja.ciclo(rp('lanche', '100', undefined));
    expect(loja.mostra('lanche')).toEqual(comBacon);
  });

  it('opção nova sem preço conhecido não nasce de graça, nem troca a etapa por uma incompleta', async () => {
    const loja = lanche();
    await loja.ciclo(
      rp('lanche', '100', [rg('Turbine', [['Picanha', undefined, '7']])]),
    );
    expect(loja.mostra('lanche')).toEqual(comBacon);
  });

  it('a loja decide o preço ou a venda pelo painel do totem: as etapas são dela', async () => {
    for (const campo of ['precoSegueRegem', 'dispSegueRegem']) {
      const loja = totem({ [campo]: 'false' })
        .produto('lanche', '100')
        .etapa('e1', ['lanche'], 'Adicionais', [['Bacon', 4, '1']]);
      await loja.ciclo(rp('lanche', '100', [rg('Molho', [['Alho', 1, '9']])]));
      expect(loja.mostra('lanche')).toEqual(comBacon);
    }
  });

  it('um produto que falha não segura os outros, e o que já mudou é publicado', async () => {
    const loja = lanche()
      .produto('suco', '200')
      .etapa('e2', ['suco'], 'Sabor', [['Uva', 9, '51']]);
    // O gerente apagou a opção no painel no meio do ciclo.
    const gravar = loja.prisma.complementoOpcao.update;
    loja.prisma.complementoOpcao.update = async (a) => {
      if (a.where.id === 'e1.0') throw new Error('Record to update not found');
      return gravar(a);
    };

    const r = await loja.ciclo(
      rp('lanche', '100', [rg('Adicionais', [['Bacon com mel', 4, '1']])]),
      rp('suco', '200', [rg('Sabor', [['Uva roxa', 9, '51']])]),
    );

    expect(loja.mostra('suco')).toEqual({ Sabor: ['Uva roxa 51 900'] });
    expect(r.alterados).toBe(1);
  });

  it('dois ciclos ao mesmo tempo (a rotina e o aviso do Regem) não criam a etapa duas vezes', async () => {
    const loja = totem().produto('suco', '200');
    const catalogo = rp('suco', '200', [rg('Sabor', [['Uva', 9, '51']])]);
    await Promise.all([loja.ciclo(catalogo), loja.ciclo(catalogo)]);
    expect(loja.t.links).toHaveLength(1);
    expect(loja.mostra('suco')).toEqual({ Sabor: ['Uva 51 900'] });
  });
});

describe('o produto que saiu do Regem', () => {
  const loja = (config?: Record<string, string>) =>
    totem(config).produto('fica', '100').produto('saiu', '200');
  const aVenda = (l: ReturnType<typeof totem>) =>
    l.t.produtos.filter((p) => p.disponivel).map((p) => p.id);

  it('sai da venda no totem: o Regem recusaria o pedido', async () => {
    const l = loja();
    expect((await l.ciclo(rp('fica', '100', []))).alterados).toBe(1);
    expect(aVenda(l)).toEqual(['fica']);
    expect((await l.ciclo(rp('fica', '100', []))).alterados).toBe(0);
  });

  it('o código dele ainda existe (pode ter sido recriado): fica para a loja conferir', async () => {
    const l = loja();
    await l.ciclo(rp('fica', '100', []), rp('outro', '200', []));
    expect(aVenda(l)).toEqual(['fica', 'saiu']);
  });

  it('nenhum dos ligados veio (catálogo vazio ou de outra loja): não esvazia o totem', async () => {
    const l = loja();
    await l.ciclo();
    await l.ciclo(rp('alheio', '999', []));
    expect(aVenda(l)).toEqual(['fica', 'saiu']);
  });

  it('com a disponibilidade decidida no painel, não mexe', async () => {
    const l = loja({ dispSegueRegem: 'false' });
    await l.ciclo(rp('fica', '100', []));
    expect(aVenda(l)).toEqual(['fica', 'saiu']);
  });
});
