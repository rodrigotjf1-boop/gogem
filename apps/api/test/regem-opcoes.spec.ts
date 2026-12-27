import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RegemImportService } from '../src/integracoes/regem/regem-import.service';
import type { RegemCatalogClient } from '../src/integracoes/regem/regem-catalog.client';
import type { CardapioService } from '../src/cardapio/cardapio.service';
import type { PrismaService } from '../src/prisma/prisma.service';

/**
 * ERR-040 — o "Importar catálogo" dava 500 ("Record to update not found") num grupo do Regem com duas opções de
 * MESMO nome e códigos diferentes (dois "Lanche 07"): a opção criada era anotada com o id falso 'novo', e a segunda
 * virava `update` dele. E, casando só pelo nome, as duas viravam uma no GoGeM. Agora: id do Regem → código → nome,
 * cada opção do GoGeM com um par só.
 */

function makeService() {
  let n = 0;
  const prisma = {
    categoria: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(async ({ data }: any) => ({
        id: `gc-${data.nome}`,
        ...data,
      })),
      update: vi.fn().mockResolvedValue({}),
    },
    produto: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(async ({ data }: any) => ({
        id: 'gp-novo',
        ...data,
      })),
      update: vi.fn().mockResolvedValue({}),
    },
    complementoGrupo: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 'gg-novo' }),
      update: vi.fn().mockResolvedValue({}),
    },
    produtoComplemento: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 'pc-1' }),
    },
    complementoOpcao: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(async ({ data }: any) => ({
        id: `go-criada-${++n}`,
        ...data,
      })),
      update: vi.fn().mockResolvedValue({}),
    },
  };
  const client = { fetchCatalogo: vi.fn() };
  const cardapios = { resolverAlvo: vi.fn().mockResolvedValue('card-1') };
  const service = new RegemImportService(
    prisma as unknown as PrismaService,
    client as unknown as RegemCatalogClient,
    cardapios as unknown as CardapioService,
  );
  return { service, prisma, client };
}

/** Um produto do Regem com um grupo e as opções dadas. */
const catalogo = (opcoes: unknown[]) => ({
  geradoEm: 'x',
  categorias: [],
  produtos: [
    {
      id: 'rp-combo',
      codigo: '900',
      nome: 'Combo da casa',
      descricao: null,
      precoVenda: '80.00',
      categoriaId: null,
      disponivelCardapio: true,
      disponivelBalcao: true,
      ativo: true,
      grupos: [
        {
          id: 'rg-1',
          nome: 'Escolha os lanches',
          min: 1,
          max: 2,
          obrigatorio: true,
          ordem: 1,
          opcoes,
        },
      ],
    },
  ],
});

const opcao = (
  id: string | undefined,
  nome: string,
  codigoPdv: string | null,
  ordem: number,
) => ({
  ...(id ? { id } : {}),
  nome,
  precoDelta: '0',
  codigoPdv,
  ordem,
});

/** O GoGeM já tem o grupo ligado ao produto, com estas opções. */
function comGrupoExistente(
  prisma: ReturnType<typeof makeService>['prisma'],
  opcoes: unknown[],
) {
  prisma.produto.findMany.mockResolvedValue([
    {
      id: 'gp-combo',
      externalRefs: [
        { sistema: 'regem', codigo_pdv: '900', regem_id: 'rp-combo' },
      ],
    },
  ]);
  prisma.produtoComplemento.findMany.mockResolvedValue([
    { grupo: { id: 'gg-1', nome: 'Escolha os lanches' } },
  ]);
  prisma.complementoOpcao.findMany.mockResolvedValue(opcoes);
}

describe('importar — a etapa que deixa repetir a opção (27/12/2026)', () => {
  const comRegra = (regra?: string) => {
    const c = catalogo([opcao('ro-a', 'Lanche 07', 'C-840', 1)]);
    if (regra) Object.assign(c.produtos[0].grupos[0], { regra });
    return c;
  };

  it('etapa nova nasce com a regra do Regem; sem a regra (Regem antigo), sem repetir', async () => {
    for (const [regra, espera] of [
      ['varias_com_repeticao', true],
      ['varias_sem_repeticao', false],
      [undefined, false],
    ] as const) {
      const { service, prisma, client } = makeService();
      client.fetchCatalogo.mockResolvedValue(comRegra(regra));
      await service.importar();
      expect(
        prisma.complementoGrupo.create.mock.calls[0][0].data.permiteRepetir,
      ).toBe(espera);
    }
  });

  it('etapa que já existe segue o Regem; o Regem antigo não mexe no que o painel pôs', async () => {
    for (const [regra, espera] of [
      ['varias_com_repeticao', { permiteRepetir: true }],
      [undefined, {}],
    ] as const) {
      const { service, prisma, client } = makeService();
      comGrupoExistente(prisma, []);
      client.fetchCatalogo.mockResolvedValue(comRegra(regra));
      await service.importar();
      const { permiteRepetir } =
        prisma.complementoGrupo.update.mock.calls[0][0].data;
      expect(permiteRepetir === undefined ? {} : { permiteRepetir }).toEqual(
        espera,
      );
    }
  });
});

