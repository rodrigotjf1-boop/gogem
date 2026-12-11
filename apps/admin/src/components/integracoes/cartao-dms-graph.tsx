import * as React from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { mensagemDeErro } from '@/lib/publicacao';
import {
  digitosDoCnpj,
  enderecoDoGraph,
  mascaraDoCnpj,
  useDesligarGraph,
  useInformarCnpj,
  useLigarGraph,
  useSituacaoDoGraph,
  type Franquia,
  type RecursoDoGraph,
  type SituacaoDoGraph,
} from '@/lib/graph';

/**
 * O cartão "DMS Graph" de Integrações (G1 do "Criar com IA" do carrossel; protótipo
 * `docs/graph-carrossel/prototipo.html`, aba Integrações). O presidente liga a empresa ao Graph
 * pelo DMS ID — ninguém copia token —, e o cartão mostra quem ligou, o que o Graph liberou e as
 * franquias do mês (imagens e segundos de vídeo pela IA). Só aparece quando a distribuição ligou o
 * Graph neste servidor.
 */
export function CartaoDmsGraph() {
  const { data, isError, error, refetch, isFetching } = useSituacaoDoGraph();
  const status = (error as { response?: { status?: number } } | null)?.response
    ?.status;

  if (isError) {
    // Quem não vê Integrações do Graph (403) não vê o cartão; outra falha diz que não leu.
    if (status === 403) return null;
    return (
      <Card>
        <CardContent className="space-y-3 p-5">
          <p className="font-display font-semibold">DMS Graph</p>
          <p role="alert" className="text-sm text-destructive">
            Não deu para ler a situação do DMS Graph agora.
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            Tentar de novo
          </Button>
        </CardContent>
      </Card>
    );
  }
  if (!data?.disponivel) return null;
  return <CartaoLido s={data} />;
}

type Estado = 'nao' | 'desligado' | 'falta' | 'ligado';

function estadoDe(s: SituacaoDoGraph, faltam: RecursoDoGraph[]): Estado {
  if (!s.ligacao) return s.desligadaPeloGraphEm ? 'desligado' : 'nao';
  return faltam.length ? 'falta' : 'ligado';
}

/** As permissões que a ligação tem agora: o que o Graph disse, senão o que a troca devolveu. */
function permissoesQueTem(s: SituacaoDoGraph): Set<string> {
  if (s.capacidades?.lida)
    return new Set(
      s.capacidades.permissoes.filter((p) => p.concedida).map((p) => p.id),
    );
  return new Set(s.ligacao?.permissoes ?? []);
}

/** As opcionais que faltam e que dá para pedir (o Graph já oferece, ou não se sabe). */
function opcionaisQueFaltam(s: SituacaoDoGraph): RecursoDoGraph[] {
  if (!s.ligacao) return [];
  const tem = permissoesQueTem(s);
  const oferecida = (id: string) =>
    !s.capacidades?.lida ||
    s.capacidades.permissoes.some((p) => p.id === id && p.disponivel);
  return s.recursos.filter(
    (r) => !r.necessaria && !tem.has(r.id) && oferecida(r.id),
  );
}

const FUSO = 'America/Sao_Paulo';

