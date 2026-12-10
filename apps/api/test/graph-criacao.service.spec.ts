import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ErroMcp } from '../src/dms/integracao-dms';
import { ErroAoBaixar } from '../src/integracoes/graph/baixar-imagem';
import { GraphCriacaoService } from '../src/integracoes/graph/graph-criacao.service';
import type { GraphPortaService } from '../src/integracoes/graph/graph-porta.service';
import type { MidiaService } from '../src/midia/midia.service';
import type { PrismaService } from '../src/prisma/prisma.service';

/**
 * O "Criar com IA" do carrossel no serviço (G2): a imagem pelas três origens (catálogo, fotos
 * enviadas, sem foto), o GIF, a linha da tentativa pela chave (repetir não cobra de novo; outro
 * pedido com a mesma chave é recusado; a que caiu é retomada com a MESMA chave do Graph), as recusas
 * do Graph traduzidas, o descartar e a limpeza dos 7 dias. O banco é um dublê em memória; a porta, o
 * armazenamento e o download, dublês. Valores fictícios.
 */

const T = 't1';
const QUEM = { userId: 'u1', tenantId: T };
const P1 = '0f8fad5b-d9cb-469f-a165-70867728950e';
const P2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SEM_FOTO = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const JPG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(40, 1),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(40, 2),
]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40, 3)]);
const CARROSSEL = 'https://cdn.teste/t1/carrossel/1.jpg';
const DIA = 24 * 3_600_000;

type Linha = Record<string, any>;

/** Casa uma linha com o `where` do Prisma (só o que o serviço usa). */
function casa(l: Linha, where: Record<string, any> = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as any[]).some((w) => casa(l, w));
    const x = l[k];
    if (v instanceof Date)
      return x instanceof Date && x.getTime() === v.getTime();
    if (v && typeof v === 'object') {
      if ('not' in v)
        return v.not === null ? x !== null && x !== undefined : x !== v.not;
      if ('in' in v) return (v.in as unknown[]).includes(x);
      if ('lt' in v) return x < v.lt;
      if ('gte' in v) return x >= v.gte;
    }
    return (x ?? null) === v;
  });
}