describe('importar — opções de mesmo nome no mesmo grupo (ERR-040)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('grupo novo com dois "Lanche 07" de códigos diferentes: cria as DUAS, sem update de id falso', async () => {
    const { service, prisma, client } = makeService();
    client.fetchCatalogo.mockResolvedValue(
      catalogo([
        opcao('ro-a', 'Lanche 07', 'C-840', 1),
        opcao('ro-b', 'Lanche 07', 'C-843', 2),
      ]),
    );

    const resumo = await service.importar();

    expect(prisma.complementoOpcao.update).not.toHaveBeenCalled();
    expect(prisma.complementoOpcao.create).toHaveBeenCalledTimes(2);
    const refs = prisma.complementoOpcao.create.mock.calls.map(
      (c: any) => c[0].data.externalRefs,
    );
    expect(refs).toEqual([
      [{ sistema: 'regem', codigo_pdv: 'C-840', regem_id: 'ro-a' }],
      [{ sistema: 'regem', codigo_pdv: 'C-843', regem_id: 'ro-b' }],
    ]);
    expect(resumo.opcoes).toEqual({ criados: 2, atualizados: 0 });
  });

  it('a importação que parou no meio: a opção que já existe casa pelo CÓDIGO e a outra nasce', async () => {
    const { service, prisma, client } = makeService();
    client.fetchCatalogo.mockResolvedValue(
      catalogo([
        opcao('ro-a', 'Lanche 07', 'C-840', 1),
        opcao('ro-b', 'Lanche 07', 'C-843', 2),
      ]),
    );
    // A de 15/11 criou só a primeira (sem id do Regem, como era).
    comGrupoExistente(prisma, [
      {
        id: 'go-840',
        nome: 'Lanche 07',
        externalRefs: [{ sistema: 'regem', codigo_pdv: 'C-840' }],
      },
    ]);

    await service.importar();

    expect(prisma.complementoOpcao.update).toHaveBeenCalledTimes(1);
    expect(prisma.complementoOpcao.update.mock.calls[0][0].where).toEqual({
      id: 'go-840',
    });
    expect(
      prisma.complementoOpcao.update.mock.calls[0][0].data.externalRefs,
    ).toEqual([{ sistema: 'regem', codigo_pdv: 'C-840', regem_id: 'ro-a' }]);
    expect(prisma.complementoOpcao.create).toHaveBeenCalledTimes(1);
    expect(
      prisma.complementoOpcao.create.mock.calls[0][0].data.externalRefs,
    ).toEqual([{ sistema: 'regem', codigo_pdv: 'C-843', regem_id: 'ro-b' }]);
  });

  it('o código vence o nome mesmo vindo DEPOIS na lista: a de código novo não toma o par da outra', async () => {
    const { service, prisma, client } = makeService();
    // A primeira do Regem tem código que o GoGeM não conhece; a segunda é a que o GoGeM já tem (C-840).
    client.fetchCatalogo.mockResolvedValue(
      catalogo([
        opcao('ro-novo', 'Lanche 07', 'C-999', 1),
        opcao('ro-a', 'Lanche 07', 'C-840', 2),
      ]),
    );
    comGrupoExistente(prisma, [
      {
        id: 'go-840',
        nome: 'Lanche 07',
        externalRefs: [{ sistema: 'regem', codigo_pdv: 'C-840' }],
      },
    ]);

    await service.importar();

    expect(prisma.complementoOpcao.update).toHaveBeenCalledTimes(1);
    expect(prisma.complementoOpcao.update.mock.calls[0][0].where).toEqual({
      id: 'go-840',
    });
    expect(
      prisma.complementoOpcao.update.mock.calls[0][0].data.externalRefs[0]
        .codigo_pdv,
    ).toBe('C-840');
    expect(
      prisma.complementoOpcao.create.mock.calls[0][0].data.externalRefs[0]
        .codigo_pdv,
    ).toBe('C-999');
  });

  it('pelo id do Regem: o código trocado no Regem acompanha na MESMA opção', async () => {
    const { service, prisma, client } = makeService();
    client.fetchCatalogo.mockResolvedValue(
      catalogo([opcao('ro-a', 'Lanche sete', 'C-77', 1)]),
    );
    comGrupoExistente(prisma, [
      {
        id: 'go-840',
        nome: 'Lanche 07',
        externalRefs: [
          { sistema: 'regem', codigo_pdv: 'C-840', regem_id: 'ro-a' },
        ],
      },
    ]);

    await service.importar();

    expect(prisma.complementoOpcao.create).not.toHaveBeenCalled();
    expect(prisma.complementoOpcao.update.mock.calls[0][0]).toMatchObject({
      where: { id: 'go-840' },
      data: {
        nome: 'Lanche sete',
        externalRefs: [
          { sistema: 'regem', codigo_pdv: 'C-77', regem_id: 'ro-a' },
        ],
      },
    });
  });

  it('opção sem código (informativa) segue casando pelo nome', async () => {
    const { service, prisma, client } = makeService();
    client.fetchCatalogo.mockResolvedValue(
      catalogo([opcao('ro-s', 'Sem molho', null, 1)]),
    );
    comGrupoExistente(prisma, [
      { id: 'go-s', nome: 'sem molho ', externalRefs: [] },
    ]);

    await service.importar();

    expect(prisma.complementoOpcao.create).not.toHaveBeenCalled();
    expect(prisma.complementoOpcao.update.mock.calls[0][0]).toMatchObject({
      where: { id: 'go-s' },
      data: { externalRefs: [] },
    });
  });
});

