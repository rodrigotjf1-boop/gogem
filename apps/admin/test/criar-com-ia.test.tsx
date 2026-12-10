import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import App from '@/App';
import { server } from '@/test/msw/server';
import { api } from '@/lib/api';
import { clearToken, setToken } from '@/lib/auth-token';
import { queryClient } from '@/lib/query';
import { montarPedido, situacaoDaGaveta } from '@/lib/criar-com-ia';
import type { SituacaoDoGraph } from '@/lib/graph';

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';

const SALVA = 'https://cdn.exemplo.com/t1/carrossel/fundo.jpg';

const APARENCIA = {
  id: 'ap-1',
  tenantId: 't1',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
  corPrimaria: '#FFC24B',
  corDestaque: '#3ECF8E',
  corFundo: '#0F1713',
  corPainel: '#16211B',
  raio: 16,
  nomeLoja: 'LOJA TESTE',
  logoUrl: null,
  fonteDisplay: 'Tektur',
  temaPreset: 'brasa',
  descansoTipo: 'carrossel',
  descansoIntervaloSeg: 6,
  descansoMidias: [{ url: SALVA, tipo: 'imagem', titulo: 'Fundo' }],
  chamada: 'TOQUE PARA PEDIR',
  precoIsca: null,
  estiloCard: 'cheia',
  animacoes: 'cheio',
};

const PRODUTOS = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    nome: 'Lanche da casa',
    descricao: 'Pão, carne e queijo',
    precoCentavos: 3290,
    disponivel: true,
    imagemUrl: 'https://cdn.exemplo.com/t1/produtos/lanche.jpg',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    nome: 'Suco do dia',
    descricao: null,
    precoCentavos: 990,
    disponivel: true,
    imagemUrl: null,
  },
];

const PERMISSOES = ['imagens.editar', 'imagens.criar'];

function situacao(
  o: {
    ligado?: boolean;
    permissoes?: string[];
    franquia?: { usados: number; total: number } | null;
    podeLigar?: boolean;
  } = {},
): SituacaoDoGraph {
  const ligado = o.ligado ?? true;
  return {
    disponivel: true,
    podeLigar: o.podeLigar ?? false,
    empresaTemCnpj: true,
    recursos: [],
    ligacao: ligado
      ? {
          contaNome: 'Empresa de teste',
          desde: '2026-12-10T17:05:00.000Z',
          por: 'Dono',
          permissoes: o.permissoes ?? PERMISSOES,
          ultimoUso: null,
        }
      : null,
    desligadaPeloGraphEm: null,
    capacidades: ligado
      ? {
          lida: true,
          permissoes: [],
          franquias: {
            imagem:
              o.franquia === undefined ? { usados: 3, total: 50 } : o.franquia,
            video: null,
          },
        }
      : null,
  };
}

function criacao(o: Record<string, unknown> = {}) {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tipo: 'imagem',
    situacao: 'feita',
    url: 'https://cdn.exemplo.com/t1/carrossel-ia/33333333.jpg',
    formato: '9:16',
    pedido: 'Foto vertical em tela cheia.',
    criadaEm: '2026-12-10T18:00:00.000Z',
    criadaPor: 'u1',
    ...o,
  };
}

function montar(o: {
  papel?: 'gerente' | 'presidente';
  graph?: SituacaoDoGraph;
  criacoes?: unknown[];
} = {}) {
  setToken('tok');
  server.use(
    http.get(`${API}/auth/me`, () =>
      HttpResponse.json({
        id: 'u1',
        tenantId: 't1',
        unidadeId: null,
        email: 'c@l',
        nome: 'C',
        papel: o.papel ?? 'gerente',
      }),
    ),
    http.get(`${API}/aparencia`, () => HttpResponse.json(APARENCIA)),
    http.get(`${API}/integracoes/graph`, () =>
      HttpResponse.json(o.graph ?? situacao()),
    ),
    http.get(`${API}/produtos`, () => HttpResponse.json(PRODUTOS)),
    http.get(`${API}/graph/criacoes`, () =>
      HttpResponse.json({ criacoes: o.criacoes ?? [] }),
    ),
  );
  window.history.pushState({}, '', '/configuracoes');
  render(<App />);
}