function montar() {
  const criacoes: Linha[] = [];
  const produtos = [
    { id: P1, nome: 'X-Brasa', imagemUrl: 'https://fotos.teste/x-brasa.jpg' },
    { id: P2, nome: 'Fritas', imagemUrl: 'https://fotos.teste/fritas.png' },
    { id: SEM_FOTO, nome: 'Água', imagemUrl: null },
  ];
  const aparencia: { descansoMidias: unknown } = {
    descansoMidias: [
      { url: CARROSSEL, tipo: 'imagem' },
      { url: 'https://cdn.teste/v.mp4', tipo: 'video' },
    ],
  };
  const ordenar = (lista: Linha[], orderBy: any) => {
    const regras = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
    return [...lista].sort((a, b) => {
      for (const r of regras) {
        const [k, d] = Object.entries(r)[0] as [string, any];
        const desc = d === 'desc' || d?.sort === 'desc';
        const va = a[k] ?? null;
        const vb = b[k] ?? null;
        if (va === vb) continue;
        if (va === null) return d?.nulls === 'first' ? -1 : 1;
        if (vb === null) return d?.nulls === 'first' ? 1 : -1;
        return (va < vb ? -1 : 1) * (desc ? -1 : 1);
      }
      return 0;
    });
  };
  const prisma = {
    usuario: { findFirst: vi.fn(async () => ({ nome: 'Ana Gerente' })) },
    produto: {
      findMany: vi.fn(async ({ where }: any) =>
        produtos.filter((p) => (where.id.in as string[]).includes(p.id)),
      ),
    },
    aparencia: { findFirst: vi.fn(async () => ({ ...aparencia })) },
    graphLigacao: { updateMany: vi.fn(async () => ({ count: 1 })) },
    graphCriacao: {
      create: vi.fn(async ({ data }: any) => {
        if (
          criacoes.some(
            (c) => c.tenantId === data.tenantId && c.chave === data.chave,
          )
        )
          throw new Prisma.PrismaClientKnownRequestError('repetida', {
            code: 'P2002',
            clientVersion: 'teste',
          });
        const agora = new Date();
        const l = {
          id: randomUUID(),
          url: null,
          chaveArmazenamento: null,
          mimeType: null,
          bytes: null,
          erro: null,
          descartadaEm: null,
          conferidaEm: null,
          criadaEm: agora,
          atualizadaEm: agora,
          ...data,
        };
        criacoes.push(l);
        return { ...l };
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        const l = criacoes.find((c) => casa(c, where));
        return l ? { ...l } : null;
      }),
      findMany: vi.fn(async ({ where, orderBy, take }: any) =>
        ordenar(
          criacoes.filter((c) => casa(c, where)),
          orderBy,
        )
          .slice(0, take ?? Infinity)
          .map((c) => ({ ...c })),
      ),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const alvo = criacoes.filter((c) => casa(c, where));
        for (const c of alvo) Object.assign(c, data);
        return { count: alvo.length };
      }),
    },
  };

  const chamar = vi.fn();
  const porta = {
    config: vi.fn(() => ({
      ligado: true,
      endereco: 'https://graph.teste/mcp',
    })),
    ligacaoViva: vi.fn(async () => ({ id: 'l1', segredoCifrado: 'cifrado' })),
    abrirSegredo: vi.fn(() => 'segredo-da-ligacao'),
    cliente: vi.fn(() => ({ chamar })),
    marcarDesligadaPeloGraph: vi.fn(async () => undefined),
  };
  const guardados = new Map<string, Buffer>();
  const midia = {
    uploadBinario: vi.fn(async (key: string, buf: Buffer) => {
      guardados.set(key, buf);
      return `https://cdn.teste/${key}`;
    }),
    apagar: vi.fn(async (key: string) => {
      guardados.delete(key);
    }),
  };
  const servico = new GraphCriacaoService(
    prisma as unknown as PrismaService,
    porta as unknown as GraphPortaService,
    midia as unknown as MidiaService,
  );
  const baixar = vi.fn(async (url: string) => {
    if (url.endsWith('.png'))
      return { bytes: PNG, mimeType: 'image/png' as const };
    if (url.endsWith('.gif'))
      return { bytes: GIF, mimeType: 'image/gif' as const };
    return { bytes: JPG, mimeType: 'image/jpeg' as const };
  });
  servico.baixar = baixar;
  return {
    servico,
    prisma,
    porta,
    chamar,
    midia,
    guardados,
    criacoes,
    produtos,
    aparencia,
    baixar,
  };
}

const RESPOSTA_IMAGEM = {
  tipoArquivo: 'imagem',
  mimeType: 'image/jpeg',
  imagemBase64: JPG.toString('base64'),
  tamanho: '2K',
  proporcao: '9:16',
  franquia: { usados: 13, total: 100 },
};

const dados = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    origem: 'catalogo',
    produtoIds: [P1],
    pedido: 'Hambúrguer na tábua, luz quente',
    formato: '9:16',
    chave: 'tentativa-0001',
    ...o,
  });

const arq = (buffer: Buffer) => ({
  buffer,
  mimetype: 'image/jpeg',
  size: buffer.length,
});

async function erroDe(p: Promise<unknown>): Promise<HttpException> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(HttpException);
    return e as HttpException;
  }
  throw new Error('esperava erro');
}

const corpo = (e: HttpException) =>
  e.getResponse() as { message: string; motivo?: string };

const recusaDaFerramenta = (
  codigo: string,
  extra: Record<string, unknown> = {},
) =>
  new ErroMcp({
    tipo: 'ferramenta',
    ferramenta: 'editar_imagem',
    frase: '',
    dados: { codigo, ...extra },
  });

