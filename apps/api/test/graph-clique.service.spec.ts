import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { gerarChave } from '../src/dms/integracao-dms';
import { ENV_CHAVE_DOS_SEGREDOS } from '../src/integracao/segredos';
import { GraphCliqueService } from '../src/integracoes/graph/graph-clique.service';
import { GraphPortaService } from '../src/integracoes/graph/graph-porta.service';
import type { AuditoriaService } from '../src/auditoria/auditoria.service';
import type { PrismaService } from '../src/prisma/prisma.service';

/**
 * O CLIQUE GOGEM → DMS GRAPH no serviço (G1): o pedido empurrado com o CNPJ e o id da empresa, a
 * volta conferida (iss e state, uma vez só, de quem começou), a ligação guardada CIFRADA, a troca
 * que derruba a anterior, as franquias pelo `capacidades`, o Graph que desfez a ligação e o
 * desligar. O banco é um dublê em memória; o DMS ID e o Graph, dublês do `fetch`. Valores fictícios.
 */

const CHAVE = Buffer.alloc(32, 9);
const ENV = {
  GOGEM_GRAPH_LIGADO: 'true',
  GOGEM_GRAPH_MCP_URL: 'https://graph.teste/mcp',
  GOGEM_PAINEL_URL: 'https://painel.teste',
  DMS_ID_EMISSOR: 'https://id.teste/oidc',
  DMS_ID_APLICATIVO: 'app-gogem-de-teste',
  DMS_ID_SEGREDO: 'segredo-de-teste-123456',
  [ENV_CHAVE_DOS_SEGREDOS]: CHAVE.toString('base64'),
};
const ISS = 'https://graph.teste';
const PRESIDENTE = {
  userId: 'u1',
  tenantId: 't1',
  email: 'Dono@Brasa.exemplo',
  papel: 'presidente',
};
const GERENTE = { ...PRESIDENTE, userId: 'u2', papel: 'gerente' };

/** Um CNPJ com os dígitos certos, montado aqui (nunca um de verdade escrito no teste). */
function umCnpj(): string {
  const base = '123456780001';
  const conta = (s: string, pesos: number[]) => {
    const r = [...s].reduce((t, c, i) => t + Number(c) * pesos[i], 0) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = conta(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return `${base}${d1}${conta(base + d1, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])}`;
}

function bancoEmMemoria(cnpj: string | null = umCnpj()) {
  const tenant = { id: 't1', nome: 'Brasa Burger', cnpj };
  const pedidos: Record<string, any>[] = [];
  const ligacoes: Record<string, any>[] = [];
  const casa = (l: Record<string, any>, where: Record<string, any>) =>
    Object.entries(where).every(([k, v]) => {
      if (v && typeof v === 'object' && 'not' in v) return l[k] !== v.not;
      if (v && typeof v === 'object' && 'lt' in v) return l[k] < v.lt;
      return l[k] === v;
    });
  const prisma = {
    tenant: {
      findUnique: vi.fn(async () => ({ ...tenant })),
      update: vi.fn(async ({ data }: any) => Object.assign(tenant, data)),
    },
    usuario: { findFirst: vi.fn(async () => ({ nome: 'Ana Presidente' })) },
    graphCliquePedido: {
      create: vi.fn(async ({ data }: any) => {
        pedidos.push({
          id: `p${pedidos.length + 1}`,
          usadoEm: null,
          resultado: null,
          ...data,
        });
        return pedidos.at(-1);
      }),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const alvo = pedidos.filter((p) => casa(p, where));
        for (const p of alvo) Object.assign(p, data);
        return { count: alvo.length };
      }),
      findUnique: vi.fn(
        async ({ where }: any) =>
          pedidos.find((p) => p.estadoHash === where.estadoHash) ?? null,
      ),
      update: vi.fn(async ({ where, data }: any) =>
        Object.assign(
          pedidos.find((p) => p.id === where.id)!,
          data,
        ),
      ),
    },
    graphLigacao: {
      findFirst: vi.fn(async ({ where, orderBy }: any) => {
        const achadas = ligacoes.filter((l) => casa(l, where));
        if (orderBy?.revogadaEm === 'desc') {
          achadas.sort((a, b) => b.revogadaEm - a.revogadaEm);
        }
        return achadas[0] ?? null;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const alvo = ligacoes.filter((l) => casa(l, where));
        for (const l of alvo) Object.assign(l, data);
        return { count: alvo.length };
      }),
      create: vi.fn(async ({ data }: any) => {
        ligacoes.push({
          id: `l${ligacoes.length + 1}`,
          criadaEm: new Date(),
          revogadaEm: null,
          revogadaOrigem: null,
          ultimoUsoEm: null,
          ...data,
        });
        return ligacoes.at(-1);
      }),
    },
    $transaction: vi.fn(async (lista: Promise<unknown>[]) =>
      Promise.all(lista),
    ),
  };
  return { prisma, pedidos, ligacoes, tenant };
}

