import { beforeEach, describe, expect, it } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import App from '@/App';
import { server } from '@/test/msw/server';
import { clearToken, setToken } from '@/lib/auth-token';
import { queryClient } from '@/lib/query';
import { enderecoDoGraph, mascaraDoCnpj } from '@/lib/graph';

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';

const PRESIDENTE = {
  id: 'u1',
  tenantId: 't1',
  unidadeId: null,
  email: 'dono@loja.com.br',
  nome: 'Dono',
  papel: 'presidente',
};
const GERENTE = { ...PRESIDENTE, id: 'u2', nome: 'Chefe', papel: 'gerente' };

const RECURSOS = [
  {
    id: 'imagens.editar',
    nome: 'Editar fotos',
    frase: 'Partir das fotos do catálogo; também faz o movimento simples (GIF).',
    necessaria: true,
    pago: true,
  },
  {
    id: 'imagens.criar',
    nome: 'Criar imagens',
    frase: 'A imagem sem foto.',
    necessaria: false,
    pago: true,
  },
  {
    id: 'videos.criar',
    nome: 'Criar vídeos',
    frase: 'O vídeo pela IA, a partir de uma imagem.',
    necessaria: false,
    pago: true,
  },
  {
    id: 'videos.ajustar',
    nome: 'Ajustar vídeos',
    frase: 'O vídeo da loja (cortar, 9:16, comprimir), sem IA.',
    necessaria: false,
    pago: false,
  },
];
const TODAS = RECURSOS.map((r) => r.id);