async function abrirGaveta() {
  fireEvent.click(await screen.findByRole('button', { name: /Criar com IA/ }));
  return screen.findByRole('dialog', { name: 'Criar com IA' });
}

interface PedidoEnviado {
  dados: Record<string, unknown>;
  fotos: File[];
}

/**
 * O formulário de imagem conferido na SAÍDA do cliente da API (ERR-056): o XHR do jsdom não leva o
 * `FormData` ao msw de forma confiável — com arquivo a chamada fica parada, e no Node 24 do CI nem o
 * campo de texto chega como multipart. `responder` faz o papel do servidor; status ≥ 400 vira o erro
 * do axios (com `response`, como a tela lê).
 */
function espiarImagem(
  responder: (p: PedidoEnviado) => { status?: number; data: unknown },
) {
  return vi
    .spyOn(api, 'post')
    .mockImplementation(async (url: string, corpo?: unknown) => {
      if (url !== '/graph/criacoes/imagem') throw new Error(`POST ${url}`);
      const f = corpo as FormData;
      const r = responder({
        dados: JSON.parse(String(f.get('dados'))) as Record<string, unknown>,
        fotos: f.getAll('fotos') as File[],
      });
      const status = r.status ?? 200;
      if (status >= 400)
        throw Object.assign(new Error(`HTTP ${status}`), {
          response: { status, data: r.data },
        });
      return { data: r.data };
    });
}

beforeEach(() => {
  clearToken();
  queryClient.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Criar com IA · situação e sugestão (sem tela)', () => {
  it('a gaveta pela situação do Graph: não ligado, sem permissão, sem franquia, esgotada', () => {
    expect(situacaoDaGaveta(situacao({ ligado: false })).tipo).toBe('nao');
    expect(
      situacaoDaGaveta(situacao({ permissoes: ['imagens.criar'] })).tipo,
    ).toBe('semperm');
    expect(situacaoDaGaveta(situacao({ franquia: null }))).toMatchObject({
      tipo: 'ligado',
      imagem: 'semfranq',
    });
    expect(
      situacaoDaGaveta(situacao({ franquia: { usados: 50, total: 50 } })),
    ).toMatchObject({ imagem: 'esgotada' });
    expect(
      situacaoDaGaveta(situacao({ permissoes: ['imagens.editar'] })),
    ).toMatchObject({ imagem: 'ok', podeCriarSemFoto: false });
  });

  it('a sugestão segue o tema, o produto e a referência, e nunca pede letras', () => {
    const p = montarPedido({
      tema: 'brasa',
      origem: 'catalogo',
      produtos: [PRODUTOS[0], PRODUTOS[1]],
      fotosEnviadas: 0,
      comReferencia: true,
      detalhes: ['Queijo derretendo'],
    });
    expect(p).toContain('Foto vertical em tela cheia.');
    expect(p).toContain('No centro, Lanche da casa (Pão, carne e queijo).');
    expect(p).toContain('Suco do dia (foto 2)');
    expect(p).toContain('A última foto é uma mídia que já está no carrossel');
    expect(p).toContain('Detalhes: queijo derretendo.');
    expect(p).toContain('Não escreva letras, números, preços nem logotipos');
    // sem foto, a referência não entra (o servidor recusa a combinação)
    const sem = montarPedido({
      tema: 'brasa',
      origem: 'sem',
      produtos: [PRODUTOS[1]],
      fotosEnviadas: 0,
      comReferencia: true,
      detalhes: [],
    });
    expect(sem).toContain('desenhe pelo nome e pela descrição');
    expect(sem).not.toContain('A última foto');
  });
});

