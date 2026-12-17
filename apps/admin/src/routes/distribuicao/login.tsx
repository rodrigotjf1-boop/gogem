import * as React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ErroDaEntrada,
  type ResultadoDaEntrada,
  useOrgAuth,
} from '@/auth/org-auth-context';

const schema = z.object({
  email: z.string().email('Informe um e-mail válido'),
  senha: z.string().min(1, 'Informe a senha'),
});

type Campo = 'email' | 'senha' | 'codigo';

/**
 * Os passos da entrada (AG0, A22): a senha; o código do app autenticador; ou,
 * para quem ainda não tem o app, o cadastro dele (a chave aparece uma vez).
 */
type Passo = 'senha' | 'codigo' | 'cadastro';

const SEIS_NUMEROS = /^\d{6}$/;

/** A chave em grupos de 4 letras, para digitar no celular sem se perder. */
function emGrupos(chave: string): string {
  return chave.match(/.{1,4}/g)?.join(' ') ?? chave;
}

function mensagemDe(err: unknown, padrao: string): string {
  return err instanceof Error && err.message ? err.message : padrao;
}

function statusDe(err: unknown): number | null {
  return err instanceof ErroDaEntrada ? err.status : null;
}

/** Login do Console da Distribuição (organização/DMS). Sem cadastro público. */
export default function OrgLoginPage() {
  const { login, iniciarCadastro, confirmarCadastro } = useOrgAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const destino =
    (location.state as { from?: { pathname?: string } } | null)?.from
      ?.pathname ?? '/distribuicao';

  const [passo, setPasso] = React.useState<Passo>('senha');
  const [email, setEmail] = React.useState('');
  const [senha, setSenha] = React.useState('');
  const [codigo, setCodigo] = React.useState('');
  const [tokenDoCadastro, setTokenDoCadastro] = React.useState<string | null>(
    null,
  );
  const [chave, setChave] = React.useState<{
    secret: string;
    uri: string;
  } | null>(null);
  const [carregandoChave, setCarregandoChave] = React.useState(false);
  const [erros, setErros] = React.useState<Partial<Record<Campo, string>>>({});
  const [erroGeral, setErroGeral] = React.useState<string | null>(null);
  const [aviso, setAviso] = React.useState<string | null>(null);
  const [enviando, setEnviando] = React.useState(false);

  /** Volta ao começo, sem guardar a senha nem o código digitados. */
  function voltarParaSenha(mensagem: string | null = null) {
    setPasso('senha');
    setSenha('');
    setCodigo('');
    setTokenDoCadastro(null);
    setChave(null);
    setErros({});
    setAviso(null);
    setErroGeral(mensagem);
  }

  async function comecarCadastro(token: string) {
    setCarregandoChave(true);
    setErroGeral(null);
    try {
      const r = await iniciarCadastro(token);
      if (r.ja) {
        // A conta já tem o app (cadastrado em outra aba): pede o código dele.
        setTokenDoCadastro(null);
        setPasso('codigo');
        setAviso(
          'Sua conta já tem o app autenticador: digite o código que ele mostra.',
        );
        return;
      }
      setChave({ secret: r.secret, uri: r.uri });
    } catch (err) {
      if (statusDe(err) === 401) {
        voltarParaSenha(
          'O tempo para cadastrar o app acabou: entre de novo com a senha.',
        );
        return;
      }
      setErroGeral(mensagemDe(err, 'Não foi possível começar o cadastro.'));
    } finally {
      setCarregandoChave(false);
    }
  }

  async function seguir(r: ResultadoDaEntrada) {
    if (r.passo === 'entrou') {
      navigate(destino, { replace: true });
      return;
    }
    setCodigo('');
    setErros({});
    if (r.passo === 'codigo') {
      setPasso('codigo');
      return;
    }
    setTokenDoCadastro(r.tokenDoCadastro);
    setPasso('cadastro');
    await comecarCadastro(r.tokenDoCadastro);
  }

  async function enviarSenha(e: React.FormEvent) {
    e.preventDefault();
    setErroGeral(null);
    setAviso(null);
    const parsed = schema.safeParse({ email, senha });
    if (!parsed.success) {
      const f = parsed.error.flatten().fieldErrors;
      setErros({ email: f.email?.[0], senha: f.senha?.[0] });
      return;
    }
    setErros({});
    setEnviando(true);
    try {
      await seguir(await login(parsed.data.email, parsed.data.senha));
    } catch (err) {
      setErroGeral(mensagemDe(err, 'E-mail ou senha inválidos'));
    } finally {
      setEnviando(false);
    }
  }

  /** O código digitado, sem espaços; `null` (com o aviso no campo) se não tem 6 números. */
  function codigoDigitado(): string | null {
    const limpo = codigo.replace(/\s/g, '');
    if (!SEIS_NUMEROS.test(limpo)) {
      setErros({ codigo: 'O código tem 6 números.' });
      return null;
    }
    setErros({});
    return limpo;
  }

  async function enviarCodigo(e: React.FormEvent) {
    e.preventDefault();
    setErroGeral(null);
    const cod = codigoDigitado();
    if (!cod) return;
    setEnviando(true);
    try {
      const r = await login(email.trim(), senha, cod);
      if (r.passo === 'codigo') {
        setErroGeral('Digite o código de 6 números do app autenticador.');
        return;
      }
      setAviso(null);
      await seguir(r);
    } catch (err) {
      setCodigo('');
      setErroGeral(mensagemDe(err, 'Código de verificação inválido.'));
    } finally {
      setEnviando(false);
    }
  }

  async function enviarCadastro(e: React.FormEvent) {
    e.preventDefault();
    setErroGeral(null);
    if (!tokenDoCadastro) return;
    const cod = codigoDigitado();
    if (!cod) return;
    setEnviando(true);
    try {
      await confirmarCadastro(tokenDoCadastro, cod);
      navigate(destino, { replace: true });
    } catch (err) {
      const status = statusDe(err);
      if (status === 401) {
        voltarParaSenha(
          'O tempo para cadastrar o app acabou: entre de novo com a senha.',
        );
      } else if (status === 409) {
        voltarParaSenha(mensagemDe(err, 'Entre de novo com a senha.'));
      } else {
        setCodigo('');
        setErroGeral(mensagemDe(err, 'Não foi possível confirmar o código.'));
      }
    } finally {
      setEnviando(false);
    }
  }

  const descricao =
    passo === 'senha'
      ? 'Acesso restrito · organização DMS'
      : passo === 'codigo'
        ? 'Digite o código de 6 números do app autenticador.'
        : 'Cadastre o app autenticador: o console pede, além da senha, o código dele.';

  const alerta = erroGeral && (
    <p
      role="alert"
      className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      {erroGeral}
    </p>
  );

  const campoDoCodigo = (
    <div className="space-y-2">
      <Label htmlFor="org-codigo">Código do app autenticador</Label>
      <Input
        id="org-codigo"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={7}
        placeholder="000000"
        autoFocus
        value={codigo}
        onChange={(e) => setCodigo(e.target.value)}
        disabled={enviando}
        aria-invalid={Boolean(erros.codigo)}
        aria-describedby={erros.codigo ? 'org-codigo-erro' : undefined}
      />
      {erros.codigo && (
        <p id="org-codigo-erro" className="text-xs text-destructive">
          {erros.codigo}
        </p>
      )}
    </div>
  );

  const botaoVoltar = (
    <Button
      type="button"
      variant="ghost"
      className="w-full"
      disabled={enviando}
      onClick={() => voltarParaSenha()}
    >
      Voltar
    </Button>
  );

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="items-center text-center">
          <CardTitle className="pt-2">Console da Distribuição</CardTitle>
          <CardDescription>{descricao}</CardDescription>
        </CardHeader>
        <CardContent>
          {passo === 'senha' && (
            <form className="space-y-4" onSubmit={enviarSenha} noValidate>
              <div className="space-y-2">
                <Label htmlFor="org-email">E-mail</Label>
                <Input
                  id="org-email"
                  type="email"
                  autoComplete="username"
                  placeholder="voce@dms.com.br"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={enviando}
                  aria-invalid={Boolean(erros.email)}
                  aria-describedby={erros.email ? 'org-email-erro' : undefined}
                />
                {erros.email && (
                  <p id="org-email-erro" className="text-xs text-destructive">
                    {erros.email}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="org-senha">Senha</Label>
                <Input
                  id="org-senha"
                  type="password"
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={senha}
                  onChange={(e) => setSenha(e.target.value)}
                  disabled={enviando}
                  aria-invalid={Boolean(erros.senha)}
                  aria-describedby={erros.senha ? 'org-senha-erro' : undefined}
                />
                {erros.senha && (
                  <p id="org-senha-erro" className="text-xs text-destructive">
                    {erros.senha}
                  </p>
                )}
              </div>

              {alerta}

              <Button
                type="submit"
                variant="primary"
                className="w-full"
                disabled={enviando}
              >
                {enviando && <Loader2 className="animate-spin" aria-hidden />}
                Entrar
              </Button>
            </form>
          )}

          {passo === 'codigo' && (
            <form className="space-y-4" onSubmit={enviarCodigo} noValidate>
              {aviso && (
                <p className="rounded-md bg-muted px-3 py-2 text-sm">{aviso}</p>
              )}
              {campoDoCodigo}
              {alerta}
              <Button
                type="submit"
                variant="primary"
                className="w-full"
                disabled={enviando}
              >
                {enviando && <Loader2 className="animate-spin" aria-hidden />}
                Entrar
              </Button>
              {botaoVoltar}
            </form>
          )}

          {passo === 'cadastro' && (
            <form className="space-y-4" onSubmit={enviarCadastro} noValidate>
              {carregandoChave && (
                <p
                  role="status"
                  className="flex items-center gap-2 text-sm text-muted-foreground"
                >
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                  Gerando a chave do app…
                </p>
              )}
              {chave && (
                <>
                  <ol className="list-decimal space-y-2 pl-5 text-sm">
                    <li>
                      No celular, abra um app autenticador (Google
                      Authenticator, Microsoft Authenticator ou outro) e escolha
                      adicionar uma conta pela chave de configuração.
                    </li>
                    <li>
                      Digite a chave abaixo. Conta: o seu e-mail; tipo: baseada
                      no tempo.
                    </li>
                    <li>
                      Digite aqui o código de 6 números que o app mostrar.
                    </li>
                  </ol>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">
                      Chave do app
                    </p>
                    <p
                      data-testid="org-chave"
                      className="select-all break-all rounded-md bg-muted px-3 py-2 text-center font-mono text-base tracking-wide"
                    >
                      {emGrupos(chave.secret)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Abriu o console no próprio celular?{' '}
                      <a
                        href={chave.uri}
                        className="text-primary underline-offset-4 hover:underline"
                      >
                        Adicionar no app autenticador
                      </a>
                    </p>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    A chave aparece só agora. Se trocar ou perder o celular,
                    peça a quem administra o console para zerar o app da sua
                    conta.
                  </p>
                  {campoDoCodigo}
                </>
              )}
              {alerta}
              {chave ? (
                <Button
                  type="submit"
                  variant="primary"
                  className="w-full"
                  disabled={enviando}
                >
                  {enviando && <Loader2 className="animate-spin" aria-hidden />}
                  Confirmar e entrar
                </Button>
              ) : (
                !carregandoChave &&
                tokenDoCadastro && (
                  <Button
                    type="button"
                    variant="primary"
                    className="w-full"
                    onClick={() => void comecarCadastro(tokenDoCadastro)}
                  >
                    Tentar de novo
                  </Button>
                )
              )}
              {botaoVoltar}
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
