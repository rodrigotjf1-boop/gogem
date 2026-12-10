import { Badge } from '@/components/ui/badge';
import type { Produto } from '@/lib/catalogo';
import type { BaseDoGif, CriacaoNaTela } from '@/lib/criar-com-ia';
import { cn } from '@/lib/utils';
import { hora } from './estado';

export type AbaDaBase = 'produto' | 'criacao' | 'carrossel';

const opcao = (ativo: boolean) =>
  cn(
    'flex flex-col items-start gap-1 rounded-md border p-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
    ativo ? 'border-primary bg-primary/15' : 'border-input',
  );

/**
 * "1 · Como fazer o vídeo" (G2). Nesta fase só o movimento simples (GIF, sem IA e sem franquia); o
 * vídeo pela IA e o vídeo da loja chegam na fase seguinte (G3) e aparecem desligados, com o aviso.
 */
export function SecaoComo() {
  return (
    <section className="space-y-3" aria-labelledby="ci-hv1">
      <h3 id="ci-hv1" className="font-display font-semibold">
        1 · Como fazer o vídeo
      </h3>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <button type="button" className={opcao(false)} disabled aria-pressed={false}>
          <b>Animar com IA</b>
          <span className="text-xs text-muted-foreground">Uma foto vira um vídeo de 4 a 8 s.</span>
          <Badge variant="muted">em breve</Badge>
        </button>
        <button type="button" className={opcao(true)} aria-pressed>
          <b>Movimento simples</b>
          <span className="text-xs text-muted-foreground">GIF de 3 s: aproximação e brilho.</span>
          <Badge variant="success">grátis</Badge>
        </button>
        <button type="button" className={opcao(false)} disabled aria-pressed={false}>
          <b>Vídeo da loja</b>
          <span className="text-xs text-muted-foreground">Um vídeo seu, ajustado ao totem.</span>
          <Badge variant="muted">em breve</Badge>
        </button>
      </div>
    </section>
  );
}

export function SecaoBase({
  aba,
  onAba,
  base,
  onBase,
  produtos,
  criadas,
  carrossel,
}: {
  aba: AbaDaBase;
  onAba: (a: AbaDaBase) => void;
  base: BaseDoGif | null;
  onBase: (b: BaseDoGif) => void;
  produtos: Produto[];
  criadas: CriacaoNaTela[];
  carrossel: { url: string; titulo: string }[];
}) {
  const igual = (b: BaseDoGif) =>
    !!base &&
    base.tipo === b.tipo &&
    (b.tipo === 'carrossel'
      ? base.tipo === 'carrossel' && base.url === b.url
      : base.tipo !== 'carrossel' && base.id === b.id);

  let itens: { chave: string; base: BaseDoGif; nome: string; url: string }[] = [];
  if (aba === 'produto')
    itens = produtos
      .filter((p) => p.imagemUrl)
      .map((p) => ({ chave: p.id, base: { tipo: 'produto', id: p.id }, nome: p.nome, url: p.imagemUrl as string }));
  if (aba === 'criacao')
    itens = criadas
      .filter((c) => c.tipo === 'imagem' && c.situacao === 'feita' && c.url)
      .map((c) => ({ chave: c.id, base: { tipo: 'criacao', id: c.id }, nome: `Criada às ${hora(c.criadaEm)}`, url: c.url as string }));
  if (aba === 'carrossel')
    itens = carrossel.map((m) => ({ chave: m.url, base: { tipo: 'carrossel', url: m.url }, nome: m.titulo || 'Sem título', url: m.url }));

  const vazio =
    aba === 'criacao'
      ? 'Nenhuma imagem criada ainda. Crie na aba "Imagem" e volte aqui.'
      : aba === 'carrossel'
        ? 'O carrossel salvo ainda não tem imagens.'
        : 'Nenhum produto com foto no catálogo.';

  const tab = (v: AbaDaBase, rotulo: string) => (
    <button
      type="button"
      aria-pressed={aba === v}
      onClick={() => onAba(v)}
      className={cn(
        'rounded-md border px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        aba === v ? 'border-primary bg-primary/15 font-semibold' : 'border-input text-muted-foreground',
      )}
    >
      {rotulo}
    </button>
  );

  return (
    <section className="space-y-3" aria-labelledby="ci-hv2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id="ci-hv2" className="font-display font-semibold">
          2 · A imagem de partida
        </h3>
        <span className="text-xs text-muted-foreground">uma só</span>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="De onde vem a imagem">
        {tab('produto', 'Catálogo')}
        {tab('criacao', 'Criadas com IA')}
        {tab('carrossel', 'Do carrossel')}
      </div>
      {!itens.length ? (
        <p className="text-sm text-muted-foreground">{vazio}</p>
      ) : (
        <div className="grid max-h-72 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
          {itens.map((it) => (
            <button
              key={it.chave}
              type="button"
              aria-pressed={igual(it.base)}
              onClick={() => onBase(it.base)}
              className={cn(
                'flex min-w-0 flex-col overflow-hidden rounded-md border text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                igual(it.base) ? 'border-primary ring-1 ring-primary' : 'border-border',
              )}
            >
              <span className="flex aspect-[4/3] items-center justify-center bg-secondary">
                <img src={it.url} alt="" className="size-full object-cover" loading="lazy" />
              </span>
              <span className="truncate px-1.5 py-1 font-semibold">{it.nome}</span>
            </button>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        O GIF mexe só a câmera e passa um brilho: o produto fica igual.
      </p>
    </section>
  );
}
