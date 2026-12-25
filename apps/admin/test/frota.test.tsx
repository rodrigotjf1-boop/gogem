import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import App from '@/App';
import { server } from '@/test/msw/server';
import { clearToken, setToken } from '@/lib/auth-token';
import { queryClient } from '@/lib/query';

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';

function usuario(papel: 'presidente' | 'gerente' | 'execucao') {
  return {
    id: 'u1',
    tenantId: 't1',
    unidadeId: null,
    email: 'chefe@loja.com.br',
    nome: 'Chefe',
    papel,
  };
}

const daqui20min = new Date(Date.now() + 20 * 60_000).toISOString();

const DISPOSITIVOS = [
  {
    id: 'd1',
    unidadeId: null,
    nome: 'Totem entrada',
    tipo: 'totem',
    pareado: false,
    codigoPareamento: '482913',
    codigoExpiraEm: daqui20min,
    ativo: true,
    createdAt: daqui20min,
    updatedAt: daqui20min,
  },
  {
    id: 'd2',
    unidadeId: null,
    nome: 'Totem caixa',
    tipo: 'totem',
    pareado: true,
    codigoPareamento: null,
    codigoExpiraEm: null,
    ativo: true,
    // heartbeat recente → online, com estado reportado
    ultimoHeartbeat: new Date(Date.now() - 15_000).toISOString(),
    ultimoStatus: {
      versaoCatalogo: 3,
      filaImpressao: 0,
      impressoraOk: true,
      papelAcabando: false,
      appVersao: '0.3.0',
    },
    createdAt: daqui20min,
    updatedAt: daqui20min,
  },
];

function montar(papel: 'presidente' | 'gerente' | 'execucao' = 'gerente') {
  setToken('tok');
  server.use(http.get(`${API}/auth/me`, () => HttpResponse.json(usuario(papel))));
  window.history.pushState({}, '', '/frota');
  render(<App />);
}

beforeEach(() => {
  clearToken();
  queryClient.clear();
});

