import type { Produto } from '@/lib/catalogo';
import type { BaseDoGif, CriacaoNaTela } from '@/lib/criar-com-ia';
import { cn } from '@/lib/utils';
import { hora } from './estado';

export type AbaDaBase = 'produto' | 'criacao' | 'carrossel';

/** "2 · A imagem de partida": uma só, do catálogo, criada com IA ou do carrossel salvo (GIF e vídeo pela IA). */
export function SecaoBase({
  aba,
  onAba,
  base,
  onBase,
  produtos,
  criadas,
  carrossel,
  gif,
}: {
  aba: AbaDaBase;
  onAba: (a: AbaDaBase) => void;
  base: BaseDoGif | null;
  onBase: (b: BaseDoGif) => void;
  produtos: Produto[];
  criadas: CriacaoNaTela[];
  carrossel: { url: string; titulo: string }[];
  /** O movimento simples (a nota muda: o GIF mexe só a câmera). */
  gif: boolean;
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
        {gif
          ? 'O GIF mexe só a câmera e passa um brilho: o produto fica igual.'
          : 'O vídeo parte desta imagem, então o produto é o da loja.'}
      </p>
    </section>
  );
}
