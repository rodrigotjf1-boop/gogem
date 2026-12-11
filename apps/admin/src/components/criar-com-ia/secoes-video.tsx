import * as React from 'react';
import { Upload } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  DETALHES_DO_VIDEO,
  DURACOES,
  PEDIDO_DE_VIDEO_MAX,
  TRECHO_MAX_SEGUNDOS,
  ajustarTrecho,
  megas,
  mmss,
  temaDe,
  type DuracaoDoVideo,
  type Encaixe,
} from '@/lib/criar-com-ia';
import { cn } from '@/lib/utils';
import type { ComoFazerOVideo, EstadoDoVideo } from './estado';

const opcao = (ativo: boolean) =>
  cn(
    'flex flex-col items-start gap-1 rounded-md border p-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
    ativo ? 'border-primary bg-primary/15' : 'border-input',
  );

function Titulo({
  id,
  children,
  extra,
}: {
  id: string;
  children: React.ReactNode;
  extra?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 id={id} className="font-display font-semibold">
        {children}
      </h3>
      {extra}
    </div>
  );
}

// ───────────────────────────── 1 · Como fazer o vídeo ─────────────────────────────

/**
 * As três formas (G3): animar uma foto com IA (franquia de vídeo, em segundos), o movimento simples
 * (GIF, sem IA) e o vídeo da loja (ajustado pelo DMS Graph, sem IA). A que não pode agora fica
 * desligada com o motivo escrito embaixo.
 */
export function SecaoComo({
  como,
  onComo,
  motivoIa,
  motivoLoja,
}: {
  como: ComoFazerOVideo;
  onComo: (c: ComoFazerOVideo) => void;
  motivoIa: string | null;
  motivoLoja: string | null;
}) {
  const op = (
    valor: ComoFazerOVideo,
    rotulo: string,
    desc: string,
    selo: React.ReactNode,
    motivo: string | null,
  ) => (
    <button
      type="button"
      className={opcao(como === valor)}
      aria-pressed={como === valor}
      disabled={!!motivo}
      onClick={() => onComo(valor)}
    >
      <b>{rotulo}</b>
      <span className="text-xs text-muted-foreground">{desc}</span>
      {motivo ? <span className="text-xs text-destructive">{motivo}</span> : selo}
    </button>
  );
  return (
    <section className="space-y-3" aria-labelledby="ci-hv1">
      <Titulo id="ci-hv1">1 · Como fazer o vídeo</Titulo>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {op(
          'ia',
          'Animar com IA',
          'Uma foto vira um vídeo de 4 a 8 s.',
          <Badge
            variant="outline"
            className="border-amber-300/40 text-amber-300"
          >
            franquia de vídeo
          </Badge>,
          motivoIa,
        )}
        {op(
          'gif',
          'Movimento simples',
          'GIF de 3 s: aproximação e brilho.',
          <Badge variant="success">grátis</Badge>,
          null,
        )}
        {op(
          'seu',
          'Vídeo da loja',
          'Um vídeo seu, ajustado ao totem.',
          <Badge variant="success">grátis · sem IA</Badge>,
          motivoLoja,
        )}
      </div>
    </section>
  );
}

// ───────────────────────────── 3 · O movimento ─────────────────────────────