/** Um CNPJ de teste com os dígitos conferidos (calculados aqui; nenhum de verdade). */
function cnpjDeTeste(base12: string): string {
  const dv = (s: string, pesos: number[]) => {
    const soma = pesos.reduce((t, p, i) => t + p * Number(s[i]), 0);
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = dv(base12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = dv(`${base12}${d1}`, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return `${base12}${d1}${d2}`;
}

const NAO_LIGADO = {
  disponivel: true,
  podeLigar: true,
  empresaTemCnpj: true,
  recursos: RECURSOS,
  ligacao: null,
  desligadaPeloGraphEm: null,
  capacidades: null,
};

const LIGADO = {
  ...NAO_LIGADO,
  ligacao: {
    contaNome: 'Empresa de teste',
    desde: '2026-12-10T17:05:00.000Z',
    por: 'Dono',
    permissoes: TODAS,
    ultimoUso: null,
  },
  capacidades: {
    lida: true,
    permissoes: TODAS.map((id) => ({ id, concedida: true, disponivel: true })),
    franquias: {
      imagem: { usados: 12, total: 50 },
      video: { usados: 30, total: 30 },
    },
  },
};

function montar(
  situacao: Record<string, unknown>,
  quem: Record<string, unknown> = PRESIDENTE,
) {
  setToken('tok');
  server.use(
    http.get(`${API}/auth/me`, () => HttpResponse.json(quem)),
    http.get(`${API}/integracoes`, () => HttpResponse.json([])),
    http.get(`${API}/cardapios`, () => HttpResponse.json([])),
    http.get(`${API}/integracoes/graph`, () => HttpResponse.json(situacao)),
  );
  window.history.pushState({}, '', '/integracoes');
  render(<App />);
}

beforeEach(() => {
  clearToken();
  queryClient.clear();
});

describe('Integrações — o cartão do DMS Graph', () => {
  it('não ligado e sem CNPJ: a janela pede o CNPJ, grava e vai para o Graph', async () => {
    const cnpj = cnpjDeTeste('112223330001');
    const corpos: { cnpj?: unknown; ligar?: unknown } = {};
    server.use(
      http.post(`${API}/integracoes/graph/cnpj`, async ({ request }) => {
        corpos.cnpj = await request.json();
        return HttpResponse.json({ empresaTemCnpj: true });
      }),
      http.post(`${API}/integracoes/graph/ligar`, async ({ request }) => {
        corpos.ligar = await request.json();
        return HttpResponse.json({
          url: 'https://graph.dmstecnologias.com/autorizar?client_id=gogem&request_uri=gph_abc',
        });
      }),
    );
    montar({ ...NAO_LIGADO, empresaTemCnpj: false });

    expect(await screen.findByText('Não ligado')).toBeInTheDocument();
    expect(screen.getByText(/cerca de R\$ 2,50 por 6 s/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ligar o DMS Graph' }));

    const janela = screen.getByRole('group', {
      name: 'Ligar o DMS Graph ao GoGeM',
    });
    for (const r of RECURSOS)
      expect(within(janela).getByText(r.nome)).toBeInTheDocument();

    // CNPJ incompleto: não sai do painel.
    const campo = within(janela).getByLabelText('CNPJ da empresa');
    fireEvent.change(campo, { target: { value: '11.222' } });
    fireEvent.click(
      within(janela).getByRole('button', { name: 'Continuar no DMS Graph' }),
    );
    expect(await within(janela).findByRole('alert')).toHaveTextContent(
      'Digite os 14 números do CNPJ da empresa.',
    );
    expect(corpos.cnpj).toBeUndefined();

    fireEvent.change(campo, { target: { value: mascaraDoCnpj(cnpj) } });
    expect(campo).toHaveValue(mascaraDoCnpj(cnpj));
    fireEvent.click(
      within(janela).getByRole('button', { name: 'Continuar no DMS Graph' }),
    );
    expect(
      await within(janela).findByRole('button', {
        name: 'Indo para o DMS Graph…',
      }),
    ).toBeDisabled();
    expect(corpos.cnpj).toEqual({ cnpj });
    expect(corpos.ligar).toEqual({});
  });

  it('endereço do Graph que não é https: não vai e explica', async () => {
    server.use(
      http.post(`${API}/integracoes/graph/ligar`, () =>
        HttpResponse.json({ url: 'javascript:alert(1)' }),
      ),
    );
    montar(NAO_LIGADO);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Ligar o DMS Graph' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Continuar no DMS Graph' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'O endereço do DMS Graph veio errado',
    );
    expect(
      screen.getByRole('button', { name: 'Continuar no DMS Graph' }),
    ).toBeEnabled();
  });

  it('a recusa do servidor aparece na janela', async () => {
    server.use(
      http.post(`${API}/integracoes/graph/ligar`, () =>
        HttpResponse.json(
          { message: 'O DMS Graph não respondeu. Tente de novo em alguns minutos.' },
          { status: 503 },
        ),
      ),
    );
    montar(NAO_LIGADO);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Ligar o DMS Graph' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Continuar no DMS Graph' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'O DMS Graph não respondeu',
    );
  });

  it('ligado: quem ligou, as permissões e as duas franquias; desligar pede confirmação', async () => {
    let desligou = 0;
    server.use(
      http.post(`${API}/integracoes/graph/desligar`, () => {
        desligou += 1;
        return HttpResponse.json({ desligada: true });
      }),
    );
    montar(LIGADO);

    expect(await screen.findByText('Ligado')).toBeInTheDocument();
    expect(screen.getByText('Dono, em 10/12/2026 às 14:05')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Editar fotos · Criar imagens · Criar vídeos · Ajustar vídeos',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('nenhuma ainda')).toBeInTheDocument();
    const [imagens, video] = screen.getAllByRole('progressbar');
    expect(imagens).toHaveAttribute('aria-valuenow', '12');
    expect(imagens).toHaveAttribute('aria-valuemax', '50');
    expect(imagens).toHaveAccessibleName('12 de 50 imagens neste mês');
    expect(video).toHaveAccessibleName('30 de 30 segundos neste mês');
    expect(
      screen.queryByRole('button', { name: 'Ligar o DMS Graph' }),
    ).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Desligar' }));
    const dialogo = await screen.findByRole('dialog');
    expect(dialogo).toHaveTextContent('Desligar o DMS Graph?');
    expect(desligou).toBe(0);
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Desligar' }));
    expect(await screen.findByText('DMS Graph desligado.')).toBeInTheDocument();
    expect(desligou).toBe(1);
  });

  it('falta uma permissão: o cartão diz qual e pede só ela', async () => {
    let corpo: unknown = null;
    server.use(
      http.post(`${API}/integracoes/graph/ligar`, async ({ request }) => {
        corpo = await request.json();
        return HttpResponse.json({
          url: 'https://graph.dmstecnologias.com/autorizar?request_uri=gph_x',
        });
      }),
    );
    const semVideo = TODAS.filter((p) => p !== 'videos.criar');
    montar({
      ...LIGADO,
      ligacao: { ...LIGADO.ligacao, permissoes: semVideo },
      capacidades: {
        ...LIGADO.capacidades,
        permissoes: TODAS.map((id) => ({
          id,
          concedida: id !== 'videos.criar',
          disponivel: true,
        })),
      },
    });

    expect(await screen.findByText('Falta permissão')).toBeInTheDocument();
    expect(screen.getByText('criar vídeos')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pedir a permissão' }));
    const janela = screen.getByRole('group', {
      name: 'Pedir a permissão ao DMS Graph',
    });
    expect(within(janela).getByText('Criar vídeos')).toBeInTheDocument();
    expect(within(janela).queryByText('Editar fotos')).toBeNull();
    fireEvent.click(
      within(janela).getByRole('button', { name: 'Continuar no DMS Graph' }),
    );
    expect(
      await within(janela).findByRole('button', {
        name: 'Indo para o DMS Graph…',
      }),
    ).toBeInTheDocument();
    expect(corpo).toEqual({ pedir: ['videos.criar'] });
  });

  it('a permissão que o Graph ainda não oferece não vira pedido', async () => {
    montar({
      ...LIGADO,
      ligacao: {
        ...LIGADO.ligacao,
        permissoes: TODAS.filter((p) => p !== 'videos.criar'),
      },
      capacidades: {
        ...LIGADO.capacidades,
        permissoes: TODAS.map((id) => ({
          id,
          concedida: id !== 'videos.criar',
          disponivel: id !== 'videos.criar',
        })),
      },
    });

    expect(await screen.findByText('Ligado')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Pedir a permissão' }),
    ).toBeNull();
  });

  it('as franquias que o Graph não respondeu: diz que não leu, sem medidor', async () => {
    montar({
      ...LIGADO,
      capacidades: {
        lida: false,
        mensagem:
          'O DMS Graph não respondeu agora: as franquias aparecem quando ele voltar.',
      },
    });

    expect(
      await screen.findByText(/as franquias aparecem quando ele voltar/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('desligado do lado do Graph: avisa quando e oferece ligar de novo', async () => {
    montar({ ...NAO_LIGADO, desligadaPeloGraphEm: '2026-12-09T13:00:00.000Z' });

    expect(await screen.findByText('Desligado no DMS Graph')).toBeInTheDocument();
    expect(
      screen.getByText(/desfeita do lado do DMS Graph em 09\/12\/2026 às 10:00/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Ligar de novo' }),
    ).toBeEnabled();
  });

  it('gerente vê, mas não liga nem desliga', async () => {
    montar({ ...LIGADO, podeLigar: false }, GERENTE);

    expect(await screen.findByText('Ligado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Desligar' })).toBeDisabled();
    expect(
      screen.getByText('Só o presidente liga, desliga e pede permissão.'),
    ).toBeInTheDocument();
  });

  it('servidor sem o Graph ligado: o cartão não aparece', async () => {
    let leu = false;
    montar({ ...NAO_LIGADO, disponivel: false });
    server.use(
      http.get(`${API}/integracoes/graph`, () => {
        leu = true;
        return HttpResponse.json({ ...NAO_LIGADO, disponivel: false });
      }),
    );

    expect(
      await screen.findByRole('heading', { name: 'Integrações' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(leu).toBe(true));
    // Uma volta a mais para a resposta chegar à tela antes de conferir a ausência.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('DMS Graph')).toBeNull();
  });

  it('a leitura falhou: diz que não leu e deixa tentar de novo', async () => {
    let vezes = 0;
    setToken('tok');
    server.use(
      http.get(`${API}/auth/me`, () => HttpResponse.json(PRESIDENTE)),
      http.get(`${API}/integracoes`, () => HttpResponse.json([])),
      http.get(`${API}/integracoes/graph`, () => {
        vezes += 1;
        return vezes <= 3
          ? HttpResponse.json({ message: 'falhou' }, { status: 500 })
          : HttpResponse.json(LIGADO);
      }),
    );
    window.history.pushState({}, '', '/integracoes');
    render(<App />);

    expect(
      await screen.findByText(
        'Não deu para ler a situação do DMS Graph agora.',
        undefined,
        { timeout: 8000 },
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Ligado')).toBeInTheDocument();
  }, 15000);
});

describe('Integrações — a volta do DMS Graph', () => {
  function voltar(busca: string) {
    setToken('tok');
    server.use(http.get(`${API}/auth/me`, () => HttpResponse.json(PRESIDENTE)));
    window.history.pushState({}, '', `/integracoes/graph/volta${busca}`);
    render(<App />);
  }

  it('ligado: repassa a volta tal como veio e tira o código da barra', async () => {
    let corpo: unknown = null;
    server.use(
      http.post(`${API}/integracoes/graph/volta`, async ({ request }) => {
        corpo = await request.json();
        return HttpResponse.json({
          ligada: true,
          contaNome: 'Empresa de teste',
          permissoes: TODAS,
        });
      }),
    );
    voltar(
      '?code=gph_ac_x&state=s-456&iss=https%3A%2F%2Fgraph.dmstecnologias.com',
    );

    expect(
      await screen.findByRole('heading', { name: 'Pronto: DMS Graph ligado' }),
    ).toBeInTheDocument();
    expect(corpo).toEqual({
      code: 'gph_ac_x',
      state: 's-456',
      iss: 'https://graph.dmstecnologias.com',
    });
    expect(screen.getByText('Empresa de teste')).toBeInTheDocument();
    expect(window.location.search).toBe('');
    expect(
      screen.getByRole('link', { name: 'Ver a integração' }),
    ).toHaveAttribute('href', '/integracoes');
  });

  it('não autorizou mais: a frase do servidor e a ligação que continua', async () => {
    server.use(
      http.post(`${API}/integracoes/graph/volta`, () =>
        HttpResponse.json({
          ligada: false,
          mensagem:
            'Você não autorizou no DMS Graph. Nada mudou: o GoGeM continua com o que já estava liberado.',
          continuaLigada: true,
        }),
      ),
    );
    voltar('?error=access_denied&state=s-1');

    expect(
      await screen.findByRole('heading', { name: 'Não ligou' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/continua com o que já estava liberado/),
    ).toBeInTheDocument();
    expect(
      screen.getByText('A ligação que já existia continua valendo.'),
    ).toBeInTheDocument();
  });

  it('a recusa do servidor aparece com o motivo', async () => {
    server.use(
      http.post(`${API}/integracoes/graph/volta`, () =>
        HttpResponse.json(
          { message: 'Só o presidente da empresa liga, desliga e pede permissão ao DMS Graph.' },
          { status: 403 },
        ),
      ),
    );
    voltar('?code=gph_ac_y&state=s-2');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Só o presidente da empresa liga',
    );
  });
});

describe('enderecoDoGraph e a máscara do CNPJ', () => {
  it('aceita só https (e o Graph local de quem desenvolve)', () => {
    expect(
      enderecoDoGraph('https://graph.dmstecnologias.com/autorizar'),
    ).toBe(true);
    expect(enderecoDoGraph('http://localhost:3100/autorizar')).toBe(true);
    expect(enderecoDoGraph('http://graph.dmstecnologias.com/x')).toBe(false);
    expect(enderecoDoGraph('javascript:alert(1)')).toBe(false);
    expect(enderecoDoGraph('/integracoes')).toBe(false);
    expect(enderecoDoGraph(undefined)).toBe(false);
  });

  it('a máscara acompanha o que se digita e para nos 14 números', () => {
    expect(mascaraDoCnpj('11')).toBe('11');
    expect(mascaraDoCnpj('11222')).toBe('11.222');
    expect(mascaraDoCnpj('11222333')).toBe('11.222.333');
    expect(mascaraDoCnpj('112223330001')).toBe('11.222.333/0001');
    expect(mascaraDoCnpj('11222333000199999')).toBe('11.222.333/0001-99');
  });
});