describe('Criar com IA · a gaveta', () => {
  it('sem o DMS Graph neste servidor, o quadro nem aparece', async () => {
    montar({ graph: { ...situacao(), disponivel: false } });
    await screen.findByRole('button', { name: 'Adicionar' });
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: /Criar com IA/ }),
      ).not.toBeInTheDocument(),
    );
  });

  it('não ligado: o presidente vai a Integrações; nada é criado', async () => {
    montar({
      papel: 'presidente',
      graph: situacao({ ligado: false, podeLigar: true }),
    });
    expect(
      await screen.findByText('Ligue o DMS Graph para usar'),
    ).toBeInTheDocument();
    const gaveta = await abrirGaveta();
    expect(
      within(gaveta).getByText('O DMS Graph ainda não está ligado ao GoGeM'),
    ).toBeInTheDocument();
    expect(
      within(gaveta).getByRole('link', { name: 'Ligar em Integrações' }),
    ).toHaveAttribute('href', '/integracoes');
    expect(
      within(gaveta).queryByRole('button', { name: /Criar imagem/ }),
    ).not.toBeInTheDocument();
  });

  it('sem a permissão de editar fotos: o gerente vê que é com o presidente', async () => {
    montar({ graph: situacao({ permissoes: ['imagens.criar'] }) });
    expect(
      await screen.findByText('Falta permissão no DMS Graph'),
    ).toBeInTheDocument();
    const gaveta = await abrirGaveta();
    expect(
      within(gaveta).getByText('Falta a permissão de editar fotos'),
    ).toBeInTheDocument();
    expect(
      within(gaveta).getByText(
        'Só o presidente faz isso, em Integrações › DMS Graph.',
      ),
    ).toBeInTheDocument();
  });

  it('cria pelo catálogo com a sugestão do tema, usa no carrossel e salva com a legenda', async () => {
    let enviado: PedidoEnviado | null = null;
    let salvo: Record<string, unknown> | null = null;
    let lista: unknown[] = [];
    espiarImagem((p) => {
      enviado = p;
      const c = criacao({ pedido: p.dados.pedido });
      lista = [c];
      return { data: { criacao: c, franquia: { usados: 4, total: 50 } } };
    });
    montar();
    server.use(
      http.get(`${API}/graph/criacoes`, () =>
        HttpResponse.json({ criacoes: lista }),
      ),
      http.put(`${API}/aparencia`, async ({ request }) => {
        salvo = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...APARENCIA, ...salvo });
      }),
    );

    const gaveta = await abrirGaveta();
    expect(
      within(gaveta).getByText(/Tema em uso: Brasa \(clássico\)/),
    ).toBeInTheDocument();
    expect(within(gaveta).getByText('3 de 50')).toBeInTheDocument();
    // o produto sem foto não serve de base no catálogo
    const suco = await within(gaveta).findByRole('button', {
      name: /Suco do dia/,
    });
    expect(suco).toBeDisabled();
    fireEvent.click(
      within(gaveta).getByRole('button', { name: /Lanche da casa/ }),
    );
    const pedido = within(gaveta).getByLabelText('Pedido') as HTMLTextAreaElement;
    expect(pedido.value).toContain(
      'No centro, Lanche da casa (Pão, carne e queijo).',
    );
    // a referência do carrossel salvo entra no pedido
    fireEvent.click(
      within(gaveta).getByLabelText(
        'Usar uma mídia do carrossel como referência de luz e cores',
      ),
    );
    expect(pedido.value).toContain('A última foto é uma mídia');

    fireEvent.click(within(gaveta).getByRole('button', { name: 'Criar imagem' }));
    await waitFor(() => expect(enviado).not.toBeNull());
    expect(enviado!.dados).toMatchObject({
      origem: 'catalogo',
      produtoIds: [PRODUTOS[0].id],
      referenciaUrl: SALVA,
      formato: '9:16',
    });
    expect(String(enviado!.dados.chave)).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(enviado!.dados.pedido).toBe(pedido.value);
    expect(enviado!.fotos).toEqual([]);

    // a franquia anda sem ler de novo; a prévia aparece com "Usar no carrossel"
    expect(await within(gaveta).findByText('4 de 50')).toBeInTheDocument();
    fireEvent.click(
      await within(gaveta).findByRole('button', { name: 'Usar no carrossel' }),
    );
    // era a única: a gaveta fecha, a mídia entra com os selos e o aviso
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Criar com IA' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByText('IA')).toBeInTheDocument();
    expect(screen.getByText('Não salva')).toBeInTheDocument();
    expect(
      screen.getByText(/Mídia no fim do carrossel\. Clique em "Salvar aparência"/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Salvar aparência' }));
    await waitFor(() => expect(salvo).not.toBeNull());
    expect(salvo!.descansoMidias).toEqual([
      APARENCIA.descansoMidias[0],
      {
        url: 'https://cdn.exemplo.com/t1/carrossel-ia/33333333.jpg',
        tipo: 'imagem',
        kicker: 'Na brasa',
        titulo: 'Lanche da casa',
        subtitulo: 'Pão, carne e queijo',
      },
    ]);
  });

  it('o Graph não respondeu: "Tentar de novo" manda a MESMA chave (não cobra duas vezes)', async () => {
    const chaves: string[] = [];
    let lista: unknown[] = [];
    espiarImagem(({ dados }) => {
      chaves.push(String(dados.chave));
      if (chaves.length === 1)
        return {
          status: 503,
          data: { message: 'O DMS Graph não respondeu agora.', motivo: 'graph' },
        };
      lista = [criacao()];
      return { data: { criacao: lista[0], franquia: null } };
    });
    montar();
    server.use(
      http.get(`${API}/graph/criacoes`, () =>
        HttpResponse.json({ criacoes: lista }),
      ),
    );
    const gaveta = await abrirGaveta();
    fireEvent.click(
      await within(gaveta).findByRole('button', { name: /Lanche da casa/ }),
    );
    fireEvent.click(within(gaveta).getByRole('button', { name: 'Criar imagem' }));
    const alerta = await within(gaveta).findByRole('alert');
    expect(alerta).toHaveTextContent('Não deu para falar com o DMS Graph agora.');
    expect(alerta).toHaveTextContent('Nada foi descontado da franquia.');
    fireEvent.click(within(alerta).getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(chaves).toHaveLength(2));
    expect(chaves[1]).toBe(chaves[0]);
    await within(gaveta).findByRole('button', { name: 'Usar no carrossel' });
    // a criação seguinte é outra tentativa: chave nova
    fireEvent.click(within(gaveta).getByRole('button', { name: 'Criar outra' }));
    await waitFor(() => expect(chaves).toHaveLength(3));
    expect(chaves[2]).not.toBe(chaves[0]);
  });

  it('o criador recusou: o motivo aparece e não há "Tentar de novo" com o mesmo pedido', async () => {
    montar();
    server.use(
      http.post(`${API}/graph/criacoes/imagem`, () =>
        HttpResponse.json(
          { message: 'O DMS Graph recusou o pedido.', motivo: 'recusa' },
          { status: 422 },
        ),
      ),
    );
    const gaveta = await abrirGaveta();
    fireEvent.click(
      await within(gaveta).findByRole('button', { name: /Lanche da casa/ }),
    );
    fireEvent.click(within(gaveta).getByRole('button', { name: 'Criar imagem' }));
    const alerta = await within(gaveta).findByRole('alert');
    expect(alerta).toHaveTextContent('O criador recusou este pedido.');
    expect(
      within(alerta).queryByRole('button', { name: 'Tentar de novo' }),
    ).not.toBeInTheDocument();
  });

  it('as imagens do mês acabaram: a imagem para, o GIF segue (sem franquia)', async () => {
    let corpo: Record<string, unknown> | null = null;
    montar({ graph: situacao({ franquia: { usados: 50, total: 50 } }) });
    server.use(
      http.post(`${API}/graph/criacoes/gif`, async ({ request }) => {
        corpo = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          criacao: criacao({
            id: '44444444-4444-4444-8444-444444444444',
            tipo: 'gif',
            url: 'https://cdn.exemplo.com/t1/carrossel-ia/44444444.gif',
            pedido: null,
          }),
          franquia: null,
        });
      }),
    );
    expect(
      await screen.findByText('As imagens do mês acabaram'),
    ).toBeInTheDocument();
    const gaveta = await abrirGaveta();
    expect(
      within(gaveta).getByText('As 50 imagens deste mês já foram criadas'),
    ).toBeInTheDocument();
    expect(
      within(gaveta).queryByRole('button', { name: 'Criar imagem' }),
    ).not.toBeInTheDocument();

    fireEvent.click(within(gaveta).getByRole('button', { name: 'Vídeo' }));
    expect(
      within(gaveta).getByText('Sem IA e sem franquia: o GIF sai em poucos segundos.'),
    ).toBeInTheDocument();
    const criar = within(gaveta).getByRole('button', { name: 'Criar movimento' });
    expect(criar).toBeDisabled();
    fireEvent.click(
      await within(gaveta).findByRole('button', { name: /Lanche da casa/ }),
    );
    fireEvent.click(criar);
    await waitFor(() => expect(corpo).not.toBeNull());
    expect(corpo).toMatchObject({
      base: { tipo: 'produto', id: PRODUTOS[0].id },
    });
    expect(String(corpo!.chave)).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  it('envia fotos novas: a recusada aparece e trava; a boa vai no formulário, sem produto', async () => {
    // O jsdom não tem as prévias de arquivo do navegador (simuladas aqui); o formulário é conferido
    // na saída do cliente da API (ERR-056).
    const soltas: string[] = [];
    let n = 0;
    const antes = { criar: URL.createObjectURL, soltar: URL.revokeObjectURL };
    URL.createObjectURL = vi.fn(() => `blob:prevista-${n++}`);
    URL.revokeObjectURL = vi.fn((u: string) => void soltas.push(u));
    let enviado: PedidoEnviado | null = null;
    espiarImagem((p) => {
      enviado = p;
      return { data: { criacao: criacao(), franquia: null } };
    });
    try {
      montar();
      const gaveta = await abrirGaveta();
      fireEvent.click(
        within(gaveta).getByRole('button', { name: 'Enviar fotos' }),
      );
      const campo = within(gaveta).getByLabelText(/Escolher fotos/);
      const torta = new File(['texto'], 'lista.txt', { type: 'text/plain' });
      fireEvent.change(campo, { target: { files: [torta] } });
      expect(
        await within(gaveta).findByText('Não é JPG, PNG nem WEBP'),
      ).toBeInTheDocument();
      expect(
        within(gaveta).getByText('Tire a foto com problema.'),
      ).toBeInTheDocument();
      expect(
        within(gaveta).getByRole('button', { name: 'Criar imagem' }),
      ).toBeDisabled();
      fireEvent.click(
        within(gaveta).getByRole('button', { name: 'Tirar a foto lista.txt' }),
      );
      expect(soltas).toEqual(['blob:prevista-0']);

      const boa = new File([new Uint8Array(1024)], 'balcao.png', {
        type: 'image/png',
      });
      fireEvent.change(campo, { target: { files: [boa] } });
      expect(await within(gaveta).findByText('balcao.png')).toBeInTheDocument();
      const pedido = within(gaveta).getByLabelText(
        'Pedido',
      ) as HTMLTextAreaElement;
      expect(pedido.value).toContain('No centro, o produto da foto enviada.');
      fireEvent.click(
        within(gaveta).getByRole('button', { name: 'Criar imagem' }),
      );
      await waitFor(() => expect(enviado).not.toBeNull());
      const { dados, fotos } = enviado!;
      expect(dados.origem).toBe('upload');
      expect('produtoIds' in dados).toBe(false);
      expect('referenciaUrl' in dados).toBe(false);
      expect(dados.pedido).toBe(pedido.value);
      // só a foto boa vai ao servidor; a recusada ficou de fora
      expect(fotos).toEqual([boa]);
    } finally {
      // desmonta ANTES de devolver: ao sair, a gaveta solta as prévias que ficaram
      cleanup();
      expect(soltas).toEqual(['blob:prevista-0', 'blob:prevista-1']);
      URL.createObjectURL = antes.criar;
      URL.revokeObjectURL = antes.soltar;
    }
  });

  it('descartar pede confirmação e diz que a franquia não volta', async () => {
    let apagada: string | null = null;
    montar({ criacoes: [criacao()] });
    server.use(
      http.delete(`${API}/graph/criacoes/:id`, ({ params }) => {
        apagada = String(params.id);
        return HttpResponse.json({ descartada: true });
      }),
    );
    expect(await screen.findByText('1 para usar')).toBeInTheDocument();
    const gaveta = await abrirGaveta();
    fireEvent.click(
      await within(gaveta).findByRole('button', { name: 'Descartar' }),
    );
    const confirma = await screen.findByRole('dialog', {
      name: 'Descartar esta imagem?',
    });
    expect(
      within(confirma).getByText('Já contou na franquia deste mês e não volta.'),
    ).toBeInTheDocument();
    fireEvent.click(within(confirma).getByRole('button', { name: 'Descartar' }));
    await waitFor(() =>
      expect(apagada).toBe('33333333-3333-4333-8333-333333333333'),
    );
  });
});
