import * as React from 'react';
import { AlertCircle, Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { DescansoMidia } from '@/lib/aparencia';
import {
  estaNoCarrossel,
  imagemDaCriacao,
  temaDe,
  type CriacaoNaTela,
  type Legenda,
} from '@/lib/criar-com-ia';
import { cn } from '@/lib/utils';
import { hora } from './estado';

/** A frase do que está em andamento no DMS Graph, pelo tipo do que está sendo feito. */
export const CRIANDO = {
  imagem:
    'O DMS Graph está criando. Pode levar alguns segundos — se fechar a gaveta, aparece aqui quando ficar pronto.',
  gif: 'O DMS Graph está criando o movimento. Pode fechar a gaveta: ele aparece aqui quando ficar pronto.',
  videoIa:
    'O DMS Graph está criando o vídeo. No teste, um vídeo de 3 s ficou pronto em 25 s. Pode fechar a gaveta: ele aparece aqui quando ficar pronto.',
  videoDaLoja:
    'O DMS Graph está ajustando o vídeo. Pode fechar a gaveta: ele aparece aqui quando ficar pronto.',
} as const;

const fraseDe = (c: CriacaoNaTela): string =>
  c.tipo === 'video'
    ? c.contaNaFranquia
      ? CRIANDO.videoIa
      : CRIANDO.videoDaLoja
    : c.tipo === 'gif'
      ? CRIANDO.gif
      : CRIANDO.imagem;

const nomeDe = (c: CriacaoNaTela): string =>
  c.tipo === 'video'
    ? `${c.contaNaFranquia ? 'Vídeo pela IA' : 'Vídeo da loja'}${c.duracaoSegundos ? `, ${segundos(c.duracaoSegundos)}` : ''}`
    : c.tipo === 'gif'
      ? 'Movimento simples (GIF, 3 s)'
      : 'Imagem';

const segundos = (s: number) =>
  `${s.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s`;

/**
 * "Criadas com IA" na gaveta: as criações dos últimos 7 dias (as não descartadas), a escolhida em
 * prévia no tema do totem com a legenda, e "Usar no carrossel" / "Descartar". "Usada" é a que está
 * no carrossel desta tela (salvo ou não). O vídeo aparece pela capa; o que ainda roda no DMS Graph,
 * com a roda; o que não terminou, com o motivo e "Tirar da lista".
 */
export function Criadas({
  criacoes,
  mensagemCriando,
  atual,
  onEscolher,
  tema,
  legenda,
  midias,
  onUsar,
  onDescartar,
}: {
  criacoes: CriacaoNaTela[];
  /** O pedido que esta tela acabou de mandar e ainda não voltou (null = nenhum). */
  mensagemCriando: string | null;
  atual: CriacaoNaTela | null;
  onEscolher: (id: string) => void;
  tema: string;
  legenda: Legenda;
  midias: DescansoMidia[];
  onUsar: (c: CriacaoNaTela) => void;
  onDescartar: (c: CriacaoNaTela) => void;
}) {
  const visiveis = criacoes.filter(
    (c) =>
      (c.situacao === 'feita' && !!imagemDaCriacao(c)) ||
      c.situacao === 'falhou',
  );
  const noGraph = criacoes.filter((c) => c.situacao === 'criando');
  const frase =
    mensagemCriando ?? (noGraph.length ? fraseDe(noGraph[0]) : null);
  if (!visiveis.length && !frase) return null;
  const t = temaDe(tema);
  const usada = (c: CriacaoNaTela) => estaNoCarrossel(c, midias);
  const cheio = tema === 'vitrine' && midias.length >= 6;
  const rodas = Math.max(noGraph.length, mensagemCriando ? 1 : 0);

  return (
    <section className="space-y-3" aria-labelledby="cria-h">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id="cria-h" className="font-display font-semibold">
          Criadas com IA
        </h3>
        <span className="text-xs text-muted-foreground">
          as não usadas ficam aqui por 7 dias
        </span>
      </div>
      {frase && (
        <p role="status" className="text-sm">
          {frase}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: rodas }, (_, i) => (
          <span
            key={`roda-${i}`}
            aria-hidden
            className="flex h-20 w-12 items-center justify-center rounded-md border border-dashed border-input"
          >
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </span>
        ))}
        {visiveis.map((c) => {
          const naLista = usada(c);
          const img = imagemDaCriacao(c);
          const falhou = c.situacao === 'falhou';
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => onEscolher(c.id)}
              aria-pressed={atual?.id === c.id}
              aria-label={`${falhou ? 'Vídeo que não ficou pronto' : nomeDe(c)}, de ${hora(c.criadaEm)}${naLista ? ', já no carrossel' : ''}`}
              className={cn(
                'relative overflow-hidden rounded-md border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                falhou ? 'border-destructive' : 'border-border',
                c.formato === '1:1' ? 'size-20' : 'h-20 w-12',
                atual?.id === c.id && 'ring-2 ring-primary',
              )}
            >
              {falhou || !img ? (
                <span className="flex size-full items-center justify-center bg-destructive/10">
                  <AlertCircle
                    className="size-5 text-destructive"
                    aria-hidden
                  />
                </span>
              ) : (
                <img
                  src={img}
                  alt=""
                  className="size-full object-cover"
                  loading="lazy"
                />
              )}
              {!falhou && c.tipo !== 'imagem' && (
                <span className="absolute bottom-0.5 left-0.5 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">
                  {c.tipo === 'gif'
                    ? 'GIF'
                    : c.duracaoSegundos
                      ? segundos(c.duracaoSegundos)
                      : 'Vídeo'}
                </span>
              )}
              {naLista && (
                <span className="absolute right-0.5 top-0.5 rounded-full bg-success p-0.5 text-success-foreground">
                  <Check className="size-3" aria-hidden />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {atual?.situacao === 'falhou' && (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm"
        >
          <p className="font-semibold">
            {atual.contaNaFranquia
              ? 'O vídeo pela IA não ficou pronto.'
              : 'O vídeo da loja não ficou pronto.'}
          </p>
          <p>{atual.motivo ?? 'O DMS Graph não terminou este vídeo.'}</p>
          {atual.contaNaFranquia && (
            <p className="text-xs text-muted-foreground">
              Com falha, não conta na franquia de vídeo.
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => onDescartar(atual)}
          >
            Tirar da lista
          </Button>
        </div>
      )}

      {atual?.situacao === 'feita' && imagemDaCriacao(atual) && (
        <div className="flex flex-col gap-4 rounded-lg border border-border p-3 sm:flex-row">
          <PreviaNoTotem
            url={imagemDaCriacao(atual) as string}
            video={atual.tipo === 'video' ? atual.url : null}
            formato={t.formato}
            legenda={legenda}
            vitrine={tema === 'vitrine'}
          />
          <div className="min-w-0 flex-1 space-y-2 text-sm">
            <p className="font-semibold">{nomeDe(atual)}</p>
            <p className="text-muted-foreground">
              Assim fica no totem, no tema {t.nome}, com a legenda abaixo.
            </p>
            {atual.tipo === 'video' && (
              <p className="text-xs text-muted-foreground">
                No totem com o app antigo, ou fraco, aparece a capa (o primeiro
                quadro). O vídeo toca sem som, até o fim, e passa para a
                próxima mídia.
              </p>
            )}
            {atual.formato && atual.formato !== t.formato && (
              <p className="text-amber-300">{avisoDeCorte(atual, t.nome)}</p>
            )}
            {usada(atual) ? (
              <p className="flex items-center gap-1 text-success">
                <Check className="size-4" aria-hidden /> Já está no carrossel.
              </p>
            ) : cheio ? (
              <p className="text-amber-300">
                O Vitrine mostra até 6 mídias. Tire uma do carrossel para usar
                esta.
              </p>
            ) : (
              <Button
                type="button"
                variant="primary"
                onClick={() => onUsar(atual)}
              >
                Usar no carrossel
              </Button>
            )}
            {!usada(atual) && (
              <Button
                type="button"
                variant="outline"
                className="ml-0 sm:ml-2"
                onClick={() => onDescartar(atual)}
              >
                Descartar
              </Button>
            )}
            {atual.pedido && (
              <details className="text-xs">
                <summary className="cursor-pointer text-muted-foreground">
                  Pedido enviado
                </summary>
                <p className="mt-1 whitespace-pre-wrap break-words">
                  {atual.pedido}
                </p>
              </details>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** O navegador pede menos movimento: a prévia do vídeo não toca sozinha (mostra os controles). */
function useMenosMovimento(): boolean {
  const [menos, setMenos] = React.useState(false);
  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function')
      return;
    const q = window.matchMedia('(prefers-reduced-motion: reduce)');
    setMenos(q.matches);
    const mudou = () => setMenos(q.matches);
    q.addEventListener?.('change', mudou);
    return () => q.removeEventListener?.('change', mudou);
  }, []);
  return menos;
}

/**
 * A mídia como o totem mostra: o formato do tema, a imagem cobrindo e a legenda por cima, embaixo.
 * O vídeo toca sem som por cima da capa (a capa é o que o totem antigo mostra).
 */
export function PreviaNoTotem({
  url,
  video,
  formato,
  legenda,
  vitrine,
}: {
  url: string;
  video?: string | null;
  formato: string;
  legenda: Legenda;
  vitrine: boolean;
}) {
  const menos = useMenosMovimento();
  return (
    <div
      className={cn(
        'relative shrink-0 self-center overflow-hidden rounded-lg bg-black',
        formato === '1:1' ? 'size-44' : 'h-64 w-36',
      )}
    >
      {video ? (
        <video
          key={video}
          src={video}
          poster={url}
          muted
          loop
          playsInline
          autoPlay={!menos}
          controls={menos}
          aria-label="Prévia do vídeo"
          className="size-full object-cover"
        />
      ) : (
        <img src={url} alt="" className="size-full object-cover" />
      )}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 space-y-0.5 bg-gradient-to-t from-black/85 to-transparent p-2 pt-8 text-white">
        {legenda.kicker && (
          <p className="truncate text-[10px] font-semibold uppercase tracking-wide opacity-90">
            {legenda.kicker}
          </p>
        )}
        {legenda.titulo && (
          <p className="line-clamp-2 break-words text-sm font-bold leading-tight">
            {legenda.titulo}
          </p>
        )}
        {legenda.subtitulo && (
          <p
            className={cn(
              'line-clamp-2 break-words text-[11px]',
              vitrine && 'text-sm font-bold text-primary',
            )}
          >
            {legenda.subtitulo}
          </p>
        )}
      </div>
    </div>
  );
}

function avisoDeCorte(c: CriacaoNaTela, nomeDoTema: string): string {
  const a = c.tipo === 'imagem' ? 'a' : 'o';
  const forma =
    c.formato === '1:1'
      ? `quadrad${a}`
      : c.formato === '16:9'
        ? `deitad${a}`
        : 'vertical';
  return `Criad${a} ${forma}: no ${nomeDoTema} aparece cortad${a}.`;
}