type Chamada = { url: string; metodo: string; corpo: any; headers: Headers };

/** A rede: o DMS ID dá um token; o Graph responde pelo que o teste mandar. */
function rede(
  graph: {
    pedido?: () => Response;
    token?: (corpo: any) => Response;
    mcp?: (corpo: any) => Response;
    desligar?: () => Response;
  } = {},
) {
  const chamadas: Chamada[] = [];
  const segredo = gerarChave('lg', 'graph').chave;
  let tokens = 0;
  const buscar = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const texto = typeof init?.body === 'string' ? init.body : '';
      const corpo = texto.startsWith('{') ? JSON.parse(texto) : texto;
      chamadas.push({
        url: u,
        metodo: init?.method ?? 'GET',
        corpo,
        headers: new Headers(init?.headers),
      });
      if (u === 'https://id.teste/oidc/token') {
        tokens += 1;
        return new Response(
          JSON.stringify({ access_token: `token-${tokens}`, expires_in: 3600 }),
          { status: 200 },
        );
      }
      if (u === `${ISS}/v1/dms-id/autorizacao/pedido`) {
        return (
          graph.pedido?.() ??
          new Response(
            JSON.stringify({
              request_uri: `urn:ietf:params:oauth:request_uri:gph_${'n'.repeat(43)}`,
              expires_in: 600,
              authorization_endpoint: `${ISS}/autorizar`,
            }),
            { status: 201 },
          )
        );
      }
      if (u === `${ISS}/v1/dms-id/autorizacao/token`) {
        return (
          graph.token?.(corpo) ??
          new Response(
            JSON.stringify({
              ligacao: segredo,
              prefixo: segredo.slice(0, 18),
              conta_id: 'conta-1',
              conta_nome: 'Brasa Burger',
              permissoes: ['imagens.editar', 'videos.criar'],
              segredo_em: new Date().toISOString(),
            }),
            { status: 200 },
          )
        );
      }
      if (u === `${ISS}/mcp`) {
        return (
          graph.mcp?.(corpo) ??
          new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: corpo.id,
              result: {
                content: [{ type: 'text', text: '{}' }],
                structuredContent: {
                  permissoes: [
                    { id: 'imagens.editar', concedida: true, disponivel: true },
                    { id: 'videos.criar', concedida: true, disponivel: true },
                  ],
                  franquias: {
                    imagem: { usados: 12, total: 60, unidade: 'imagens' },
                    video_ia: { usados: 18, total: 120, unidade: 'segundos' },
                  },
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        );
      }
      if (u === `${ISS}/v1/dms-id/ligacao`) {
        return graph.desligar?.() ?? new Response(null, { status: 204 });
      }
      throw new Error(`rede: endereço inesperado ${u}`);
    },
  );
  return { buscar, chamadas, segredo };
}

function montar(
  o: { cnpj?: string | null; graph?: Parameters<typeof rede>[0] } = {},
) {
  const banco = bancoEmMemoria(o.cnpj === undefined ? umCnpj() : o.cnpj);
  const net = rede(o.graph);
  const auditoria = { registrar: vi.fn(async () => undefined) };
  const porta = new GraphPortaService(banco.prisma as unknown as PrismaService);
  porta.buscar = net.buscar as unknown as typeof fetch;
  const service = new GraphCliqueService(
    banco.prisma as unknown as PrismaService,
    porta,
    auditoria as unknown as AuditoriaService,
  );
  return { ...banco, ...net, porta, service, auditoria };
}

