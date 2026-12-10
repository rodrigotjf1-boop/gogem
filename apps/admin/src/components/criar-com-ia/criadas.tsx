import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { DescansoMidia } from '@/lib/aparencia';
import {
  temaDe,
  type CriacaoNaTela,
  type Legenda,
} from '@/lib/criar-com-ia';
import { cn } from '@/lib/utils';
import { hora } from './estado';

/**
 * "Criadas com IA" na gaveta: as criações dos últimos 7 dias (as não descartadas), a escolhida em
 * prévia no tema do totem com a legenda, e "Usar no carrossel" / "Descartar". "Usada" é a que está
 * no carrossel desta tela (salvo ou não).
 */
export function Criadas({
  criacoes,
  criando,
  modo,
  atual,
  onEscolher,
  tema,
  legenda,
  midias,
  onUsar,
  onDescartar,
}: {
  criacoes: CriacaoNaTela[];
  criando: boolean;
  modo: 'imagem' | 'video';
  atual: CriacaoNaTela | null;
  onEscolher: (id: string) => void;
  tema: string;
  legenda: Legenda;
  midias: DescansoMidia[];
  onUsar: (c: CriacaoNaTela) => void;
  onDescartar: (c: CriacaoNaTela) => void;
}) {
  const feitas = criacoes.filter((c) => c.situacao === 'feita' && c.url);
  const doServidorCriando = criacoes.some((c) => c.situacao === 'criando');
  if (!feitas.length && !criando && !doServidorCriando) return null;
  const t = temaDe(tema);
  const usadas = new Set(midias.map((m) => m.url));
  const cheio = tema === 'vitrine' && midias.length >= 6;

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
      {(criando || doServidorCriando) && (
        <p role="status" className="text-sm">
          {modo === 'video'
            ? 'O DMS Graph está criando o movimento. Pode fechar a gaveta: ele aparece aqui quando ficar pronto.'
            : 'O DMS Graph está criando. Pode levar alguns segundos — se fechar a gaveta, aparece aqui quando ficar pronto.'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {(criando || doServidorCriando) && (
          <span
            aria-hidden
            className="flex h-20 w-14 items-center justify-center rounded-md border border-dashed border-input"
          >
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </span>
        )}
        {feitas.map((c) => {
          const usada = usadas.has(c.url as string);
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => onEscolher(c.id)}
              aria-pressed={atual?.id === c.id}
              aria-label={`${c.tipo === 'gif' ? 'GIF' : 'Imagem'} criad${c.tipo === 'gif' ? 'o' : 'a'} às ${hora(c.criadaEm)}${usada ? ', já no carrossel' : ''}`}
              className={cn(
                'relative overflow-hidden rounded-md border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                c.formato === '1:1' ? 'size-20' : 'h-20 w-12',
                atual?.id === c.id && 'ring-2 ring-primary',
              )}
            >
              <img
                src={c.url as string}
                alt=""
                className="size-full object-cover"
                loading="lazy"
              />
              {c.tipo === 'gif' && (
                <span className="absolute bottom-0.5 left-0.5 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">
                  GIF
                </span>
              )}
              {usada && (
                <span className="absolute right-0.5 top-0.5 rounded-full bg-success p-0.5 text-success-foreground">
                  <Check className="size-3" aria-hidden />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {atual?.url && (
        <div className="flex flex-col gap-4 rounded-lg border border-border p-3 sm:flex-row">
          <PreviaNoTotem
            url={atual.url}
            formato={t.formato}
            legenda={legenda}
            vitrine={tema === 'vitrine'}
          />
          <div className="min-w-0 flex-1 space-y-2 text-sm">
            <p className="font-semibold">
              {atual.tipo === 'gif' ? 'Movimento simples (GIF, 3 s)' : 'Imagem'}
            </p>
            <p className="text-muted-foreground">
              Assim fica no totem, no tema {t.nome}, com a legenda abaixo.
            </p>
            {atual.formato && atual.formato !== t.formato && (
              <p className="text-amber-300">
                {avisoDeCorte(atual, t.nome)}
              </p>
            )}
            {usadas.has(atual.url) ? (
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
            {!usadas.has(atual.url) && (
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

/** A mídia como o totem mostra: o formato do tema, a imagem cobrindo e a legenda por cima, embaixo. */
export function PreviaNoTotem({
  url,
  formato,
  legenda,
  vitrine,
}: {
  url: string;
  formato: string;
  legenda: Legenda;
  vitrine: boolean;
}) {
  return (
    <div
      className={cn(
        'relative shrink-0 self-center overflow-hidden rounded-lg bg-black',
        formato === '1:1' ? 'size-44' : 'h-64 w-36',
      )}
    >
      <img src={url} alt="" className="size-full object-cover" />
      <div className="absolute inset-x-0 bottom-0 space-y-0.5 bg-gradient-to-t from-black/85 to-transparent p-2 pt-8 text-white">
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
  const imagem = c.tipo !== 'gif';
  const a = imagem ? 'a' : 'o';
  const forma = c.formato === '1:1' ? `quadrad${a}` : c.formato === '16:9' ? `deitad${a}` : 'vertical';
  return `Criad${a} ${forma}: no ${nomeDoTema} aparece cortad${a}.`;
}
