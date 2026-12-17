import * as React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { orgGet, orgPost, orgPostComToken } from '@/lib/org-api';
import {
  clearOrgToken,
  getOrgToken,
  setOrgToken as persistOrgToken,
} from '@/lib/org-token';

/** Usuário da organização (DMS) — espelha `/org/*`. */
export interface OrgUser {
  id: string;
  email: string;
  nome: string;
  papel: string;
  ativo: boolean;
  totpAtivo?: boolean;
}

interface OrgAuthResponse {
  access_token: string;
  user: OrgUser;
}

/**
 * O que a entrada do console responde (AG0, A22 — o segundo fator é
 * obrigatório): a sessão; o pedido do código do app; ou o token do CADASTRO do
 * app, para quem ainda não tem.
 */
type OrgEntradaResposta =
  | OrgAuthResponse
  | { mfaRequerido: true }
  | { cadastrarSegundoFator: true; tokenDoCadastro: string };

/** O passo seguinte da entrada, para a tela. */
export type ResultadoDaEntrada =
  | { passo: 'entrou' }
  | { passo: 'codigo' }
  | { passo: 'cadastro'; tokenDoCadastro: string };

/** A chave do app autenticador para o cadastro (`ja`: a conta já tem o app). */
export type InicioDoCadastro =
  { ja: true } | { ja: false; secret: string; uri: string };

interface OrgAuthContextValue {
  user: OrgUser | null;
  isAuthenticated: boolean;
  carregando: boolean;
  login: (
    email: string,
    senha: string,
    codigo?: string,
  ) => Promise<ResultadoDaEntrada>;
  iniciarCadastro: (tokenDoCadastro: string) => Promise<InicioDoCadastro>;
  confirmarCadastro: (tokenDoCadastro: string, codigo: string) => Promise<void>;
  logout: () => void;
}

const OrgAuthContext = React.createContext<OrgAuthContextValue | undefined>(
  undefined,
);

/** O erro da API com a situação e a frase do servidor, para a tela decidir. */
export class ErroDaEntrada extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
  }
}

function erroDaEntrada(err: unknown, padrao: string): ErroDaEntrada {
  const r = (
    err as { response?: { status?: number; data?: { message?: unknown } } }
  )?.response;
  const status = r?.status ?? null;
  if (status === 429) {
    return new ErroDaEntrada(
      'Muitas tentativas a partir deste endereço. Espere um minuto e tente de novo.',
      429,
    );
  }
  const msg = r?.data?.message;
  return new ErroDaEntrada(
    typeof msg === 'string' && msg ? msg : padrao,
    status,
  );
}

/**
 * OrgAuthProvider — sessão do Console da Distribuição, TOTALMENTE separada da
 * sessão do cliente (token e contexto próprios). Boot em `GET /org/me`.
 */
export function OrgAuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setTokenState] = React.useState<string | null>(() =>
    getOrgToken(),
  );
  const [user, setUser] = React.useState<OrgUser | null>(null);
  const [carregando, setCarregando] = React.useState<boolean>(() =>
    Boolean(getOrgToken()),
  );

  React.useEffect(() => {
    if (!getOrgToken()) {
      setCarregando(false);
      return;
    }
    let cancelado = false;
    orgGet<OrgUser>('/org/me')
      .then((u) => {
        if (!cancelado) setUser(u);
      })
      .catch(() => {
        if (cancelado) return;
        clearOrgToken();
        setTokenState(null);
        setUser(null);
      })
      .finally(() => {
        if (!cancelado) setCarregando(false);
      });
    return () => {
      cancelado = true;
    };
  }, []);

  const abrirSessao = React.useCallback((data: OrgAuthResponse) => {
    persistOrgToken(data.access_token);
    setTokenState(data.access_token);
    setUser(data.user);
  }, []);

  const login = React.useCallback(
    async (
      email: string,
      senha: string,
      codigo?: string,
    ): Promise<ResultadoDaEntrada> => {
      let data: OrgEntradaResposta;
      try {
        data = await orgPost<OrgEntradaResposta>('/org/auth/login', {
          email,
          senha,
          ...(codigo ? { codigo } : {}),
        });
      } catch (err) {
        // No passo da senha, a frase genérica de sempre; no do código, a do servidor.
        const e = erroDaEntrada(err, 'E-mail ou senha inválidos');
        if (!codigo && e.status !== 429) {
          throw new ErroDaEntrada('E-mail ou senha inválidos', e.status);
        }
        throw e;
      }
      if ('cadastrarSegundoFator' in data) {
        return { passo: 'cadastro', tokenDoCadastro: data.tokenDoCadastro };
      }
      if ('mfaRequerido' in data) return { passo: 'codigo' };
      abrirSessao(data);
      return { passo: 'entrou' };
    },
    [abrirSessao],
  );

  const iniciarCadastro = React.useCallback(
    async (tokenDoCadastro: string): Promise<InicioDoCadastro> => {
      try {
        return await orgPostComToken<InicioDoCadastro>(
          '/org/auth/mfa/iniciar',
          tokenDoCadastro,
        );
      } catch (err) {
        throw erroDaEntrada(err, 'Não foi possível começar o cadastro do app.');
      }
    },
    [],
  );

  const confirmarCadastro = React.useCallback(
    async (tokenDoCadastro: string, codigo: string): Promise<void> => {
      let data: OrgAuthResponse;
      try {
        data = await orgPostComToken<OrgAuthResponse>(
          '/org/auth/mfa/confirmar',
          tokenDoCadastro,
          { codigo },
        );
      } catch (err) {
        throw erroDaEntrada(err, 'Não foi possível confirmar o código.');
      }
      abrirSessao(data);
    },
    [abrirSessao],
  );

  const logout = React.useCallback(() => {
    clearOrgToken();
    setTokenState(null);
    setUser(null);
  }, []);

  const value = React.useMemo<OrgAuthContextValue>(
    () => ({
      user,
      isAuthenticated: Boolean(token),
      carregando,
      login,
      iniciarCadastro,
      confirmarCadastro,
      logout,
    }),
    [
      token,
      user,
      carregando,
      login,
      iniciarCadastro,
      confirmarCadastro,
      logout,
    ],
  );

  return (
    <OrgAuthContext.Provider value={value}>{children}</OrgAuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useOrgAuth(): OrgAuthContextValue {
  const ctx = React.useContext(OrgAuthContext);
  if (!ctx) {
    throw new Error('useOrgAuth deve ser usado dentro de <OrgAuthProvider>.');
  }
  return ctx;
}

/** Protege as rotas do console: sem sessão org → /distribuicao/login. */
export function RequireOrgAuth({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, carregando } = useOrgAuth();
  const location = useLocation();

  if (carregando) {
    return (
      <div
        className="flex min-h-screen items-center justify-center bg-background"
        role="status"
        aria-live="polite"
      >
        <Loader2 className="size-6 animate-spin text-primary" aria-hidden />
        <span className="sr-only">Carregando sessão…</span>
      </div>
    );
  }
  if (!isAuthenticated) {
    return (
      <Navigate to="/distribuicao/login" state={{ from: location }} replace />
    );
  }
  return <>{children}</>;
}
