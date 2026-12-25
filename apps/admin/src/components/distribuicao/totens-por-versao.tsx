import { Loader2 } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { estaOnline } from '@/lib/frota';
import { mensagemDeErro } from '@/lib/publicacao';
import {
  useTotens,
  type KioskRelease,
  type TotemNaVersao,
} from '@/lib/org-releases';

const COMO_ATUALIZA: Record<string, string> = {
  silencioso: 'atualiza sozinho',
  confirmacao: 'pede um toque em Instalar',
  sem_permissao: 'falta liberar a instalação no Android',
  play: 'pela Google Play',
};

/** "0.6.14+45" → versão e código. */
function versaoDe(t: TotemNaVersao) {
  const [nome, code] = (t.appVersao ?? '').split('+');
  return { nome, code: Number(code) || null };
}

/** O que falta para a versão nova entrar neste totem. `null` = nada a dizer. */
function andamento(t: TotemNaVersao): string | null {
  switch (t.situacao) {
    case 'disponivel':
      return 'vai baixar quando estiver livre';
    case 'baixando':
      return 'baixando';
    case 'pronta':
      return `baixada: ${t.detalhe ?? 'espera o totem ficar livre'}`;
    case 'instalando':
      return 'instalando';
    case 'falhou':
      return `não entrou: ${t.detalhe ?? 'sem o motivo'}`;
    default:
      return null;
  }
}

/** A versão de cada totem, de todas as lojas, e o que falta para a que está no ar. */
export function TotensPorVersao({ noAr }: { noAr?: KioskRelease }) {
  const totens = useTotens();
  return (
    <div className="space-y-3">
      <div>
        <h2 className="font-display text-lg font-semibold">
          Versão de cada totem
        </h2>
        <p className="text-sm text-muted-foreground">
          Atualiza sozinho a cada 30 segundos. Para o totem parar de pedir o
          toque, siga o tutorial <code>docs/instalacao-totem.md</code>.
        </p>
      </div>
      <Card>
        <CardContent className="p-5">
          {totens.isLoading ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : totens.isError ? (
            <p className="text-xs text-destructive">
              {mensagemDeErro(totens.error)}
            </p>
          ) : !totens.data?.length ? (
            <p className="text-xs text-muted-foreground">
              Nenhum totem pareado.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {totens.data.map((t) => (
                <LinhaDoTotem key={t.id} t={t} noAr={noAr} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function LinhaDoTotem({ t, noAr }: { t: TotemNaVersao; noAr?: KioskRelease }) {
  const { nome, code } = versaoDe(t);
  const falta = !!noAr && code !== null && code < noAr.versionCode;
  const como = t.modo
    ? (COMO_ATUALIZA[t.modo] ?? t.modo)
    : 'app antigo: pede um toque em Instalar';
  const passo = falta ? andamento(t) : null;
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2 text-sm first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="font-medium">
          {t.nome}{' '}
          <span className="font-normal text-muted-foreground">· {t.loja}</span>
        </p>
        <p className="text-xs text-muted-foreground">
          {como}
          {!estaOnline(t.ultimoSinal) &&
            ` · ${
              t.ultimoSinal
                ? `desligado desde ${new Date(t.ultimoSinal).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`
                : 'nunca ligou'
            }`}
        </p>
        {passo && (
          <p
            className={
              t.situacao === 'falhou'
                ? 'text-xs text-destructive'
                : 'text-xs text-muted-foreground'
            }
          >
            {passo}
          </p>
        )}
      </div>
      <p className="flex items-center gap-2">
        <span className="font-mono">{nome || 'sem versão'}</span>
        {falta && (
          <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-xs text-amber-600">
            falta a {noAr.versionName}
          </span>
        )}
      </p>
    </li>
  );
}