let m: ReturnType<typeof montar>;
beforeEach(() => {
  m = montar();
  m.chamar.mockResolvedValue(RESPOSTA_IMAGEM);
});

describe('criar a imagem', () => {
  it('pelo catálogo: baixa a foto do produto, chama editar_imagem com a chave da linha e guarda no armazenamento do GoGeM', async () => {
    const r = await m.servico.criarImagem(QUEM, dados(), []);

    expect(m.baixar).toHaveBeenCalledWith('https://fotos.teste/x-brasa.jpg', {
      maxBytes: 5 * 1024 * 1024,
      prazoMs: 15_000,
    });
    const [linha] = m.criacoes;
    expect(m.chamar).toHaveBeenCalledWith('editar_imagem', {
      fotos: [
        { mimeType: 'image/jpeg', arquivoBase64: JPG.toString('base64') },
      ],
      instrucao: 'Hambúrguer na tábua, luz quente',
      proporcao: '9:16',
      tamanho: '2K',
      formato: 'jpeg',
      chaveIdempotencia: `gogem-${linha.id}`,
    });
    const key = `${T}/carrossel-ia/${linha.id}.jpg`;
    expect(m.guardados.get(key)?.equals(JPG)).toBe(true);
    expect(linha).toMatchObject({
      situacao: 'feita',
      tipo: 'imagem',
      ferramenta: 'editar_imagem',
      url: `https://cdn.teste/${key}`,
      chaveArmazenamento: key,
      mimeType: 'image/jpeg',
      bytes: JPG.length,
      criadaPorId: 'u1',
      criadaPorNome: 'Ana Gerente',
    });
    expect(r).toEqual({
      criacao: {
        id: linha.id,
        tipo: 'imagem',
        situacao: 'feita',
        url: `https://cdn.teste/${key}`,
        formato: '9:16',
        pedido: 'Hambúrguer na tábua, luz quente',
        criadaEm: linha.criadaEm.toISOString(),
        criadaPor: 'Ana Gerente',
      },
      franquia: { usados: 13, total: 100 },
    });
    // a resposta nunca leva a chave do armazenamento
    expect(JSON.stringify(r)).not.toContain('chaveArmazenamento');
    expect(m.prisma.graphLigacao.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'l1', tenantId: T, revogadaEm: null },
      }),
    );
    expect(m.porta.cliente).toHaveBeenCalledWith(
      expect.anything(),
      'segredo-da-ligacao',
      90_000,
    );
  });

  it('sem foto: criar_imagem com a descrição, sem baixar nada', async () => {
    await m.servico.criarImagem(
      QUEM,
      dados({ origem: 'sem', produtoIds: [], formato: '1:1' }),
      [],
    );
    expect(m.baixar).not.toHaveBeenCalled();
    expect(m.chamar).toHaveBeenCalledWith('criar_imagem', {
      descricao: 'Hambúrguer na tábua, luz quente',
      proporcao: '1:1',
      tamanho: '2K',
      formato: 'jpeg',
      chaveIdempotencia: `gogem-${m.criacoes[0].id}`,
    });
  });

  it('fotos enviadas + a referência do carrossel: a referência vai por último', async () => {
    await m.servico.criarImagem(
      QUEM,
      dados({ origem: 'upload', produtoIds: [], referenciaUrl: CARROSSEL }),
      [arq(PNG)],
    );
    const args = m.chamar.mock.calls[0][1];
    expect(args.fotos).toEqual([
      { mimeType: 'image/png', arquivoBase64: PNG.toString('base64') },
      { mimeType: 'image/jpeg', arquivoBase64: JPG.toString('base64') },
    ]);
    expect(m.baixar).toHaveBeenCalledWith(CARROSSEL, expect.anything());
  });

  it('a referência que não é imagem do carrossel salvo: recusa antes de reservar e de chamar o Graph', async () => {
    for (const url of [
      'https://outro.teste/a.jpg',
      'https://cdn.teste/v.mp4',
    ]) {
      const e = await erroDe(
        m.servico.criarImagem(QUEM, dados({ referenciaUrl: url }), []),
      );
      expect(e.getStatus()).toBe(400);
    }
    expect(m.criacoes).toHaveLength(0);
    expect(m.chamar).not.toHaveBeenCalled();
  });

  it('a referência pode ser uma criação feita da empresa', async () => {
    await m.servico.criarImagem(QUEM, dados(), []);
    const criada = m.criacoes[0].url as string;
    await m.servico.criarImagem(
      QUEM,
      dados({ chave: 'tentativa-0002', referenciaUrl: criada }),
      [],
    );
    expect(m.chamar).toHaveBeenCalledTimes(2);
  });

  it('o produto sem foto ou que não existe: 400 antes de reservar', async () => {
    let e = await erroDe(
      m.servico.criarImagem(QUEM, dados({ produtoIds: [SEM_FOTO] }), []),
    );
    expect(corpo(e).message).toBe('Água não tem foto no catálogo.');
    e = await erroDe(
      m.servico.criarImagem(QUEM, dados({ produtoIds: [randomUUID()] }), []),
    );
    expect(e.getStatus()).toBe(400);
    expect(m.criacoes).toHaveLength(0);
  });

  it('o pedido torto é recusado antes de olhar a ligação', async () => {
    const e = await erroDe(
      m.servico.criarImagem(QUEM, dados({ formato: '4:3' }), []),
    );
    expect(e.getStatus()).toBe(400);
    expect(m.porta.ligacaoViva).not.toHaveBeenCalled();
  });

  it('sem o Graph neste servidor, sem ligação ou com o segredo que não abre', async () => {
    m.porta.config.mockReturnValueOnce({ ligado: false } as never);
    let e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(409);
    expect(corpo(e).message).toContain('ainda não está disponível');

    m.porta.ligacaoViva.mockResolvedValueOnce(null as never);
    e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(409);
    expect(corpo(e).message).toContain('O presidente liga');

    m.porta.abrirSegredo.mockReturnValueOnce(null as never);
    e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(503);
    expect(m.chamar).not.toHaveBeenCalled();
  });

  it('a foto que não baixa: 400 com o nome do produto e a linha fechada "falhou"', async () => {
    m.baixar.mockRejectedValueOnce(new ErroAoBaixar('interno', 'interno'));
    let e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(400);
    expect(corpo(e).message).toBe(
      'Não deu para baixar a foto de X-Brasa. Confira a foto e tente de novo.',
    );
    expect(m.criacoes[0]).toMatchObject({
      situacao: 'falhou',
      erro: 'http:400',
    });
    expect(m.chamar).not.toHaveBeenCalled();

    m.baixar.mockRejectedValueOnce(new ErroAoBaixar('grande', 'grande'));
    e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(corpo(e).message).toBe(
      'Não deu para usar a foto de X-Brasa: passa de 5 MB.',
    );

    // a foto do produto que é GIF: o Graph não aceita
    m.baixar.mockResolvedValueOnce({ bytes: GIF, mimeType: 'image/gif' });
    e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(corpo(e).message).toContain('aceita só JPG, PNG ou WEBP');
  });
});

