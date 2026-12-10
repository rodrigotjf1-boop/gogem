import * as React from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { mensagemDeErro } from '@/lib/publicacao';
import { useConcluirGraph, type VoltaDoGraph } from '@/lib/graph';

type Estado =
  | { fase: 'ligando' }
  | { fase: 'ligado'; volta: Extract<VoltaDoGraph, { ligada: true }> }
  | { fase: 'nao-ligou'; mensagem: string; continuaLigada: boolean | null }
  | { fase: 'erro'; mensagem: string };

/**
 * A volta do "Ligar o DMS Graph" (`/integracoes/graph/volta`, o endereço cadastrado no DMS ID). O
 * Graph manda o navegador para cá com o código, o `state` e o `iss`; a página repassa ao servidor
 * tal como veio (é ele que confere tudo e troca o código pela ligação) e tira o código da barra de
 * endereço. Dentro do `RequireAuth`: sem sessão, a pessoa entra e volta para cá com a busca.
 */
export default function VoltaDoGraphPage() {
  const concluir = useConcluirGraph();
  const [estado, setEstado] = React.useState<Estado>({ fase: 'ligando' });
  const feito = React.useRef(false);

  React.useEffect(() => {
    // Uma vez só: o código vale uma vez (o modo estrito do React roda o efeito duas vezes).
    if (feito.current) return;
    feito.current = true;
    const q = new URLSearchParams(window.location.search);
    const campo = (nome: string) => q.get(nome) ?? undefined;
    const volta = {
      code: campo('code'),
      state: campo('state'),
      iss: campo('iss'),
      error: campo('error'),
    };
    window.history.replaceState(null, '', window.location.pathname);
    concluir.mutateAsync(volta).then(
      (r) =>
        setEstado(
          r.ligada
            ? { fase: 'ligado', volta: r }
            : {
                fase: 'nao-ligou',
                mensagem: r.mensagem,
                continuaLigada: r.continuaLigada,
              },
        ),
      (e) => setEstado({ fase: 'erro', mensagem: mensagemDeErro(e) }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const titulo =
    estado.fase === 'ligando'
      ? 'Ligando ao DMS Graph…'
      : estado.fase === 'ligado'
        ? 'Pronto: DMS Graph ligado'
        : estado.fase === 'nao-ligou'
          ? 'Não ligou'
          : 'Não deu para concluir';

  return (
    <section className="mx-auto max-w-2xl space-y-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Integrações
        </p>
        <h1 className="text-2xl font-bold">DMS Graph</h1>
      </header>

      <Card>
        <CardContent className="space-y-4 p-5">
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
            {estado.fase === 'ligando' && (
              <Loader2 className="size-5 animate-spin text-primary" aria-hidden />
            )}
            {estado.fase === 'ligado' && (
              <CheckCircle2 className="size-5 text-success" aria-hidden />
            )}
            {(estado.fase === 'nao-ligou' || estado.fase === 'erro') && (
              <XCircle className="size-5 text-destructive" aria-hidden />
            )}
            {titulo}
          </h2>

          {estado.fase === 'ligando' && (
            <p className="text-sm" role="status">
              Conferindo a autorização e as permissões. Não feche esta página.
            </p>
          )}
          {estado.fase === 'ligado' && (
            <div className="max-w-prose space-y-2 text-sm leading-relaxed">
              <p>
                O GoGeM está ligado ao DMS Graph
                {estado.volta.contaNome ? (
                  <>
                    {' '}
                    pela conta <strong>{estado.volta.contaNome}</strong>
                  </>
                ) : null}
                . O &quot;Criar com IA&quot; do carrossel usa as franquias da
                empresa no DMS Graph.
              </p>
              <p className="text-muted-foreground">
                As permissões e as franquias do mês ficam no cartão do DMS
                Graph, em Integrações.
              </p>
            </div>
          )}
          {estado.fase === 'nao-ligou' && (
            <div className="max-w-prose space-y-2 text-sm leading-relaxed">
              <p>{estado.mensagem}</p>
              {estado.continuaLigada && (
                <p className="text-muted-foreground">
                  A ligação que já existia continua valendo.
                </p>
              )}
            </div>
          )}
          {estado.fase === 'erro' && (
            <p
              role="alert"
              className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {estado.mensagem}
            </p>
          )}
          {estado.fase !== 'ligando' && (
            <Button
              asChild
              variant={estado.fase === 'ligado' ? 'primary' : 'outline'}
            >
              <Link to="/integracoes">Ver a integração</Link>
            </Button>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
