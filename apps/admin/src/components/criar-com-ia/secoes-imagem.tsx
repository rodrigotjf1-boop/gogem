import * as React from 'react';
import { AlertTriangle, Upload } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { Produto } from '@/lib/catalogo';
import {
  DETALHES,
  FOTOS_MAX,
  limiteDoPedido,
  temaDe,
  type Formato,
  type Legenda,
  type Origem,
} from '@/lib/criar-com-ia';
import { formatarBRL } from '@/lib/money';
import { cn } from '@/lib/utils';
import { fotosDoPedido, type EstadoDaImagem } from './estado';

const seg = (ativo: boolean) =>
  cn(
    'rounded-md border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    ativo
      ? 'border-primary bg-primary/15 font-semibold text-foreground'
      : 'border-input text-muted-foreground hover:text-foreground',
  );

function Titulo({ id, children, extra }: { id: string; children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 id={id} className="font-display font-semibold">
        {children}
      </h3>
      {extra}
    </div>
  );
}

// ───────────────────────────── 1 · De onde partir ─────────────────────────────

export function SecaoOrigem({
  e,
  mudar,
  produtos,
  carregandoProdutos,
  podeCriarSemFoto,
  onOrigem,
  onProduto,
  onFotos,
  onTirarFoto,
}: {
  e: EstadoDaImagem;
  mudar: (p: Partial<EstadoDaImagem>) => void;
  produtos: Produto[];
  carregandoProdutos: boolean;
  podeCriarSemFoto: boolean;
  onOrigem: (o: Origem) => void;
  onProduto: (id: string) => void;
  onFotos: (files: File[]) => void;
  onTirarFoto: (id: string) => void;
}) {
  const inputId = React.useId();
  const buscaId = React.useId();
  const q = e.busca.trim().toLowerCase();
  const lista = produtos.filter((p) => !q || p.nome.toLowerCase().includes(q));
  const livres = Math.max(0, FOTOS_MAX - (e.refOn ? 1 : 0));

  return (
    <section className="space-y-3" aria-labelledby="ci-h1">
      <Titulo id="ci-h1">1 · De onde partir</Titulo>
      <div className="flex flex-wrap gap-2" role="group" aria-label="De onde partir">
        <button type="button" className={seg(e.origem === 'catalogo')} aria-pressed={e.origem === 'catalogo'} onClick={() => onOrigem('catalogo')}>
          Fotos do catálogo
        </button>
        <button type="button" className={seg(e.origem === 'upload')} aria-pressed={e.origem === 'upload'} onClick={() => onOrigem('upload')}>
          Enviar fotos
        </button>
        <button
          type="button"
          className={seg(e.origem === 'sem')}
          aria-pressed={e.origem === 'sem'}
          disabled={!podeCriarSemFoto}
          onClick={() => onOrigem('sem')}
        >
          Sem foto
        </button>
      </div>
      {!podeCriarSemFoto && (
        <p className="text-xs text-muted-foreground">
          "Sem foto" pede a permissão de criar imagens no DMS Graph: o presidente pede em Integrações › DMS Graph.
        </p>
      )}

      {e.origem === 'upload' ? (
        <div className="space-y-2">
          <label
            htmlFor={inputId}
            className="flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed border-input p-4 text-center hover:border-primary focus-within:ring-2 focus-within:ring-ring"
          >
            <Upload className="size-5" aria-hidden />
            <span className="font-semibold">Escolher fotos</span>
            <span className="text-xs text-muted-foreground">
              JPG, PNG ou WEBP · até 5 MB cada e 12 MB somadas · até {livres} foto{livres > 1 ? 's' : ''}
            </span>
            <input
              id={inputId}
              type="file"
              className="sr-only"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={(ev) => {
                const fs = Array.from(ev.target.files ?? []);
                ev.target.value = '';
                if (fs.length) onFotos(fs);
              }}
            />
          </label>
          {e.ups.length > 0 && (
            <ul className="space-y-2">
              {e.ups.map((u, i) => (
                <li key={u.id} className={cn('flex items-center gap-3 rounded-md border p-2', u.erro ? 'border-destructive' : 'border-border')}>
                  <img src={u.url} alt="" className="size-12 shrink-0 rounded object-cover" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{u.file.name}</span>
                    <span className={cn('block text-xs', u.erro ? 'text-destructive' : 'text-muted-foreground')}>
                      {u.erro ?? `${(u.file.size / 1048576).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB${i === 0 ? ' · base' : ''}`}
                    </span>
                  </span>
                  <Button type="button" size="sm" variant="ghost" onClick={() => onTirarFoto(u.id)} aria-label={`Tirar a foto ${u.file.name}`}>
                    Tirar
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">As fotos enviadas servem só para esta criação: não entram no catálogo.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {e.origem === 'sem' && (
            <p className="flex gap-2 rounded-md border border-amber-300/40 bg-amber-300/10 p-2 text-sm text-amber-300">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                Sem foto, a IA <b>desenha</b> o produto: ele pode sair diferente do que você vende. Use para fundos, clima e produtos que ainda não têm foto.
              </span>
            </p>
          )}
          <Label htmlFor={buscaId}>Buscar no catálogo</Label>
          <Input
            id={buscaId}
            type="search"
            value={e.busca}
            onChange={(ev) => mudar({ busca: ev.target.value })}
            placeholder="Nome do produto"
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">
            {e.origem === 'catalogo'
              ? 'Até 3 fotos. A foto 1 é a que a IA edita; as outras entram na cena, menores.'
              : 'Escolha um produto para a IA desenhar pelo nome e pela descrição — ou nenhum, para um fundo sem produto.'}
          </p>
          {carregandoProdutos ? (
            <p className="text-sm text-muted-foreground">Carregando o catálogo…</p>
          ) : !lista.length ? (
            <p className="text-sm text-muted-foreground">
              {produtos.length ? 'Nenhum produto com esse nome no catálogo.' : 'O catálogo ainda não tem produtos.'}
            </p>
          ) : (
            <div className="grid max-h-72 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
              {lista.map((p) => {
                const i = e.sel.indexOf(p.id);
                const semFoto = !p.imagemUrl;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onProduto(p.id)}
                    aria-pressed={i >= 0}
                    disabled={e.origem === 'catalogo' && semFoto}
                    className={cn(
                      'flex min-w-0 flex-col overflow-hidden rounded-md border text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                      i >= 0 ? 'border-primary ring-1 ring-primary' : 'border-border',
                    )}
                  >
                    <span className="relative flex aspect-[4/3] items-center justify-center bg-secondary">
                      {p.imagemUrl ? (
                        <img src={p.imagemUrl} alt="" className="size-full object-cover" loading="lazy" />
                      ) : (
                        <span className="text-muted-foreground">sem foto</span>
                      )}
                      {i >= 0 && e.origem === 'catalogo' && (
                        <b className="absolute left-1 top-1 rounded bg-primary px-1 text-[10px] text-primary-foreground">
                          {i === 0 ? '1 · base' : i + 1}
                        </b>
                      )}
                    </span>
                    <span className="truncate px-1.5 pt-1 font-semibold">{p.nome}</span>
                    <span className="px-1.5 pb-1 text-muted-foreground">{formatarBRL(p.precoCentavos)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ───────────────────────────── 2 · Seguir o estilo do carrossel ─────────────────────────────

export function SecaoReferencia({
  e,
  mudar,
  referencias,
}: {
  e: EstadoDaImagem;
  mudar: (p: Partial<EstadoDaImagem>) => void;
  /** As imagens do carrossel SALVO (o servidor só aceita essas). */
  referencias: { url: string; titulo: string }[];
}) {
  const chkId = React.useId();
  const semVaga = !e.refOn && fotosDoPedido(e) >= FOTOS_MAX;
  return (
    <section className="space-y-3" aria-labelledby="ci-h2">
      <Titulo id="ci-h2" extra={<Badge variant="outline">opcional</Badge>}>
        2 · Seguir o estilo do carrossel
      </Titulo>
      {e.origem === 'sem' ? (
        <p className="text-sm text-muted-foreground">
          Sem foto, a IA cria do zero. Para seguir o estilo de uma mídia do carrossel, parta de uma foto.
        </p>
      ) : !referencias.length ? (
        <p className="text-sm text-muted-foreground">
          O carrossel salvo ainda não tem imagens. Salve a aparência com uma imagem para usá-la como referência.
        </p>
      ) : (
        <>
          <label htmlFor={chkId} className="flex items-center gap-2 text-sm">
            <input
              id={chkId}
              type="checkbox"
              checked={e.refOn}
              disabled={semVaga}
              onChange={(ev) =>
                mudar({ refOn: ev.target.checked, ref: e.ref ?? referencias[0]?.url ?? null })
              }
            />
            Usar uma mídia do carrossel como referência de luz e cores
          </label>
          {semVaga && <p className="text-xs text-muted-foreground">Já são 3 fotos: tire uma para usar a referência.</p>}
          {e.refOn && (
            <>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Mídia de referência">
                {referencias.map((r, i) => (
                  <button
                    key={r.url}
                    type="button"
                    onClick={() => mudar({ ref: r.url })}
                    aria-pressed={e.ref === r.url}
                    aria-label={`Mídia ${i + 1}: ${r.titulo || 'sem título'}`}
                    className={cn(
                      'h-20 w-12 overflow-hidden rounded-md border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      e.ref === r.url ? 'border-primary ring-2 ring-primary' : 'border-border',
                    )}
                  >
                    <img src={r.url} alt="" className="size-full object-cover" loading="lazy" />
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Ela entra como a última foto do pedido: a IA segue a luz e as cores, sem copiar o produto.
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

// ───────────────────────────── 3 · O pedido ─────────────────────────────

export function SecaoPedido({
  e,
  mudar,
  sugestao,
  tema,
}: {
  e: EstadoDaImagem;
  mudar: (p: Partial<EstadoDaImagem>) => void;
  sugestao: string;
  tema: string;
}) {
  const txtId = React.useId();
  const lim = limiteDoPedido(e.origem);
  const texto = e.editado ? e.texto : sugestao;
  const mudou = e.editado && sugestao !== e.sugestaoAoEditar;
  const de =
    e.origem === 'upload' ? 'as fotos enviadas' : e.sel.length ? 'o produto do catálogo' : 'o ambiente';
  const voltar = () => mudar({ editado: false, texto: '', sugestaoAoEditar: '' });
  return (
    <section className="space-y-3" aria-labelledby="ci-h3">
      <Titulo id="ci-h3">3 · O pedido ao DMS Graph</Titulo>
      <p className="text-xs text-muted-foreground">
        Sugestão montada pelo GoGeM com o tema {temaDe(tema).nome}, {de} e as regras fixas — sem IA e sem custo. Mude à vontade.
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Detalhes para a sugestão">
        {DETALHES.map((d) => {
          const on = e.detalhes.includes(d);
          return (
            <button
              key={d}
              type="button"
              aria-pressed={on}
              className={cn(seg(on), 'rounded-full px-3 py-1 text-xs')}
              onClick={() =>
                mudar({ detalhes: on ? e.detalhes.filter((x) => x !== d) : [...e.detalhes, d] })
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
          <button type="button" className="font-semibold text-primary underline" onClick={voltar}>
            Usar a nova sugestão
          </button>
        </p>
      )}
      <Label htmlFor={txtId}>Pedido</Label>
      <Textarea
        id={txtId}
        rows={8}
        maxLength={lim}
        value={texto}
        onChange={(ev) =>
          mudar({
            texto: ev.target.value,
            editado: true,
            sugestaoAoEditar: e.editado ? e.sugestaoAoEditar : sugestao,
          })
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {texto.length.toLocaleString('pt-BR')} de {lim.toLocaleString('pt-BR')} letras
        </span>
        {e.editado && !mudou && (
          <button type="button" className="text-xs font-semibold text-primary underline" onClick={voltar}>
            Voltar à sugestão
          </button>
        )}
      </div>
    </section>
  );
}

// ───────────────────────────── 4 · Formato ─────────────────────────────

export function SecaoFormato({
  formato,
  onFormato,
  tema,
}: {
  formato: Formato;
  onFormato: (f: Formato) => void;
  tema: string;
}) {
  const t = temaDe(tema);
  const op = (valor: Formato, rotulo: string, desc: string) => (
    <button
      type="button"
      aria-pressed={formato === valor}
      onClick={() => onFormato(valor)}
      className={cn(seg(formato === valor), 'flex flex-col items-start gap-0.5 text-left')}
    >
      <b>{rotulo}</b>
      <span className="text-xs text-muted-foreground">{desc}</span>
      {t.formato === valor && <Badge variant="success">o {t.nome} usa este</Badge>}
    </button>
  );
  return (
    <section className="space-y-3" aria-labelledby="ci-h4">
      <Titulo id="ci-h4" extra={<span className="text-xs text-muted-foreground">sempre em 2K</span>}>
        4 · Formato
      </Titulo>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {op('9:16', 'Vertical 9:16', 'tela cheia')}
        {op('1:1', 'Quadrado 1:1', 'produto no centro')}
      </div>
      {formato !== t.formato && (
        <p className="rounded-md border border-amber-300/40 bg-amber-300/10 p-2 text-xs text-amber-300">
          O {t.nome} usa {t.formato === '9:16' ? 'a mídia em tela cheia' : 'a mídia no centro'}:{' '}
          {formato === '1:1' ? 'o quadrado' : 'o vertical'} aparece cortado no totem. Confira na prévia.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        2K porque o 1K vertical sai com menos de 600 pixels de largura e fica borrado no totem.
      </p>
    </section>
  );
}

// ───────────────────────────── Legenda no totem ─────────────────────────────

export function SecaoLegenda({
  numero,
  legenda,
  onLegenda,
  tema,
}: {
  numero: number;
  legenda: Legenda;
  onLegenda: (l: Legenda) => void;
  tema: string;
}) {
  const base = React.useId();
  const t = temaDe(tema);
  const campo = (k: keyof Legenda, rotulo: string, max: number, ph: string) => (
    <div className="space-y-1">
      <Label htmlFor={`${base}-${k}`}>{rotulo}</Label>
      <Input
        id={`${base}-${k}`}
        maxLength={max}
        value={legenda[k]}
        placeholder={ph}
        onChange={(ev) => onLegenda({ ...legenda, [k]: ev.target.value })}
      />
      <span className="text-xs text-muted-foreground">
        {legenda[k].length} de {max}
      </span>
    </div>
  );
  return (
    <section className="space-y-3" aria-labelledby="ci-hl">
      <Titulo id="ci-hl">{numero} · Legenda no totem</Titulo>
      <p className="text-xs text-muted-foreground">
        A IA não escreve letras: {t.dica} Mude quando quiser, sem gastar franquia.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {campo('kicker', 'Chapéu', 40, 'Ex.: Novidade')}
        {campo('titulo', 'Título', 60, 'Ex.: X-Bacon Duplo')}
        {campo('subtitulo', 'Subtítulo', 80, tema === 'vitrine' ? 'Ex.: R$ 38,90' : 'Ex.: Dois blends e cheddar')}
      </div>
    </section>
  );
}