function quando(iso: string): string {
  const d = new Date(iso);
  const dia = d.toLocaleDateString('pt-BR', { timeZone: FUSO });
  const hora = d.toLocaleTimeString('pt-BR', {
    timeZone: FUSO,
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${dia} às ${hora}`;
}

function listaDeNomes(recursos: RecursoDoGraph[]): string {
  return recursos.map((r) => r.nome).join(' · ');
}

function CartaoLido({ s }: { s: SituacaoDoGraph }) {
  const faltam = opcionaisQueFaltam(s);
  const estado = estadoDe(s, faltam);
  const [janela, setJanela] = React.useState(false);
  const [confirmar, setConfirmar] = React.useState(false);
  const [msg, setMsg] = React.useState<string | null>(null);
  const desligar = useDesligarGraph();
  const tem = permissoesQueTem(s);

  const selo =
    estado === 'ligado' ? (
      <Badge variant="success">Ligado</Badge>
    ) : estado === 'falta' ? (
      <Badge className="bg-primary/15 text-primary">Falta permissão</Badge>
    ) : estado === 'desligado' ? (
      <Badge className="bg-destructive/15 text-destructive">
        Desligado no DMS Graph
      </Badge>
    ) : (
      <Badge variant="muted">Não ligado</Badge>
    );

  const rotuloDaAcao =
    estado === 'falta'
      ? 'Pedir a permissão'
      : estado === 'desligado'
        ? 'Ligar de novo'
        : 'Ligar o DMS Graph';

  return (
    <Card className="flex flex-col">
      <CardContent className="flex flex-1 flex-col gap-3 p-5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex size-10 items-center justify-center rounded-lg bg-secondary text-primary">
            <Sparkles className="size-5" aria-hidden />
          </div>
          {selo}
        </div>
        <p className="font-display font-semibold">DMS Graph</p>

        {(estado === 'nao' || estado === 'desligado') && (
          <div className="space-y-2 text-sm">
            {estado === 'desligado' && s.desligadaPeloGraphEm ? (
              <p>
                A ligação foi desfeita do lado do DMS Graph em{' '}
                {quando(s.desligadaPeloGraphEm)}. O &quot;Criar com IA&quot;
                não cria até ligar de novo. O que já está no carrossel continua
                nos totens.
              </p>
            ) : (
              <>
                <p>
                  Crie imagens e vídeos para a tela de descanso com IA, a
                  partir das fotos do catálogo. Usa as franquias da empresa no
                  DMS Graph — as mesmas do Regem e do Liame.
                </p>
                <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                  <li>
                    Cada imagem conta 1 na franquia de imagens (cerca de R$
                    0,30); o vídeo pela IA conta os segundos na franquia de
                    vídeo (cerca de R$ 2,50 por 6 s).
                  </li>
                  <li>Nada é criado sem alguém pedir.</li>
                </ul>
              </>
            )}
          </div>
        )}

        {s.ligacao && (
          <div className="space-y-3 text-sm">
            {estado === 'falta' && (
              <p>
                Ligado, mas sem a permissão de{' '}
                <strong>{faltam.map((r) => r.nome.toLowerCase()).join(' e ')}</strong>
                : o que depende dela fica desligado no &quot;Criar com IA&quot;.
                O resto continua.
              </p>
            )}
            <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">Ligado por</dt>
              <dd className="min-w-0 break-words">
                {s.ligacao.por ?? 'o presidente'}, em {quando(s.ligacao.desde)}
              </dd>
              {s.ligacao.contaNome && (
                <>
                  <dt className="text-muted-foreground">Conta no Graph</dt>
                  <dd className="min-w-0 break-words">{s.ligacao.contaNome}</dd>
                </>
              )}
              <dt className="text-muted-foreground">
                {estado === 'falta' ? 'Tem' : 'Permissões'}
              </dt>
              <dd className="min-w-0 break-words">
                {listaDeNomes(s.recursos.filter((r) => tem.has(r.id))) || '—'}
              </dd>
              {estado === 'falta' && (
                <>
                  <dt className="text-muted-foreground">Falta</dt>
                  <dd className="min-w-0 break-words">{listaDeNomes(faltam)}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Última criação</dt>
              <dd className="min-w-0 break-words">
                {s.ligacao.ultimoUso ? quando(s.ligacao.ultimoUso) : 'nenhuma ainda'}
              </dd>
            </dl>

            {s.capacidades && !s.capacidades.lida && (
              <p role="status" className="text-muted-foreground">
                {s.capacidades.mensagem}
              </p>
            )}
            {s.capacidades?.lida && (
              <div className="space-y-3">
                <Medidor
                  rotulo="imagens, renova no dia 1º"
                  unidade="imagens"
                  franquia={s.capacidades.franquias.imagem}
                />
                <Medidor
                  rotulo="vídeo pela IA, em segundos"
                  unidade="segundos"
                  franquia={s.capacidades.franquias.video}
                />
              </div>
            )}
          </div>
        )}

        <div className="mt-auto flex flex-wrap items-center gap-2">
          {estado !== 'ligado' && (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setMsg(null);
                setJanela(true);
              }}
              disabled={!s.podeLigar || janela}
              aria-expanded={janela}
            >
              {rotuloDaAcao}
            </Button>
          )}
          {s.ligacao && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setConfirmar(true)}
              disabled={!s.podeLigar}
            >
              Desligar
            </Button>
          )}
        </div>
        {!s.podeLigar && (
          <p className="text-xs text-muted-foreground">
            Só o presidente liga, desliga e pede permissão.
          </p>
        )}
        {msg && (
          <p role="status" className="text-xs text-muted-foreground">
            {msg}
          </p>
        )}

        {janela && s.podeLigar && (
          <JanelaDeLigar
            s={s}
            pedir={estado === 'falta' ? faltam : null}
            onCancelar={() => setJanela(false)}
          />
        )}
      </CardContent>

      <ConfirmDialog
        aberto={confirmar}
        titulo="Desligar o DMS Graph?"
        descricao='O "Criar com IA" para de criar no carrossel. O que já está no carrossel continua nos totens. Para voltar, o presidente liga de novo.'
        rotuloConfirmar="Desligar"
        onConfirmar={async () => {
          await desligar.mutateAsync();
          setMsg('DMS Graph desligado.');
        }}
        onFechar={() => setConfirmar(false)}
      />
    </Card>
  );
}

function Medidor({
  rotulo,
  unidade,
  franquia,
}: {
  rotulo: string;
  unidade: string;
  franquia: Franquia | null;
}) {
  const id = React.useId();
  if (!franquia) {
    return (
      <p className="text-xs text-muted-foreground">
        {rotulo}: o DMS Graph não informou a franquia.
      </p>
    );
  }
  const { usados, total } = franquia;
  const cheia = usados >= total;
  const largura = total > 0 ? Math.min(100, Math.round((usados / total) * 100)) : 100;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
        <span id={id}>
          <strong>
            {usados} de {total}
          </strong>{' '}
          {unidade} neste mês
        </span>
        <span className="text-muted-foreground">{rotulo}</span>
      </div>
      <div
        role="progressbar"
        aria-labelledby={id}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(usados, total)}
        className="h-2 w-full overflow-hidden rounded-full bg-secondary"
      >
        <div
          className={`h-full rounded-full ${cheia ? 'bg-destructive' : 'bg-primary'}`}
          style={{ width: `${largura}%` }}
        />
      </div>
    </div>
  );
}

function JanelaDeLigar({
  s,
  pedir,
  onCancelar,
}: {
  s: SituacaoDoGraph;
  /** "Pedir a permissão": só as opcionais que faltam. Null = ligar do zero. */
  pedir: RecursoDoGraph[] | null;
  onCancelar: () => void;
}) {
  const ligar = useLigarGraph();
  const informar = useInformarCnpj();
  const [cnpj, setCnpj] = React.useState('');
  const [indo, setIndo] = React.useState(false);
  const [erro, setErro] = React.useState<string | null>(null);
  const tituloId = React.useId();
  const cnpjId = React.useId();
  const precisaCnpj = !s.empresaTemCnpj;
  const lista = pedir ?? s.recursos;

  async function onContinuar() {
    setErro(null);
    try {
      if (precisaCnpj) {
        if (digitosDoCnpj(cnpj).length !== 14) {
          setErro('Digite os 14 números do CNPJ da empresa.');
          return;
        }
        await informar.mutateAsync(digitosDoCnpj(cnpj));
      }
      const { url } = await ligar.mutateAsync(
        pedir ? pedir.map((r) => r.id) : undefined,
      );
      if (!enderecoDoGraph(url)) {
        setErro(
          'O endereço do DMS Graph veio errado. Tente de novo; se repetir, fale com o suporte do GoGeM.',
        );
        return;
      }
      setIndo(true);
      window.location.assign(url);
    } catch (e) {
      setIndo(false);
      setErro(mensagemDeErro(e));
    }
  }

  const ocupado = ligar.isPending || informar.isPending || indo;

  return (
    <div
      role="group"
      aria-labelledby={tituloId}
      className="space-y-3 rounded-md border border-primary/60 p-4 text-sm"
    >
      <p id={tituloId} className="font-display font-semibold">
        {pedir ? 'Pedir a permissão ao DMS Graph' : 'Ligar o DMS Graph ao GoGeM'}
      </p>
      <p>
        Você entra com o seu DMS ID e autoriza. O GoGeM{' '}
        {pedir ? 'pede mais:' : 'pede:'}
      </p>
      <ul className="list-disc space-y-1 pl-5">
        {lista.map((r) => (
          <li key={r.id}>
            <strong>{r.nome}</strong> — {r.frase.charAt(0).toLowerCase()}
            {r.frase.slice(1)}
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">
        Vale para a empresa inteira. As franquias são as da empresa no DMS
        Graph, as mesmas do Regem e do Liame. Só o presidente liga.
      </p>

      {precisaCnpj && (
        <div className="space-y-1">
          <Label htmlFor={cnpjId}>CNPJ da empresa</Label>
          <Input
            id={cnpjId}
            inputMode="numeric"
            autoComplete="off"
            placeholder="00.000.000/0000-00"
            value={mascaraDoCnpj(cnpj)}
            onChange={(e) => setCnpj(digitosDoCnpj(e.target.value))}
            disabled={ocupado}
            aria-describedby={`${cnpjId}-ajuda`}
          />
          <p id={`${cnpjId}-ajuda`} className="text-xs text-muted-foreground">
            Informado uma vez: é por ele que a conta da empresa no DMS Graph
            nasce e é achada.
          </p>
        </div>
      )}

      {erro && (
        <p
          role="alert"
          className="rounded-md bg-destructive/10 px-3 py-2 text-destructive"
        >
          {erro}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancelar} disabled={ocupado}>
          Cancelar
        </Button>
        <Button variant="primary" size="sm" onClick={onContinuar} disabled={ocupado}>
          {ocupado && <Loader2 className="animate-spin" aria-hidden />}
          {indo ? 'Indo para o DMS Graph…' : 'Continuar no DMS Graph'}
        </Button>
      </div>
    </div>
  );
}
