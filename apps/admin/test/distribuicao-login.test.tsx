import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import App from '@/App';
import { server } from '@/test/msw/server';
import { clearOrgToken, getOrgToken } from '@/lib/org-token';

// Mesma resolução do cliente axios do console (org-api.ts).
const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';

const ORG_USER = {
  id: 'org-1',
  email: 'pessoa@exemplo.com.br',
  nome: 'Pessoa da DMS',
  papel: 'admin',
  ativo: true,
  totpAtivo: true,
};

const SEGREDO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const URI = `otpauth://totp/GoGeM%20Distribuicao%3Apessoa%40exemplo.com.br?secret=${SEGREDO}`;

function irPara(path: string) {
  window.history.pushState({}, '', path);
}

function preencher(id: string, valor: string) {
  const campo = document.getElementById(id) as HTMLInputElement;
  fireEvent.change(campo, { target: { value: valor } });
}

function entrarComSenha() {
  preencher('org-email', ORG_USER.email);
  preencher('org-senha', 'senha-certa');
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
}

async function noConsole() {
  expect(
    await screen.findByText(/Bem-vindo, Pessoa da DMS/),
  ).toBeInTheDocument();
}

type Corpo = Record<string, unknown>;

beforeEach(() => {
  clearOrgToken();
});

describe('Console da Distribuição — entrada com o app autenticador (A22)', () => {
  it('primeiro acesso: mostra a chave uma vez, confirma o código e entra', async () => {
    const corpos: Corpo[] = [];
    const autorizacoes: (string | null)[] = [];
    server.use(
      http.post(`${API}/org/auth/login`, async ({ request }) => {
        corpos.push((await request.json()) as Corpo);
        return HttpResponse.json({
          cadastrarSegundoFator: true,
          tokenDoCadastro: 'tok-cadastro',
        });
      }),
      http.post(`${API}/org/auth/mfa/iniciar`, ({ request }) => {
        autorizacoes.push(request.headers.get('authorization'));
        return HttpResponse.json({ ja: false, secret: SEGREDO, uri: URI });
      }),
      http.post(`${API}/org/auth/mfa/confirmar`, async ({ request }) => {
        autorizacoes.push(request.headers.get('authorization'));
        corpos.push((await request.json()) as Corpo);
        return HttpResponse.json({ access_token: 'tok-org', user: ORG_USER });
      }),
    );

    irPara('/distribuicao/login');
    render(<App />);
    entrarComSenha();

    // A chave em grupos de 4 e o atalho para o app do próprio celular.
    expect(await screen.findByTestId('org-chave')).toHaveTextContent(
      'ABCD EFGH IJKL MNOP QRST UVWX YZ23 4567',
    );
    expect(
      screen.getByRole('link', { name: 'Adicionar no app autenticador' }),
    ).toHaveAttribute('href', URI);
    expect(getOrgToken()).toBeNull();

    preencher('org-codigo', '123 456');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e entrar' }));

    await noConsole();
    expect(getOrgToken()).toBe('tok-org');
    // O cadastro anda com o token DELE, nunca com uma sessão.
    expect(autorizacoes).toEqual([
      'Bearer tok-cadastro',
      'Bearer tok-cadastro',
    ]);
    expect(corpos).toEqual([
      { email: ORG_USER.email, senha: 'senha-certa' },
      { codigo: '123456' },
    ]);
  });

  it('com o app: pede o código e entra com senha e código juntos', async () => {
    const corpos: Corpo[] = [];
    server.use(
      http.post(`${API}/org/auth/login`, async ({ request }) => {
        const corpo = (await request.json()) as Corpo;
        corpos.push(corpo);
        if (!corpo.codigo) return HttpResponse.json({ mfaRequerido: true });
        return HttpResponse.json({ access_token: 'tok-org', user: ORG_USER });
      }),
    );

    irPara('/distribuicao/login');
    render(<App />);
    entrarComSenha();

    expect(
      await screen.findByLabelText('Código do app autenticador'),
    ).toBeInTheDocument();
    expect(getOrgToken()).toBeNull();

    preencher('org-codigo', '654321');
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));

    await noConsole();
    expect(getOrgToken()).toBe('tok-org');
    expect(corpos).toEqual([
      { email: ORG_USER.email, senha: 'senha-certa' },
      { email: ORG_USER.email, senha: 'senha-certa', codigo: '654321' },
    ]);
  });

  it('código errado: a frase do servidor, sem sessão, e o campo limpo', async () => {
    server.use(
      http.post(`${API}/org/auth/login`, async ({ request }) => {
        const corpo = (await request.json()) as Corpo;
        if (!corpo.codigo) return HttpResponse.json({ mfaRequerido: true });
        return HttpResponse.json(
          { message: 'Código de verificação inválido.' },
          { status: 401 },
        );
      }),
    );

    irPara('/distribuicao/login');
    render(<App />);
    entrarComSenha();

    await screen.findByLabelText('Código do app autenticador');
    preencher('org-codigo', '111111');
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Código de verificação inválido.',
      );
    });
    expect(getOrgToken()).toBeNull();
    expect(
      (document.getElementById('org-codigo') as HTMLInputElement).value,
    ).toBe('');
  });

  it('senha errada: a frase genérica de sempre', async () => {
    server.use(
      http.post(`${API}/org/auth/login`, () =>
        HttpResponse.json(
          { message: 'Credenciais inválidas.' },
          { status: 401 },
        ),
      ),
    );

    irPara('/distribuicao/login');
    render(<App />);
    entrarComSenha();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'E-mail ou senha inválidos',
      );
    });
    expect(getOrgToken()).toBeNull();
  });

  it('código com menos de 6 números: avisa no campo e não chama a API', async () => {
    let chamadas = 0;
    server.use(
      http.post(`${API}/org/auth/login`, () => {
        chamadas += 1;
        return HttpResponse.json({ mfaRequerido: true });
      }),
    );

    irPara('/distribuicao/login');
    render(<App />);
    entrarComSenha();

    await screen.findByLabelText('Código do app autenticador');
    preencher('org-codigo', '12');
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));

    expect(
      await screen.findByText('O código tem 6 números.'),
    ).toBeInTheDocument();
    expect(chamadas).toBe(1);
  });

  it('cadastro travado (423): mostra o prazo e não abre sessão', async () => {
    server.use(
      http.post(`${API}/org/auth/login`, () =>
        HttpResponse.json({
          cadastrarSegundoFator: true,
          tokenDoCadastro: 'tok-cadastro',
        }),
      ),
      http.post(`${API}/org/auth/mfa/iniciar`, () =>
        HttpResponse.json({ ja: false, secret: SEGREDO, uri: URI }),
      ),
      http.post(`${API}/org/auth/mfa/confirmar`, () =>
        HttpResponse.json(
          {
            statusCode: 423,
            code: 'SENHA_TRAVADA',
            message:
              'Muitas tentativas erradas: a entrada no console fica travada por 15 minutos.',
          },
          { status: 423 },
        ),
      ),
    );

    irPara('/distribuicao/login');
    render(<App />);
    entrarComSenha();

    await screen.findByTestId('org-chave');
    preencher('org-codigo', '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e entrar' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'fica travada por 15 minutos',
      );
    });
    expect(getOrgToken()).toBeNull();
  });

  it('o tempo do cadastro acabou (401): volta para a senha, sem guardar a digitada', async () => {
    server.use(
      http.post(`${API}/org/auth/login`, () =>
        HttpResponse.json({
          cadastrarSegundoFator: true,
          tokenDoCadastro: 'tok-cadastro',
        }),
      ),
      http.post(`${API}/org/auth/mfa/iniciar`, () =>
        HttpResponse.json({ ja: false, secret: SEGREDO, uri: URI }),
      ),
      http.post(`${API}/org/auth/mfa/confirmar`, () =>
        HttpResponse.json({ message: 'Unauthorized' }, { status: 401 }),
      ),
    );

    irPara('/distribuicao/login');
    render(<App />);
    entrarComSenha();

    await screen.findByTestId('org-chave');
    preencher('org-codigo', '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar e entrar' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'O tempo para cadastrar o app acabou: entre de novo com a senha.',
      );
    });
    expect(
      (document.getElementById('org-senha') as HTMLInputElement).value,
    ).toBe('');
    expect(screen.queryByTestId('org-chave')).toBeNull();
    expect(getOrgToken()).toBeNull();
  });

  it('a conta já tem o app (outra aba cadastrou): pede o código dele', async () => {
    server.use(
      http.post(`${API}/org/auth/login`, () =>
        HttpResponse.json({
          cadastrarSegundoFator: true,
          tokenDoCadastro: 'tok-cadastro',
        }),
      ),
      http.post(`${API}/org/auth/mfa/iniciar`, () =>
        HttpResponse.json({ ja: true }),
      ),
    );

    irPara('/distribuicao/login');
    render(<App />);
    entrarComSenha();

    expect(
      await screen.findByText(
        'Sua conta já tem o app autenticador: digite o código que ele mostra.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Código do app autenticador'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('org-chave')).toBeNull();
  });
});