/** Liga do começo ao fim e devolve o `state` usado. */
async function ligar(m: ReturnType<typeof montar>, pedir?: string[]) {
  await m.service.iniciar(PRESIDENTE, pedir);
  const pedido = m.chamadas
    .filter((c) => c.url.endsWith('/autorizacao/pedido'))
    .at(-1)!;
  const state = pedido.corpo.state as string;
  const volta = await m.service.concluir(PRESIDENTE, {
    code: `gph_ac_${'c'.repeat(43)}`,
    state,
    iss: ISS,
  });
  return { state, volta, pedido };
}

beforeEach(() => {
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('situação', () => {
  it('desligado na distribuição: o cartão não aparece e nada vai à rede', async () => {
    vi.stubEnv('GOGEM_GRAPH_LIGADO', '');
    const m = montar();
    const s = await m.service.situacao(PRESIDENTE);
    expect(s).toMatchObject({
      disponivel: false,
      ligacao: null,
      capacidades: null,
    });
    expect(m.buscar).not.toHaveBeenCalled();
  });

  it('sem ligação: disponível, sem CNPJ e só o presidente pode ligar', async () => {
    const m = montar({ cnpj: null });
    expect(await m.service.situacao(PRESIDENTE)).toMatchObject({
      disponivel: true,
      podeLigar: true,
      empresaTemCnpj: false,
      ligacao: null,
      desligadaPeloGraphEm: null,
    });
    expect((await m.service.situacao(GERENTE)).podeLigar).toBe(false);
  });
});

describe('o CNPJ da empresa', () => {
  it('o presidente informa uma vez; outro depois é 409, o mesmo não muda nada', async () => {
    const m = montar({ cnpj: null });
    await expect(
      m.service.informarCnpj(GERENTE, umCnpj()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      m.service.informarCnpj(PRESIDENTE, '12.345.678/0001-00'),
    ).rejects.toBeInstanceOf(BadRequestException);
    const pontuado = umCnpj().replace(
      /^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,
      '$1.$2.$3/$4-$5',
    );
    expect(await m.service.informarCnpj(PRESIDENTE, pontuado)).toEqual({
      empresaTemCnpj: true,
    });
    expect(m.tenant.cnpj).toBe(umCnpj());
    expect(m.auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({ acao: 'empresa.cnpj.informar' }),
    );
    expect(await m.service.informarCnpj(PRESIDENTE, umCnpj())).toEqual({
      empresaTemCnpj: true,
    });
    const outro = '987654320002';
    const conta = (s: string, p: number[]) => {
      const r = [...s].reduce((t, c, i) => t + Number(c) * p[i], 0) % 11;
      return r < 2 ? 0 : 11 - r;
    };
    const d1 = conta(outro, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    const outroCnpj = `${outro}${d1}${conta(outro + d1, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])}`;
    await expect(
      m.service.informarCnpj(PRESIDENTE, outroCnpj),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('ligar', () => {
  it('só o presidente, e só com o CNPJ da empresa', async () => {
    const sem = montar({ cnpj: null });
    await expect(
      sem.service.iniciar(GERENTE, undefined),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      sem.service.iniciar(PRESIDENTE, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(sem.buscar).not.toHaveBeenCalled();
    expect(sem.pedidos).toHaveLength(0);
  });

  it('empurra o pedido com o token do DMS ID, o CNPJ e o id da empresa, e guarda o verificador cifrado', async () => {
    const m = montar();
    const { url } = await m.service.iniciar(PRESIDENTE, undefined);
    const pedido = m.chamadas.find((c) =>
      c.url.endsWith('/autorizacao/pedido'),
    )!;
    expect(pedido.headers.get('authorization')).toBe('Bearer token-1');
    expect(pedido.corpo).toMatchObject({
      response_type: 'code',
      client_id: 'app-gogem-de-teste',
      redirect_uri: 'https://painel.teste/integracoes/graph/volta',
      scope: 'imagens.editar imagens.criar videos.criar videos.ajustar',
      code_challenge_method: 'S256',
      conta_nome: 'Brasa Burger',
      conta_cnpj: umCnpj(),
      conta_email: 'dono@brasa.exemplo',
      conta_empresa_id: 't1',
    });
    // o token do DMS ID pediu o Graph como destino, com as permissões do GoGeM
    const token = m.chamadas.find((c) => c.url.endsWith('/oidc/token'))!;
    const pedidoDoToken = new URLSearchParams(token.corpo);
    expect(pedidoDoToken.get('resource')).toBe('https://graph.teste/mcp');
    expect(pedidoDoToken.get('scope')).toBe(
      'imagens.editar imagens.criar videos.criar videos.ajustar',
    );

    const u = new URL(url);
    expect(u.origin + u.pathname).toBe(`${ISS}/autorizar`);
    expect(u.searchParams.get('client_id')).toBe('app-gogem-de-teste');
    expect(m.pedidos).toHaveLength(1);
    expect(m.pedidos[0].estadoHash).toBe(
      createHash('sha256').update(pedido.corpo.state).digest('hex'),
    );
    expect(m.pedidos[0].verificadorCifrado).toMatch(/^v1\./);
    expect(m.pedidos[0].permissoes).toEqual([
      'imagens.editar',
      'imagens.criar',
      'videos.criar',
      'videos.ajustar',
    ]);
  });

  it('o Graph pausou as ligações: a frase diz, e nada fica gravado', async () => {
    const m = montar({
      graph: {
        pedido: () =>
          new Response(
            JSON.stringify({
              type: 'https://dev.dmstecnologias.com/erros/integracao-parada',
            }),
            { status: 503 },
          ),
      },
    });
    const erro = await m.service.iniciar(PRESIDENTE, undefined).catch((e) => e);
    expect(erro).toBeInstanceOf(ServiceUnavailableException);
    expect(erro.message).toContain('pausou novas ligações');
    expect(m.pedidos).toHaveLength(0);
  });

  it('o token velho recusado (401) pede outro uma vez', async () => {
    let vez = 0;
    const m = montar({
      graph: {
        pedido: () =>
          vez++ === 0
            ? new Response('{}', { status: 401 })
            : new Response(
                JSON.stringify({
                  request_uri: `urn:ietf:params:oauth:request_uri:gph_${'m'.repeat(43)}`,
                }),
                { status: 201 },
              ),
      },
    });
    await m.service.iniciar(PRESIDENTE, undefined);
    const pedidos = m.chamadas.filter((c) =>
      c.url.endsWith('/autorizacao/pedido'),
    );
    expect(pedidos.map((c) => c.headers.get('authorization'))).toEqual([
      'Bearer token-1',
      'Bearer token-2',
    ]);
  });
});

describe('a volta', () => {
  it('troca o código pela ligação, com o verificador do PKCE, e guarda o segredo cifrado', async () => {
    const m = montar();
    const { volta, pedido } = await ligar(m);
    expect(volta).toEqual({
      ligada: true,
      contaNome: 'Brasa Burger',
      permissoes: ['imagens.editar', 'videos.criar'],
    });
    const troca = m.chamadas.find((c) => c.url.endsWith('/autorizacao/token'))!;
    expect(troca.corpo).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'app-gogem-de-teste',
      redirect_uri: 'https://painel.teste/integracoes/graph/volta',
    });
    expect(
      createHash('sha256')
        .update(troca.corpo.code_verifier)
        .digest('base64url'),
    ).toBe(pedido.corpo.code_challenge);
    expect(m.ligacoes).toHaveLength(1);
    const l = m.ligacoes[0];
    expect(l.segredoCifrado).not.toContain(m.segredo);
    expect(l.segredoCifrado).toMatch(/^v1\./);
    expect(m.porta.abrirSegredo('t1', l.segredoCifrado)).toBe(m.segredo);
    expect(m.porta.abrirSegredo('outra', l.segredoCifrado)).toBeNull();
    expect(l).toMatchObject({
      criadaPorId: 'u1',
      criadaPorNome: 'Ana Presidente',
      revogadaEm: null,
    });
    expect(m.pedidos[0].resultado).toBe('ligada');
    expect(m.auditoria.registrar).toHaveBeenCalledWith(
      expect.objectContaining({ acao: 'integracao.graph.ligar' }),
    );
  });

  it('a mesma volta não vale duas vezes, nem a de outra pessoa', async () => {
    const m = montar();
    await m.service.iniciar(PRESIDENTE, undefined);
    const state = m.chamadas.find((c) => c.url.endsWith('/autorizacao/pedido'))!
      .corpo.state;
    const outro = await m.service.concluir(
      { ...PRESIDENTE, userId: 'u9' },
      {
        code: `gph_ac_${'c'.repeat(43)}`,
        state,
        iss: ISS,
      },
    );
    expect(outro).toMatchObject({ ligada: false, continuaLigada: false });
    expect(m.pedidos[0].usadoEm).toBeNull();
    const q = { code: `gph_ac_${'c'.repeat(43)}`, state, iss: ISS };
    expect((await m.service.concluir(PRESIDENTE, q)).ligada).toBe(true);
    const repetida = await m.service.concluir(PRESIDENTE, q);
    expect(repetida).toMatchObject({ ligada: false, continuaLigada: true });
    expect(m.ligacoes).toHaveLength(1);
  });

  it('o iss que não é o do Graph não liga (e gasta o pedido)', async () => {
    const m = montar();
    await m.service.iniciar(PRESIDENTE, undefined);
    const state = m.chamadas.find((c) => c.url.endsWith('/autorizacao/pedido'))!
      .corpo.state;
    const r = await m.service.concluir(PRESIDENTE, {
      code: `gph_ac_${'c'.repeat(43)}`,
      state,
      iss: 'https://outro.teste',
    });
    expect(r).toMatchObject({ ligada: false });
    expect(r.ligada ? '' : r.mensagem).toContain('não veio do DMS Graph');
    expect(m.pedidos[0]).toMatchObject({ resultado: 'erro' });
    expect(m.pedidos[0].usadoEm).not.toBeNull();
    expect(m.chamadas.some((c) => c.url.endsWith('/autorizacao/token'))).toBe(
      false,
    );
  });

  it('o presidente não autorizou: nada muda (e a frase sabe se a empresa continua ligada)', async () => {
    const m = montar();
    await m.service.iniciar(PRESIDENTE, undefined);
    const state = m.chamadas.find((c) => c.url.endsWith('/autorizacao/pedido'))!
      .corpo.state;
    const r = await m.service.concluir(PRESIDENTE, {
      state,
      error: 'access_denied',
      iss: ISS,
    });
    expect(r).toMatchObject({ ligada: false, continuaLigada: false });
    expect(r.ligada ? '' : r.mensagem).toContain('Você não autorizou');
    expect(m.pedidos[0].resultado).toBe('recusado');

    await ligar(m);
    await m.service.iniciar(PRESIDENTE, ['imagens.criar']);
    const outro = m.chamadas
      .filter((c) => c.url.endsWith('/autorizacao/pedido'))
      .at(-1)!.corpo.state;
    const mais = await m.service.concluir(PRESIDENTE, {
      state: outro,
      error: 'access_denied',
      iss: ISS,
    });
    expect(mais).toMatchObject({ ligada: false, continuaLigada: true });
    expect(mais.ligada ? '' : mais.mensagem).toContain(
      'continua com o que já estava liberado',
    );
  });

  it('o pedido vencido não liga', async () => {
    const m = montar();
    await m.service.iniciar(PRESIDENTE, undefined);
    m.pedidos[0].venceEm = new Date(Date.now() - 1000);
    const state = m.chamadas.find((c) => c.url.endsWith('/autorizacao/pedido'))!
      .corpo.state;
    const r = await m.service.concluir(PRESIDENTE, {
      code: `gph_ac_${'c'.repeat(43)}`,
      state,
      iss: ISS,
    });
    expect(r.ligada ? '' : r.mensagem).toContain('venceu');
    expect(m.ligacoes).toHaveLength(0);
  });

  it('a troca que devolve um segredo que não é do Graph não guarda nada', async () => {
    const m = montar({
      graph: {
        token: () =>
          new Response(
            JSON.stringify({
              ligacao: gerarChave('lg', 'regem').chave,
              permissoes: [],
            }),
            {
              status: 200,
            },
          ),
      },
    });
    const { volta } = await ligar(m);
    expect(volta.ligada).toBe(false);
    expect(m.ligacoes).toHaveLength(0);
    expect(m.pedidos[0].resultado).toBe('erro');
  });

  it('ligar de novo derruba a anterior (o Graph girou o segredo): uma viva só', async () => {
    const m = montar();
    await ligar(m);
    await ligar(m, ['imagens.criar']);
    expect(m.ligacoes).toHaveLength(2);
    expect(m.ligacoes[0]).toMatchObject({
      revogadaOrigem: 'troca',
      revogadaPorId: 'u1',
    });
    expect(m.ligacoes[0].revogadaEm).toBeInstanceOf(Date);
    expect(m.ligacoes.filter((l) => l.revogadaEm === null)).toHaveLength(1);
    const pedidoMais = m.chamadas
      .filter((c) => c.url.endsWith('/autorizacao/pedido'))
      .at(-1)!;
    expect(pedidoMais.corpo.scope).toBe(
      'imagens.editar imagens.criar videos.criar',
    );
  });
});

describe('ligada', () => {
  it('a situação lê as franquias pelo capacidades, com o token e a ligação', async () => {
    const m = montar();
    await ligar(m);
    const s = await m.service.situacao(GERENTE);
    expect(s.ligacao).toMatchObject({
      contaNome: 'Brasa Burger',
      por: 'Ana Presidente',
      permissoes: ['imagens.editar', 'videos.criar'],
    });
    expect(s.capacidades).toMatchObject({
      lida: true,
      franquias: {
        imagem: { usados: 12, total: 60 },
        video: { usados: 18, total: 120 },
      },
    });
    const mcp = m.chamadas.find((c) => c.url === `${ISS}/mcp`)!;
    expect(mcp.headers.get('dms-ligacao')).toBe(m.segredo);
    expect(mcp.headers.get('authorization')).toMatch(/^Bearer token-/);
    expect(mcp.corpo.params.name).toBe('capacidades');
    expect(JSON.stringify(s)).not.toContain(m.segredo);
  });

  it('o Graph desfez a ligação: sai aqui também e o cartão diz quando', async () => {
    const m = montar({
      graph: {
        mcp: () =>
          new Response(
            JSON.stringify({
              type: 'https://dev.dmstecnologias.com/erros/ligacao-invalida',
              status: 401,
            }),
            {
              status: 401,
              headers: { 'content-type': 'application/problem+json' },
            },
          ),
      },
    });
    await ligar(m);
    const s = await m.service.situacao(PRESIDENTE);
    expect(s.ligacao).toBeNull();
    expect(s.desligadaPeloGraphEm).not.toBeNull();
    expect(m.ligacoes[0]).toMatchObject({ revogadaOrigem: 'graph' });
    const depois = await m.service.situacao(PRESIDENTE);
    expect(depois.desligadaPeloGraphEm).toBe(
      m.ligacoes[0].revogadaEm.toISOString(),
    );
  });

  it('o Graph fora do ar: a ligação continua e o cartão diz que as franquias não vieram', async () => {
    const m = montar({
      graph: { mcp: () => new Response('', { status: 503 }) },
    });
    await ligar(m);
    const s = await m.service.situacao(PRESIDENTE);
    expect(s.ligacao).not.toBeNull();
    expect(s.capacidades).toMatchObject({ lida: false });
    expect(m.ligacoes[0].revogadaEm).toBeNull();
  });
});

describe('desligar', () => {
  it('desliga aqui na hora e avisa o Graph com a ligação; repetir não dá erro', async () => {
    const m = montar();
    await ligar(m);
    await expect(m.service.desligar(GERENTE)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(await m.service.desligar(PRESIDENTE)).toEqual({ desligada: true });
    expect(m.ligacoes[0]).toMatchObject({
      revogadaOrigem: 'presidente',
      revogadaPorId: 'u1',
    });
    const aviso = m.chamadas.find((c) => c.url === `${ISS}/v1/dms-id/ligacao`)!;
    expect(aviso.metodo).toBe('DELETE');
    expect(aviso.headers.get('dms-ligacao')).toBe(m.segredo);
    expect(await m.service.desligar(PRESIDENTE)).toEqual({ desligada: false });
  });

  it('o Graph não responde ao desligar: aqui já está desligada', async () => {
    const m = montar({
      graph: { desligar: () => new Response('', { status: 500 }) },
    });
    await ligar(m);
    expect(await m.service.desligar(PRESIDENTE)).toEqual({ desligada: true });
    expect(m.ligacoes[0].revogadaEm).not.toBeNull();
  });
});