describe('a mesma tentativa (a chave)', () => {
  it('repetir depois de pronta devolve a mesma, sem chamar o Graph de novo', async () => {
    const a = await m.servico.criarImagem(QUEM, dados(), []);
    const b = await m.servico.criarImagem(QUEM, dados(), []);
    expect(b.criacao).toEqual(a.criacao);
    expect(b.franquia).toBeNull();
    expect(m.chamar).toHaveBeenCalledTimes(1);
    expect(m.criacoes).toHaveLength(1);
  });

  it('a mesma chave com outro pedido é recusada', async () => {
    await m.servico.criarImagem(QUEM, dados(), []);
    const e = await erroDe(
      m.servico.criarImagem(QUEM, dados({ pedido: 'outro pedido' }), []),
    );
    expect(e.getStatus()).toBe(409);
    expect(corpo(e).message).toContain('outro pedido');
    // a foto enviada diferente também é outro pedido
    const up = dados({
      origem: 'upload',
      produtoIds: [],
      chave: 'tentativa-0003',
    });
    await m.servico.criarImagem(QUEM, up, [arq(JPG)]);
    const e2 = await erroDe(m.servico.criarImagem(QUEM, up, [arq(PNG)]));
    expect(e2.getStatus()).toBe(409);
  });

  it('enquanto está criando: 409; caída há mais de 3 minutos, retoma com a MESMA chave do Graph', async () => {
    let solta!: (v: unknown) => void;
    m.chamar.mockImplementationOnce(() => new Promise((r) => (solta = r)));
    const primeira = m.servico.criarImagem(QUEM, dados(), []);
    await vi.waitFor(() => expect(m.chamar).toHaveBeenCalledTimes(1));

    const e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(409);
    expect(corpo(e).message).toContain('ainda está sendo criada');

    // a primeira "caiu" (o processo parou): 3 minutos depois, a mesma chave retoma
    m.criacoes[0].atualizadaEm = new Date(Date.now() - 3 * 60_000 - 1);
    await m.servico.criarImagem(QUEM, dados(), []);
    expect(m.chamar).toHaveBeenCalledTimes(2);
    expect(m.chamar.mock.calls[1][1].chaveIdempotencia).toBe(
      m.chamar.mock.calls[0][1].chaveIdempotencia,
    );
    expect(m.criacoes).toHaveLength(1);
    solta(RESPOSTA_IMAGEM);
    await primeira;
  });

  it('a que falhou é tentada de novo com a mesma chave (o Graph devolve a guardada sem cobrar)', async () => {
    m.chamar.mockRejectedValueOnce(
      new ErroMcp({
        tipo: 'indisponivel',
        ferramenta: 'editar_imagem',
        status: 503,
      }),
    );
    const e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(503);
    expect(corpo(e).motivo).toBe('graph');
    expect(m.criacoes[0]).toMatchObject({
      situacao: 'falhou',
      erro: 'indisponivel:',
    });

    await m.servico.criarImagem(QUEM, dados(), []);
    expect(m.criacoes[0].situacao).toBe('feita');
    expect(m.chamar.mock.calls[1][1].chaveIdempotencia).toBe(
      `gogem-${m.criacoes[0].id}`,
    );
  });

  it('a descartada não volta pela mesma chave', async () => {
    const { criacao } = await m.servico.criarImagem(QUEM, dados(), []);
    await m.servico.descartar(QUEM, criacao.id);
    const e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(409);
    expect(corpo(e).message).toContain('descartada');
  });

  it('a chave é por empresa: outra empresa com a mesma chave cria a dela', async () => {
    await m.servico.criarImagem(QUEM, dados(), []);
    await m.servico.criarImagem({ userId: 'u9', tenantId: 't2' }, dados(), []);
    expect(m.criacoes.map((c) => c.tenantId)).toEqual([T, 't2']);
  });
});