export function SecaoMovimento({
  v,
  mudar,
  sugestao,
  tema,
}: {
  v: EstadoDoVideo;
  mudar: (p: Partial<EstadoDoVideo>) => void;
  sugestao: string;
  tema: string;
}) {
  const txtId = React.useId();
  const texto = v.editado ? v.texto : sugestao;
  const mudou = v.editado && sugestao !== v.sugestaoAoEditar;
  const voltar = () =>
    mudar({ editado: false, texto: '', sugestaoAoEditar: '' });
  return (
    <section className="space-y-3" aria-labelledby="ci-hv3">
      <Titulo id="ci-hv3">3 · O movimento</Titulo>
      <p className="text-xs text-muted-foreground">
        Sugestão montada pelo GoGeM com o tema {temaDe(tema).nome}, a imagem de
        partida e as regras fixas — sem IA e sem custo. Mude à vontade.
      </p>
      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-label="Detalhes para a sugestão do movimento"
      >
        {DETALHES_DO_VIDEO.map((d) => {
          const on = v.detalhes.includes(d);
          return (
            <button
              key={d}
              type="button"
              aria-pressed={on}
              className={cn(
                'rounded-full border px-3 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                on
                  ? 'border-primary bg-primary/15 font-semibold text-foreground'
                  : 'border-input text-muted-foreground hover:text-foreground',
              )}
              onClick={() =>
                mudar({
                  detalhes: on
                    ? v.detalhes.filter((x) => x !== d)
                    : [...v.detalhes, d],
                })
              }
            >
              {d}
            </button>
          );
        })}
      </div>
      {mudou && (
        <p className="rounded-md border border-border bg-secondary/40 p-2 text-xs">
          A sugestão mudou com a sua escolha, e o seu texto foi mantido.{' '}
          <button
            type="button"
            className="font-semibold text-primary underline"
            onClick={voltar}
          >
            Usar a nova sugestão
          </button>
        </p>
      )}
      <Label htmlFor={txtId}>Pedido</Label>
      <Textarea
        id={txtId}
        rows={8}
        maxLength={PEDIDO_DE_VIDEO_MAX}
        value={texto}
        onChange={(ev) =>
          mudar({
            texto: ev.target.value,
            editado: true,
            sugestaoAoEditar: v.editado ? v.sugestaoAoEditar : sugestao,
          })
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {texto.length.toLocaleString('pt-BR')} de{' '}
          {PEDIDO_DE_VIDEO_MAX.toLocaleString('pt-BR')} letras
        </span>
        {v.editado && !mudou && (
          <button
            type="button"
            className="text-xs font-semibold text-primary underline"
            onClick={voltar}
          >
            Voltar à sugestão
          </button>
        )}
      </div>
    </section>
  );
}

// ───────────────────────────── 4 · Duração ─────────────────────────────

export function SecaoDuracao({
  duracao,
  onDuracao,
  resta,
}: {
  duracao: DuracaoDoVideo;
  onDuracao: (d: DuracaoDoVideo) => void;
  /** Os segundos que faltam na franquia do mês; null = o Graph não disse agora (confere ao criar). */
  resta: number | null;
}) {
  return (
    <section className="space-y-3" aria-labelledby="ci-hv4">
      <Titulo
        id="ci-hv4"
        extra={<span className="text-xs text-muted-foreground">sem som</span>}
      >
        4 · Duração
      </Titulo>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {DURACOES.map((d) => (
          <button
            key={d.segundos}
            type="button"
            aria-pressed={duracao === d.segundos}
            disabled={resta !== null && d.segundos > resta}
            onClick={() => onDuracao(d.segundos)}
            className={opcao(duracao === d.segundos)}
          >
            <b>{d.segundos} segundos</b>
            <span className="text-xs text-muted-foreground">
              cerca de R$ {d.preco}
            </span>
            {d.segundos === 6 && <Badge variant="success">recomendado</Badge>}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Conta os segundos na franquia de vídeo. Preço estimado pelo teste real
        de 3 s (US$ 0,21). No totem, o vídeo toca até o fim e passa para a
        próxima mídia.
      </p>
    </section>
  );
}

// ───────────────────────────── 5 · Formato ─────────────────────────────

/**
 * O vídeo pela IA sai sempre vertical (V8: o modelo do DMS Graph não faz quadrado); no tema que usa a
 * mídia no centro, o totem mostra o meio do vídeo.
 */
export function SecaoFormatoDoVideo({ tema }: { tema: string }) {
  const t = temaDe(tema);
  return (
    <section className="space-y-3" aria-labelledby="ci-hv5">
      <Titulo
        id="ci-hv5"
        extra={<span className="text-xs text-muted-foreground">em 720p</span>}
      >
        5 · Formato
      </Titulo>
      <p className="text-sm">
        <b>Vertical 9:16</b>{' '}
        <span className="text-muted-foreground">· tela cheia</span>
      </p>
      {t.formato === '1:1' ? (
        <p className="rounded-md border border-amber-300/40 bg-amber-300/10 p-2 text-xs text-amber-300">
          O {t.nome} usa a mídia no centro: o vídeo sai vertical e o totem
          mostra o meio dele. Confira na prévia.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          O {t.nome} usa a mídia em tela cheia, como o vídeo sai.
        </p>
      )}
    </section>
  );
}

// ───────────────────────────── 2 · O vídeo da loja ─────────────────────────────

export function SecaoVideoDaLoja({
  v,
  mudar,
  formato,
  onArquivo,
  onTirar,
  onDuracaoLida,
}: {
  v: EstadoDoVideo;
  mudar: (p: Partial<EstadoDoVideo>) => void;
  /** O formato do tema: o DMS Graph deixa o vídeo assim. */
  formato: '9:16' | '1:1';
  onArquivo: (f: File) => void;
  onTirar: () => void;
  /** A duração que o navegador leu do arquivo da `url` (NaN ou infinita = não deu para ler). */
  onDuracaoLida: (url: string, segundos: number) => void;
}) {
  const inputId = React.useId();
  const iniId = React.useId();
  const fimId = React.useId();
  const a = v.arquivo;
  const max = a?.segundos ?? 0;
  const mexer = (qual: 'inicio' | 'fim', valor: number) =>
    mudar(ajustarTrecho({ inicio: v.inicio, fim: v.fim }, qual, valor, max));
  const encaixe = (valor: Encaixe, rotulo: string, desc: string, rec: boolean) => (
    <button
      type="button"
      aria-pressed={v.encaixe === valor}
      onClick={() => mudar({ encaixe: valor })}
      className={opcao(v.encaixe === valor)}
    >
      <b>{rotulo}</b>
      <span className="text-xs text-muted-foreground">{desc}</span>
      {rec && <Badge variant="success">recomendado</Badge>}
    </button>
  );

  return (
    <section className="space-y-3" aria-labelledby="ci-hv2l">
      <Titulo id="ci-hv2l">2 · O vídeo da loja</Titulo>
      <label
        htmlFor={inputId}
        className="flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed border-input p-4 text-center hover:border-primary focus-within:ring-2 focus-within:ring-ring"
      >
        <Upload className="size-5" aria-hidden />
        <span className="font-semibold">Escolher vídeo</span>
        <span className="text-xs text-muted-foreground">
          MP4, MOV ou WebM · até 12 MB e 3 minutos
        </span>
        <input
          id={inputId}
          type="file"
          className="sr-only"
          accept="video/mp4,video/quicktime,video/webm"
          onChange={(ev) => {
            const f = ev.target.files?.[0];
            ev.target.value = '';
            if (f) onArquivo(f);
          }}
        />
      </label>
      {a && (
        <ul>
          <li
            className={cn(
              'flex items-center gap-3 rounded-md border p-2',
              a.erro ? 'border-destructive' : 'border-border',
            )}
          >
            <video
              key={a.url}
              src={a.url}
              muted
              playsInline
              preload="metadata"
              aria-hidden
              className="size-12 shrink-0 rounded bg-black object-cover"
              onLoadedMetadata={(ev) =>
                onDuracaoLida(a.url, ev.currentTarget.duration)
              }
              onError={() => onDuracaoLida(a.url, Number.NaN)}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">
                {a.file.name}
              </span>
              <span
                className={cn(
                  'block text-xs',
                  a.erro ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {a.erro ??
                  `${megas(a.file.size)} · ${a.segundos === null ? 'lendo a duração…' : mmss(a.segundos)}`}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={onTirar}
              aria-label={`Tirar o vídeo ${a.file.name}`}
            >
              Tirar
            </Button>
          </li>
        </ul>
      )}
      {a && !a.erro && a.segundos !== null && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={iniId}>Começa em {mmss(v.inicio)}</Label>
              <input
                id={iniId}
                type="range"
                className="w-full accent-primary"
                min={0}
                max={max}
                step={0.5}
                value={v.inicio}
                onChange={(ev) => mexer('inicio', Number(ev.target.value))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={fimId}>Termina em {mmss(v.fim)}</Label>
              <input
                id={fimId}
                type="range"
                className="w-full accent-primary"
                min={0}
                max={max}
                step={0.5}
                value={v.fim}
                onChange={(ev) => mexer('fim', Number(ev.target.value))}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            Trecho de {mmss(Math.max(0, v.fim - v.inicio))} — até{' '}
            {TRECHO_MAX_SEGUNDOS} s.
          </p>
          <div
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            role="group"
            aria-label="Como o vídeo entra na tela"
          >
            {encaixe('preencher', 'Encher a tela', 'corta as bordas', true)}
            {encaixe('encaixar', 'Caber inteiro', 'com faixas', false)}
          </div>
        </>
      )}
      <p className="text-xs text-muted-foreground">
        O DMS Graph deixa em {formato}, comprime, tira os dados do celular e faz
        a capa. Sem IA e sem franquia.
      </p>
    </section>
  );
}