/**
 * Foto e venda da opção vindas do Regem (pedido do dono, 09/12/2026): o tema do totem mostra a foto do adicional
 * e a opção pausada no Regem sai do totem. O Regem antigo (sem os campos) não muda nada; sem foto no Regem, a
 * posta no painel fica.
 */
describe('importar — foto e venda da opção', () => {
  beforeEach(() => vi.clearAllMocks());

  it('grupo novo: a opção nasce com a foto e a venda do Regem; a do Regem antigo nasce à venda e sem foto', async () => {
    const { service, prisma, client } = makeService();
    client.fetchCatalogo.mockResolvedValue(
      catalogo([
        {
          ...opcao('ro-bacon', 'Bacon', 'B-1', 1),
          imagem: 'https://fotos.exemplo/bacon.jpg',
          disponivel: false,
        },
        opcao('ro-ovo', 'Ovo', 'O-1', 2),
      ]),
    );

    await service.importar();

    const criadas = prisma.complementoOpcao.create.mock.calls.map(
      (c: any) => c[0].data,
    );
    expect(criadas[0]).toMatchObject({
      nome: 'Bacon',
      imagemUrl: 'https://fotos.exemplo/bacon.jpg',
      disponivel: false,
    });
    expect(criadas[1]).toMatchObject({
      nome: 'Ovo',
      imagemUrl: null,
      disponivel: true,
    });
  });

  it('opção que já existe: grava a foto e a venda do Regem', async () => {
    const { service, prisma, client } = makeService();
    client.fetchCatalogo.mockResolvedValue(
      catalogo([
        {
          ...opcao('ro-bacon', 'Bacon', 'B-1', 1),
          imagem: 'https://fotos.exemplo/bacon.jpg',
          disponivel: false,
        },
      ]),
    );
    comGrupoExistente(prisma, [
      {
        id: 'go-bacon',
        nome: 'Bacon',
        externalRefs: [{ sistema: 'regem', codigo_pdv: 'B-1' }],
      },
    ]);

    await service.importar();

    expect(prisma.complementoOpcao.update.mock.calls[0][0]).toMatchObject({
      where: { id: 'go-bacon' },
      data: { imagemUrl: 'https://fotos.exemplo/bacon.jpg', disponivel: false },
    });
  });

  it('Regem sem foto (ou com caminho relativo) e sem a venda: a foto e a venda do painel ficam', async () => {
    const { service, prisma, client } = makeService();
    client.fetchCatalogo.mockResolvedValue(
      catalogo([
        { ...opcao('ro-bacon', 'Bacon', 'B-1', 1), imagem: null },
        { ...opcao('ro-ovo', 'Ovo', 'O-1', 2), imagem: 'uploads/ovo.jpg' },
      ]),
    );
    comGrupoExistente(prisma, [
      {
        id: 'go-bacon',
        nome: 'Bacon',
        externalRefs: [{ sistema: 'regem', codigo_pdv: 'B-1' }],
      },
      {
        id: 'go-ovo',
        nome: 'Ovo',
        externalRefs: [{ sistema: 'regem', codigo_pdv: 'O-1' }],
      },
    ]);

    await service.importar();

    expect(prisma.complementoOpcao.update).toHaveBeenCalledTimes(2);
    for (const [arg] of prisma.complementoOpcao.update.mock.calls as any[]) {
      expect(arg.data).not.toHaveProperty('imagemUrl');
      expect(arg.data).not.toHaveProperty('disponivel');
    }
  });
});