describe('as recusas do Graph', () => {
  it('o criador recusou: 422 "recusa", nada descontado', async () => {
    m.chamar.mockRejectedValueOnce(recusaDaFerramenta('regra-invalida'));
    const e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(422);
    expect(corpo(e)).toEqual({
      message:
        'O criador recusou este pedido. Nada foi descontado da franquia. Mude o pedido e tente de novo.',
      motivo: 'recusa',
    });
    expect(m.criacoes[0]).toMatchObject({
      situacao: 'falhou',
      erro: 'ferramenta:regra-invalida',
    });
  });

  it('a franquia acabou × o Graph ocupado: 429 com o motivo de cada um', async () => {
    m.chamar.mockRejectedValueOnce(
      recusaDaFerramenta('limite-de-chamadas', { limite: 'franquia_imagem' }),
    );
    let e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(429);
    expect(corpo(e).motivo).toBe('franquia');

    m.chamar.mockRejectedValueOnce(
      recusaDaFerramenta('limite-de-chamadas', {
        limite: 'imagens_simultaneas',
      }),
    );
    e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(corpo(e).motivo).toBe('ocupado');

    m.chamar.mockRejectedValueOnce(
      new ErroMcp({ tipo: 'limite', ferramenta: 'editar_imagem', status: 429 }),
    );
    e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(429);
  });

  it('a ligação desfeita no Graph: sai aqui também e pede ao presidente', async () => {
    m.chamar.mockRejectedValueOnce(
      new ErroMcp({
        tipo: 'ligacao',
        ferramenta: 'editar_imagem',
        status: 401,
      }),
    );
    const e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(409);
    expect(corpo(e).motivo).toBe('ligacao');
    expect(m.porta.marcarDesligadaPeloGraph).toHaveBeenCalledWith(T, 'l1');
  });

  it('a permissão que falta: diz qual', async () => {
    m.chamar.mockRejectedValueOnce(
      new ErroMcp({
        tipo: 'permissao',
        ferramenta: 'criar_imagem',
        status: 403,
        faltando: ['imagens.criar'],
      }),
    );
    const e = await erroDe(
      m.servico.criarImagem(QUEM, dados({ origem: 'sem', produtoIds: [] }), []),
    );
    expect(e.getStatus()).toBe(409);
    expect(corpo(e)).toEqual({
      message:
        'Falta a permissão de criar imagens no DMS Graph. O presidente pede em Integrações › DMS Graph.',
      motivo: 'permissao',
    });
  });

  it('a resposta fora do formato (texto, GIF no lugar da imagem, sem arquivo): 503 e nada guardado', async () => {
    for (const resposta of [
      {
        ...RESPOSTA_IMAGEM,
        imagemBase64: Buffer.from('<html>').toString('base64'),
      },
      { ...RESPOSTA_IMAGEM, imagemBase64: GIF.toString('base64') },
      { tipoArquivo: 'imagem' },
      null,
    ]) {
      m.chamar.mockResolvedValueOnce(resposta);
      const e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
      expect(e.getStatus()).toBe(503);
    }
    expect(m.midia.uploadBinario).not.toHaveBeenCalled();
    expect(m.criacoes[0].situacao).toBe('falhou');
  });

  it('o armazenamento que falha depois do Graph: a linha fica "falhou" e a mesma chave tenta de novo', async () => {
    m.midia.uploadBinario.mockRejectedValueOnce(new Error('S3 fora'));
    const e = await erroDe(m.servico.criarImagem(QUEM, dados(), []));
    expect(e.getStatus()).toBe(503);
    expect(m.criacoes[0].situacao).toBe('falhou');
    await m.servico.criarImagem(QUEM, dados(), []);
    expect(m.criacoes[0].situacao).toBe('feita');
    expect(
      new Set(m.chamar.mock.calls.map((c) => c[1].chaveIdempotencia)).size,
    ).toBe(1);
  });
});