describe('Frota', () => {
  it('lista totens com status e código de pareamento', async () => {
    server.use(
      http.get(`${API}/dispositivos`, () => HttpResponse.json(DISPOSITIVOS)),
    );
    montar('gerente');

    expect(await screen.findByText('Totem entrada')).toBeInTheDocument();
    expect(screen.getByText('482913')).toBeInTheDocument(); // código do não-pareado
    expect(screen.getByText('Aguardando')).toBeInTheDocument();
    expect(screen.getByText('Pareado')).toBeInTheDocument(); // o d2
    // telemetria: d2 tem heartbeat recente → Online
    expect(screen.getByText('Online')).toBeInTheDocument();
  });

  it('mostra a versão do app que o totem informa — e cala o "0.3.0" fixo dos apps antigos', async () => {
    const [aguardando, noAr] = DISPOSITIVOS;
    const totem = (id: string, nome: string, appVersao: string) => ({
      ...noAr!,
      id,
      nome,
      ultimoStatus: { ...noAr!.ultimoStatus, appVersao },
    });
    server.use(
      http.get(`${API}/dispositivos`, () =>
        HttpResponse.json([
          aguardando,
          totem('d2', 'Totem novo', '0.6.13+44'),
          totem('d3', 'Totem antigo', '0.3.0'),
        ]),
      ),
    );
    montar();

    const novo = (await screen.findByText('Totem novo')).closest('tr')!;
    expect(novo).toHaveTextContent('app 0.6.13+44');
    const antigo = screen.getByText('Totem antigo').closest('tr')!;
    expect(antigo).toHaveTextContent('impressora ok');
    expect(antigo).not.toHaveTextContent('app ');
  });

  it('cadastra um totem e mostra o código de 6 dígitos', async () => {
    server.use(
      http.get(`${API}/dispositivos`, () => HttpResponse.json([])),
      http.post(`${API}/dispositivos`, () =>
        HttpResponse.json({
          id: 'novo',
          nome: 'Totem 1',
          codigoPareamento: '123456',
          codigoExpiraEm: daqui20min,
        }),
      ),
    );
    montar('gerente');

    fireEvent.click((await screen.findAllByRole('button', { name: 'Novo totem' }))[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nome do totem'), {
      target: { value: 'Totem 1' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cadastrar' }));

    // aparece o diálogo do código grande
    expect(await screen.findByText('Código de pareamento')).toBeInTheDocument();
    expect(screen.getByText('123456')).toBeInTheDocument();
  });

  it('renomeia o totem: manda só o nome novo e a lista mostra o nome novo', async () => {
    let lista = DISPOSITIVOS;
    let corpo: unknown = null;
    server.use(
      http.get(`${API}/dispositivos`, () => HttpResponse.json(lista)),
      http.patch(`${API}/dispositivos/d2`, async ({ request }) => {
        corpo = await request.json();
        lista = DISPOSITIVOS.map((d) =>
          d.id === 'd2' ? { ...d, nome: 'Totem 4' } : d,
        );
        return HttpResponse.json(lista[1]);
      }),
    );
    montar('gerente');

    fireEvent.click(
      await screen.findByRole('button', { name: 'Renomear Totem caixa' }),
    );
    const dialog = await screen.findByRole('dialog');
    const campo = within(dialog).getByLabelText('Nome do totem');
    expect(campo).toHaveValue('Totem caixa');
    fireEvent.change(campo, { target: { value: '  Totem 4 ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    expect(await screen.findByText('Totem 4')).toBeInTheDocument();
    expect(corpo).toEqual({ nome: 'Totem 4' });
    expect(screen.queryByText('Totem caixa')).not.toBeInTheDocument();
  });

  it('renomear com o nome vazio avisa e não chama a API', async () => {
    let chamou = false;
    server.use(
      http.get(`${API}/dispositivos`, () => HttpResponse.json(DISPOSITIVOS)),
      http.patch(`${API}/dispositivos/d2`, () => {
        chamou = true;
        return HttpResponse.json(DISPOSITIVOS[1]);
      }),
    );
    montar('gerente');

    fireEvent.click(
      await screen.findByRole('button', { name: 'Renomear Totem caixa' }),
    );
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Nome do totem'), {
      target: { value: '   ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    expect(
      await within(dialog).findByText('Informe um nome para o totem.'),
    ).toBeInTheDocument();
    expect(chamou).toBe(false);
  });

  it('define a senha do painel: só números, e o cartão passa a dizer desde quando', async () => {
    let corpo: unknown = null;
    const [aguardando, noAr] = DISPOSITIVOS;
    const totem = (id: string, nome: string, appVersao: string) => ({
      ...noAr!,
      id,
      nome,
      ultimoStatus: { ...noAr!.ultimoStatus, appVersao },
    });
    server.use(
      http.get(`${API}/dispositivos`, () =>
        HttpResponse.json([
          aguardando,
          totem('d2', 'Totem novo', '0.6.15+46'),
          totem('d3', 'Totem de antes', '0.6.14+45'),
          totem('d4', 'Totem antigo', '0.3.0'),
        ]),
      ),
      http.put(`${API}/dispositivos/senha-do-painel`, async ({ request }) => {
        corpo = await request.json();
        return HttpResponse.json({
          definida: true,
          em: '2026-12-25T20:15:00.000Z',
        });
      }),
    );
    montar('gerente');

    expect(await screen.findByText('De fábrica')).toBeInTheDocument();
    expect(screen.queryByText(/Ainda com a de fábrica/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Definir senha' }));
    const dialog = await screen.findByRole('dialog');
    const campo = within(dialog).getByLabelText('Senha nova (6 números)');
    const salvar = within(dialog).getByRole('button', { name: 'Salvar' });

    fireEvent.change(campo, { target: { value: '48a06' } });
    expect(campo).toHaveValue('4806');
    fireEvent.click(salvar);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'A senha tem 6 números.',
    );
    expect(corpo).toBeNull();

    fireEvent.change(campo, { target: { value: '480617' } });
    fireEvent.click(salvar);
    expect(await screen.findByText(/^Definida em 25\/12\/2026/)).toHaveTextContent(
      'O totem ligado recebe em até 1 minuto.',
    );
    expect(corpo).toEqual({ senha: '480617' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('De fábrica')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Trocar senha' }),
    ).toBeInTheDocument();
    // Só os apps que ainda não conferem a senha da loja.
    expect(screen.getByText(/Ainda com a de fábrica/)).toHaveTextContent(
      'até atualizar o app para a 0.6.15: Totem de antes, Totem antigo.',
    );
  });

  it('a senha que a API recusa fica no diálogo, com o motivo dela', async () => {
    const motivo = 'Essa senha é fácil de adivinhar.';
    server.use(
      http.get(`${API}/dispositivos`, () => HttpResponse.json(DISPOSITIVOS)),
      http.put(`${API}/dispositivos/senha-do-painel`, () =>
        HttpResponse.json({ message: motivo }, { status: 400 }),
      ),
    );
    montar('gerente');

    await screen.findByText('De fábrica');
    fireEvent.click(screen.getByRole('button', { name: 'Definir senha' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Senha nova (6 números)'), {
      target: { value: '123456' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(motivo);
    expect(screen.getByText('De fábrica')).toBeInTheDocument();
  });

  it('execução (somente leitura) não vê ação de novo totem', async () => {
    server.use(
      http.get(`${API}/dispositivos`, () => HttpResponse.json(DISPOSITIVOS)),
    );
    montar('execucao');

    expect(await screen.findByText('Totem entrada')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Novo totem' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Renomear/ }),
    ).not.toBeInTheDocument();
  });
});