describe('o GIF', () => {
  const RESPOSTA_GIF = {
    tipoArquivo: 'gif',
    mimeType: 'image/gif',
    imagemBase64: GIF.toString('base64'),
    largura: 540,
    altura: 960,
    quadros: 30,
  };
  beforeEach(() => {
    m.chamar.mockReset();
    m.chamar.mockResolvedValue(RESPOSTA_GIF);
  });

  it('do produto: animar_imagem com a foto, guarda .gif, sem franquia', async () => {
    const r = await m.servico.criarGif(QUEM, {
      base: { tipo: 'produto', id: P2 },
      chave: 'gif-tentativa-1',
    });
    expect(m.chamar).toHaveBeenCalledWith('animar_imagem', {
      foto: { mimeType: 'image/png', arquivoBase64: PNG.toString('base64') },
    });
    expect(m.porta.cliente).toHaveBeenCalledWith(
      expect.anything(),
      'segredo-da-ligacao',
      30_000,
    );
    const [linha] = m.criacoes;
    expect(linha).toMatchObject({
      tipo: 'gif',
      ferramenta: 'animar_imagem',
      mimeType: 'image/gif',
    });
    expect(linha.chaveArmazenamento).toBe(`${T}/carrossel-ia/${linha.id}.gif`);
    expect(r.franquia).toBeNull();
    expect(r.criacao.tipo).toBe('gif');
  });

  it('de uma criação: só imagem feita e não descartada; o formato vem dela', async () => {
    m.chamar.mockResolvedValueOnce(RESPOSTA_IMAGEM);
    const { criacao } = await m.servico.criarImagem(
      QUEM,
      dados({ formato: '1:1' }),
      [],
    );
    await m.servico.criarGif(QUEM, {
      base: { tipo: 'criacao', id: criacao.id },
      chave: 'gif-tentativa-2',
    });
    expect(m.criacoes[1]).toMatchObject({ tipo: 'gif', formato: '1:1' });

    // um GIF não é base de outro GIF
    const e = await erroDe(
      m.servico.criarGif(QUEM, {
        base: { tipo: 'criacao', id: m.criacoes[1].id },
        chave: 'gif-tentativa-3',
      }),
    );
    expect(e.getStatus()).toBe(400);
  });

  it('do carrossel: só a imagem do carrossel salvo', async () => {
    await m.servico.criarGif(QUEM, {
      base: { tipo: 'carrossel', url: CARROSSEL },
      chave: 'gif-tentativa-4',
    });
    expect(m.baixar).toHaveBeenCalledWith(CARROSSEL, expect.anything());
    const e = await erroDe(
      m.servico.criarGif(QUEM, {
        base: { tipo: 'carrossel', url: 'https://outro.teste/a.jpg' },
        chave: 'gif-tentativa-5',
      }),
    );
    expect(e.getStatus()).toBe(400);
  });

  it('a resposta que não é GIF: 503 e nada guardado', async () => {
    m.chamar.mockResolvedValueOnce({
      ...RESPOSTA_GIF,
      imagemBase64: JPG.toString('base64'),
    });
    const e = await erroDe(
      m.servico.criarGif(QUEM, {
        base: { tipo: 'produto', id: P1 },
        chave: 'gif-tentativa-6',
      }),
    );
    expect(e.getStatus()).toBe(503);
    expect(m.midia.uploadBinario).not.toHaveBeenCalled();
  });
});

describe('a lista, o descartar e a limpeza', () => {
  async function feitas(n: number) {
    for (let i = 0; i < n; i++)
      await m.servico.criarImagem(
        QUEM,
        dados({ chave: `tentativa-l${i}00` }),
        [],
      );
  }

  it('a lista: só as feitas (e a criando recente) dos últimos 7 dias, não descartadas, a mais nova primeiro', async () => {
    await feitas(4);
    const [velha, descartada, falhou, nova] = m.criacoes;
    velha.criadaEm = new Date(Date.now() - 8 * DIA);
    descartada.descartadaEm = new Date();
    falhou.situacao = 'falhou';
    nova.criadaEm = new Date(Date.now() + 1000);
    m.criacoes.push({
      ...nova,
      id: randomUUID(),
      chave: 'criando-agora',
      situacao: 'criando',
      url: null,
      criadaEm: new Date(Date.now() + 2000),
      atualizadaEm: new Date(),
    });
    m.criacoes.push({
      ...nova,
      id: randomUUID(),
      chave: 'criando-caida',
      situacao: 'criando',
      url: null,
      atualizadaEm: new Date(Date.now() - 4 * 60_000),
    });
    const { criacoes } = await m.servico.listar(QUEM);
    expect(criacoes.map((c) => c.situacao)).toEqual(['criando', 'feita']);
    expect(criacoes[1].id).toBe(nova.id);
    // outra empresa não vê
    expect(
      (await m.servico.listar({ userId: 'u9', tenantId: 't2' })).criacoes,
    ).toEqual([]);
  });

  it('descartar: apaga o arquivo, some da lista; a do carrossel salvo não sai', async () => {
    await feitas(2);
    const [a, b] = m.criacoes;
    const keyA = a.chaveArmazenamento as string;
    expect(await m.servico.descartar(QUEM, a.id)).toEqual({ descartada: true });
    expect(m.midia.apagar).toHaveBeenCalledWith(keyA);
    expect(m.guardados.has(keyA)).toBe(false);
    expect(a).toMatchObject({ url: null, chaveArmazenamento: null });
    expect(a.descartadaEm).toBeInstanceOf(Date);
    expect((await m.servico.listar(QUEM)).criacoes.map((c) => c.id)).toEqual([
      b.id,
    ]);
    // de novo: não existe mais
    expect((await erroDe(m.servico.descartar(QUEM, a.id))).getStatus()).toBe(
      404,
    );
    // de outra empresa: não existe
    expect(
      (
        await erroDe(
          m.servico.descartar({ userId: 'u9', tenantId: 't2' }, b.id),
        )
      ).getStatus(),
    ).toBe(404);

    m.aparencia.descansoMidias = [{ url: b.url, tipo: 'imagem' }];
    const e = await erroDe(m.servico.descartar(QUEM, b.id));
    expect(e.getStatus()).toBe(409);
    expect(m.guardados.has(b.chaveArmazenamento)).toBe(true);
  });

  it('a limpeza: a vencida fora do carrossel perde o arquivo; a vencida no carrossel fica e vai para o fim da fila', async () => {
    await feitas(2);
    const [noCarrossel, solta] = m.criacoes;
    for (const c of m.criacoes) c.criadaEm = new Date(Date.now() - 8 * DIA);
    m.aparencia.descansoMidias = [{ url: noCarrossel.url }];
    await m.servico.limpar(T);
    expect(solta.chaveArmazenamento).toBeNull();
    expect(m.guardados.size).toBe(1);
    expect(noCarrossel.chaveArmazenamento).not.toBeNull();
    expect(noCarrossel.conferidaEm).toBeInstanceOf(Date);
  });

  it('a limpeza: poucas por vez, a nunca conferida primeiro, e o arquivo que não apaga fica para a próxima', async () => {
    await feitas(22);
    for (const c of m.criacoes) c.descartadaEm = new Date();
    m.midia.apagar.mockRejectedValueOnce(new Error('S3 fora'));
    await m.servico.limpar(T);
    const comArquivo = m.criacoes.filter((c) => c.chaveArmazenamento);
    // 20 por vez: 19 apagadas, a que falhou e as 2 de fora da vez continuam
    expect(comArquivo).toHaveLength(3);
    const falhou = comArquivo.find((c) => c.conferidaEm);
    expect(falhou).toBeDefined();
    await m.servico.limpar(T);
    // a próxima pega primeiro as nunca conferidas, depois a que falhou
    expect(m.criacoes.filter((c) => c.chaveArmazenamento)).toHaveLength(0);
  });

  it('a lista não quebra se a limpeza falhar', async () => {
    await feitas(1);
    m.prisma.graphCriacao.findMany.mockRejectedValueOnce(
      new Error('banco ocupado'),
    );
    expect((await m.servico.listar(QUEM)).criacoes).toHaveLength(1);
  });
});
