import * as React from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Loader2, Sparkles } from 'lucide-react';
import { usePodeEscrever } from '@/auth/auth-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Gaveta } from '@/components/ui/gaveta';
import type { DescansoMidia } from '@/lib/aparencia';
import { useProdutos } from '@/lib/catalogo';
import {
  legendaSugerida,
  limiteDoPedido,
  montarPedido,
  novaChave,
  problemaDaFoto,
  recusaDe,
  situacaoDaGaveta,
  temaDe,
  useCriacoes,
  useCriarGif,
  useCriarImagem,
  useDescartarCriacao,
  type BaseDoGif,
  type CriacaoNaTela,
  type Legenda,
  type MotivoDaRecusa,
  type Origem,
  type PedidoDeImagem,
  type SituacaoDaGaveta,
} from '@/lib/criar-com-ia';
import {
  graphKeys,
  useSituacaoDoGraph,
  type SituacaoDoGraph,
} from '@/lib/graph';
import { cn } from '@/lib/utils';
import { Criadas } from './criadas';
import {
  ESTADO_INICIAL,
  fotosDoPedido,
  type EstadoDaImagem,
  type FotoEscolhida,
} from './estado';
import { SecaoBase, SecaoComo, type AbaDaBase } from './secoes-gif';
import {
  SecaoFormato,
  SecaoLegenda,
  SecaoOrigem,
  SecaoPedido,
  SecaoReferencia,
} from './secoes-imagem';

interface Props {
  /** O estilo do totem em uso (o da tela, ainda não salvo). */
  tema: string;
  /** O carrossel desta tela (salvo ou não): "usada" é a que está aqui. */
  midias: DescansoMidia[];
  /** O carrossel SALVO: a referência e a base do GIF só valem dele (o servidor confere). */
  salvas: DescansoMidia[];
  onUsar: (m: DescansoMidia) => void;
  /** A frase que fica abaixo do carrossel (usar, ficou pronto com a gaveta fechada). */
  onAviso: (frase: string) => void;
}

/**
 * O quadro "Criar com IA" ao lado de "Adicionar" e a gaveta (G2 do plano graph-carrossel). Só para
 * quem edita a aparência (gerente para cima) e só com o DMS Graph neste servidor. O que a pessoa
 * monta fica guardado ao fechar a gaveta; a criação em andamento termina com ela fechada.
 */
export function CriarComIa(props: Props) {
  const podeEscrever = usePodeEscrever();
  if (!podeEscrever) return null;
  return <CriarComIaDoGerente {...props} />;
}

function CriarComIaDoGerente(props: Props) {
  const situacao = useSituacaoDoGraph();
  if (situacao.isError) {
    const status = (situacao.error as { response?: { status?: number } })
      ?.response?.status;
    if (status === 403) return null;
    return (
      <div className="flex w-40 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-input p-2 text-center text-xs text-muted-foreground">
        <AlertCircle className="size-5" aria-hidden />
        Não deu para ler o DMS Graph agora.
        <button
          type="button"
          className="font-semibold text-primary underline"
          onClick={() => situacao.refetch()}
        >
          Tentar de novo
        </button>
      </div>
    );
  }
  if (!situacao.data?.disponivel) return null;
  return <CriarComIaDisponivel {...props} s={situacao.data} />;
}

type Pedido =
  | { tipo: 'imagem'; dados: PedidoDeImagem; fotos: File[] }
  | { tipo: 'gif'; base: BaseDoGif; chave: string };

const REPETE: MotivoDaRecusa[] = ['graph', 'ocupado', 'criando'];
const LE_A_SITUACAO: MotivoDaRecusa[] = ['franquia', 'ligacao', 'permissao'];

function CriarComIaDisponivel({
  tema,
  midias,
  salvas,
  onUsar,
  onAviso,
  s,
}: Props & { s: SituacaoDoGraph }) {
  const qc = useQueryClient();
  const gav = situacaoDaGaveta(s);
  const ligado = gav.tipo === 'ligado';
  const criacoesQ = useCriacoes(ligado);
  const criacoes = React.useMemo(
    () => criacoesQ.data?.criacoes ?? [],
    [criacoesQ.data],
  );
  const produtosQ = useProdutos();
  const produtos = React.useMemo(() => produtosQ.data ?? [], [produtosQ.data]);
  const criarImagem = useCriarImagem();
  const criarGif = useCriarGif();
  const descartar = useDescartarCriacao();
  const t = temaDe(tema);

  const [aberta, setAberta] = React.useState(false);
  const abertaRef = React.useRef(aberta);
  abertaRef.current = aberta;
  const [modo, setModo] = React.useState<'imagem' | 'video'>('imagem');
  const [img, setImg] = React.useState<EstadoDaImagem>(ESTADO_INICIAL);
  const [legenda, setLegenda] = React.useState<Legenda | null>(null);
  const [base, setBase] = React.useState<BaseDoGif | null>(null);
  const [aba, setAba] = React.useState<AbaDaBase>('produto');
  const [erro, setErro] = React.useState<{
    motivo: MotivoDaRecusa;
    mensagem: string;
  } | null>(null);
  const [ultimo, setUltimo] = React.useState<Pedido | null>(null);
  const [atualId, setAtualId] = React.useState<string | null>(null);
  const [dica, setDica] = React.useState<string | null>(null);
  const [confirmar, setConfirmar] = React.useState<CriacaoNaTela | null>(null);

  // as prévias das fotos escolhidas saem da memória quando a tela sai
  const fotosRef = React.useRef<FotoEscolhida[]>([]);
  fotosRef.current = img.ups;
  React.useEffect(
    () => () => fotosRef.current.forEach((u) => URL.revokeObjectURL(u.url)),
    [],
  );

  const mudar = (p: Partial<EstadoDaImagem>) => {
    setDica(null);
    setImg((e) => ({ ...e, ...p }));
  };

  // ── o que vem do catálogo e do carrossel ──
  const escolhidos = img.sel
    .map((id) => produtos.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => !!p);
  const referencias = salvas
    .filter((m) => m.url && (!m.tipo || m.tipo === 'imagem'))
    .map((m) => ({ url: m.url, titulo: m.titulo ?? '' }));
  const sugestao = montarPedido({
    tema,
    origem: img.origem,
    produtos: img.origem === 'upload' ? [] : escolhidos,
    fotosEnviadas: img.ups.length,
    comReferencia: img.refOn && !!img.ref,
    detalhes: img.detalhes,
  });
  const texto = img.editado ? img.texto : sugestao;
  const formato = img.formato ?? t.formato;

  const produtoDaLegenda =
    modo === 'imagem'
      ? img.origem === 'upload'
        ? null
        : (escolhidos[0] ?? null)
      : base?.tipo === 'produto'
        ? (produtos.find((p) => p.id === base.id) ?? null)
        : null;
  const midiaDaBase =
    modo === 'video' && base?.tipo === 'carrossel'
      ? salvas.find((m) => m.url === base.url)
      : undefined;
  const legendaAtual: Legenda =
    legenda ??
    (midiaDaBase
      ? {
          kicker: midiaDaBase.kicker ?? '',
          titulo: midiaDaBase.titulo ?? '',
          subtitulo: midiaDaBase.subtitulo ?? '',
        }
      : legendaSugerida(tema, produtoDaLegenda));

  // ── as criadas ──
  const feitas = criacoes.filter((c) => c.situacao === 'feita' && c.url);
  const usadas = new Set(midias.map((m) => m.url));
  const pendentes = feitas.filter((c) => !usadas.has(c.url as string)).length;
  const atual =
    feitas.find((c) => c.id === atualId) ??
    feitas.find((c) => !usadas.has(c.url as string)) ??
    feitas[0] ??
    null;
  const criando = criarImagem.isPending || criarGif.isPending;

  // ── criar ──
  function tratarErro(e: unknown) {
    const r = recusaDe(e);
    setErro(r);
    if (LE_A_SITUACAO.includes(r.motivo))
      void qc.invalidateQueries({ queryKey: graphKeys.situacao });
    if (!abertaRef.current)
      onAviso('Não deu para criar: abra "Criar com IA" para ver o motivo.');
  }

  function pronto(r: { criacao: CriacaoNaTela }) {
    setAtualId(r.criacao.id);
    if (!abertaRef.current)
      onAviso('Ficou pronto: está em "Criar com IA" › Criadas com IA.');
  }

  function enviar(p: Pedido) {
    setUltimo(p);
    setErro(null);
    if (p.tipo === 'imagem')
      criarImagem.mutate(
        { dados: p.dados, fotos: p.fotos },
        { onSuccess: pronto, onError: tratarErro },
      );
    else
      criarGif.mutate(
        { base: p.base, chave: p.chave },
        { onSuccess: pronto, onError: tratarErro },
      );
  }

  function criar() {
    if (modo === 'video') {
      if (base) enviar({ tipo: 'gif', base, chave: novaChave() });
      return;
    }
    const dados: PedidoDeImagem = {
      origem: img.origem,
      pedido: texto.trim(),
      formato,
      chave: novaChave(),
      ...(img.origem === 'catalogo' ? { produtoIds: img.sel } : {}),
      ...(img.refOn && img.origem !== 'sem' && img.ref
        ? { referenciaUrl: img.ref }
        : {}),
    };
    enviar({
      tipo: 'imagem',
      dados,
      fotos: img.origem === 'upload' ? img.ups.map((u) => u.file) : [],
    });
  }

  function porQueNaoCria(): string | null {
    if (criando) return null;
    if (modo === 'video')
      return base ? null : 'Escolha a imagem de partida.';
    if (img.origem === 'catalogo' && !img.sel.length)
      return 'Escolha ao menos um produto com foto.';
    if (img.origem === 'upload' && !img.ups.length)
      return 'Envie ao menos uma foto.';
    if (img.origem === 'upload' && img.ups.some((u) => u.erro))
      return 'Tire a foto com problema.';
    if (fotosDoPedido(img) > 3) return 'Até 3 fotos no total.';
    // a referência só vale do carrossel SALVO (o servidor confere): saiu de lá, escolher outra
    if (
      img.refOn &&
      img.origem !== 'sem' &&
      !referencias.some((r) => r.url === img.ref)
    )
      return 'Escolha a mídia de referência.';
    const lim = limiteDoPedido(img.origem);
    if (!texto.trim()) return 'Escreva o pedido.';
    if (texto.trim().length > lim)
      return `O pedido passa de ${lim.toLocaleString('pt-BR')} letras.`;
    return null;
  }

  // ── a aba Imagem ──
  function onOrigem(o: Origem) {
    if (img.origem === o) return;
    let sel = img.sel;
    if (o === 'catalogo')
      sel = sel
        .filter((id) => produtos.find((p) => p.id === id)?.imagemUrl)
        .slice(0, 3 - (img.refOn ? 1 : 0));
    if (o === 'sem') sel = sel.slice(0, 1);
    mudar({ origem: o, sel });
  }

  function onProduto(id: string) {
    if (img.origem === 'sem') {
      mudar({ sel: img.sel[0] === id ? [] : [id] });
      return;
    }
    if (img.sel.includes(id)) {
      mudar({ sel: img.sel.filter((x) => x !== id) });
      return;
    }
    if (fotosDoPedido(img) >= 3) {
      setDica(
        `Até 3 fotos no total${img.refOn ? ', contando a referência do carrossel' : ''}.`,
      );
      return;
    }
    mudar({ sel: [...img.sel, id] });
  }

  function onFotos(files: File[]) {
    const livres = Math.max(0, 3 - (img.refOn ? 1 : 0) - img.ups.length);
    let soma = img.ups.reduce((a, u) => a + (u.erro ? 0 : u.file.size), 0);
    const novas = files.slice(0, livres).map((f) => {
      const problema = problemaDaFoto(f, soma);
      if (!problema) soma += f.size;
      return {
        id: novaChave(),
        file: f,
        url: URL.createObjectURL(f),
        erro: problema,
      };
    });
    mudar({ ups: [...img.ups, ...novas] });
    if (files.length > livres)
      setDica(
        `Até 3 fotos no total${img.refOn ? ', contando a referência do carrossel' : ''}: ${files.length - livres} ficaram de fora.`,
      );
  }

  function onTirarFoto(id: string) {
    const u = img.ups.find((x) => x.id === id);
    if (u) URL.revokeObjectURL(u.url);
    mudar({ ups: img.ups.filter((x) => x.id !== id) });
  }

  // ── usar e descartar ──
  function usar(c: CriacaoNaTela) {
    if (!c.url) return;
    const l = legendaAtual;
    onUsar({
      url: c.url,
      tipo: c.tipo === 'gif' ? 'gif' : 'imagem',
      ...(l.kicker.trim() ? { kicker: l.kicker.trim() } : {}),
      ...(l.titulo.trim() ? { titulo: l.titulo.trim() } : {}),
      ...(l.subtitulo.trim() ? { subtitulo: l.subtitulo.trim() } : {}),
    });
    onAviso(
      'Mídia no fim do carrossel. Clique em "Salvar aparência" para os totens receberem.',
    );
    setLegenda(null);
    const prox = feitas.find(
      (x) => x.id !== c.id && !usadas.has(x.url as string),
    );
    if (prox) setAtualId(prox.id);
    else setAberta(false);
  }

  // ── o desenho ──
  const pres = s.podeLigar;
  const estadoDoQuadro = criando
    ? modo === 'video'
      ? 'Criando um movimento…'
      : 'Criando uma imagem…'
    : gav.tipo === 'nao'
      ? 'Ligue o DMS Graph para usar'
      : gav.tipo === 'semperm'
        ? 'Falta permissão no DMS Graph'
        : gav.imagem === 'semfranq'
          ? 'Sem franquia de imagens'
          : gav.imagem === 'esgotada'
            ? 'As imagens do mês acabaram'
            : 'Imagem ou GIF';

  const subtitulo =
    modo === 'video'
      ? `Tema em uso: ${t.nome} · movimento simples (GIF)`
      : `Tema em uso: ${t.nome} · ${formato === '1:1' ? 'quadrado (1:1)' : 'vertical (9:16)'}`;

  const bloqueioGeral = gav.tipo === 'nao' || gav.tipo === 'semperm';
  const bloqueioDaImagem =
    gav.tipo === 'ligado' && gav.imagem !== 'ok' ? gav.imagem : null;
  const porQue = porQueNaoCria();
  const rotulo =
    modo === 'video'
      ? 'Criar movimento'
      : feitas.some((c) => c.tipo === 'imagem')
        ? 'Criar outra'
        : 'Criar imagem';

  const rodape = (
    <div className="space-y-3">
      {!bloqueioGeral && (
        <Franquia modo={modo} gav={gav} bloqueada={!!bloqueioDaImagem} />
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!bloqueioGeral &&
          !(modo === 'imagem' && bloqueioDaImagem) &&
          porQue && (
            <span className="mr-auto text-xs text-muted-foreground">
              {porQue}
            </span>
          )}
        <Button type="button" variant="outline" onClick={() => setAberta(false)}>
          Fechar
        </Button>
        {!bloqueioGeral && !(modo === 'imagem' && bloqueioDaImagem) && (
          <Button
            type="button"
            variant="primary"
            disabled={criando || !!porQue}
            onClick={criar}
          >
            {criando ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : (
              <Sparkles aria-hidden />
            )}
            {criando ? 'Criando…' : rotulo}
          </Button>
        )}
      </div>
    </div>
  );

  const criadas = (
    <Criadas
      criacoes={criacoes}
      criando={criando}
      modo={modo}
      atual={atual}
      onEscolher={setAtualId}
      tema={tema}
      legenda={legendaAtual}
      midias={midias}
      onUsar={usar}
      onDescartar={setConfirmar}
    />
  );

  return (
    <>
      <button
        type="button"
        onClick={() => setAberta(true)}
        className="flex min-h-24 w-40 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-primary/60 p-2 text-center text-xs text-muted-foreground hover:border-primary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Sparkles className="size-5 text-primary" aria-hidden />
        <b className="text-foreground">Criar com IA</b>
        <span>{estadoDoQuadro}</span>
        {pendentes > 0 && (
          <Badge variant="neutral">{pendentes} para usar</Badge>
        )}
      </button>

      <Gaveta
        aberta={aberta}
        onFechar={() => setAberta(false)}
        titulo="Criar com IA"
        subtitulo={subtitulo}
        rodape={rodape}
      >
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label="O que criar"
        >
          {(['imagem', 'video'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={modo === m}
              onClick={() => {
                setModo(m);
                setErro(null);
              }}
              className={cn(
                'rounded-md border px-4 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                modo === m
                  ? 'border-primary bg-primary/15 font-semibold'
                  : 'border-input text-muted-foreground',
              )}
            >
              {m === 'imagem' ? 'Imagem' : 'Vídeo'}
            </button>
          ))}
        </div>

        {bloqueioGeral ? (
          <Bloqueio tipo={gav.tipo} pres={pres} />
        ) : (
          <>
            {erro && (
              <CaixaDeErro
                erro={erro}
                onRepetir={
                  REPETE.includes(erro.motivo) && ultimo
                    ? () => enviar(ultimo)
                    : undefined
                }
              />
            )}
            {modo === 'imagem' && bloqueioDaImagem ? (
              <>
                <Bloqueio
                  tipo={bloqueioDaImagem}
                  pres={pres}
                  total={gav.tipo === 'ligado' ? gav.franquia?.total : undefined}
                />
                {criadas}
              </>
            ) : modo === 'imagem' ? (
              <>
                {criadas}
                <SecaoOrigem
                  e={img}
                  mudar={mudar}
                  produtos={produtos}
                  carregandoProdutos={produtosQ.isLoading}
                  podeCriarSemFoto={
                    gav.tipo === 'ligado' && gav.podeCriarSemFoto
                  }
                  onOrigem={onOrigem}
                  onProduto={onProduto}
                  onFotos={onFotos}
                  onTirarFoto={onTirarFoto}
                />
                {dica && (
                  <p role="status" className="text-xs text-amber-300">
                    {dica}
                  </p>
                )}
                <SecaoReferencia
                  e={img}
                  mudar={mudar}
                  referencias={referencias}
                />
                <SecaoPedido
                  e={img}
                  mudar={mudar}
                  sugestao={sugestao}
                  tema={tema}
                />
                <SecaoFormato
                  formato={formato}
                  onFormato={(f) => mudar({ formato: f })}
                  tema={tema}
                />
                <SecaoLegenda
                  numero={5}
                  legenda={legendaAtual}
                  onLegenda={setLegenda}
                  tema={tema}
                />
              </>
            ) : (
              <>
                {criadas}
                <SecaoComo />
                <SecaoBase
                  aba={aba}
                  onAba={setAba}
                  base={base}
                  onBase={(b) => {
                    setBase(b);
                    setErro(null);
                  }}
                  produtos={produtos}
                  criadas={criacoes}
                  carrossel={referencias}
                />
                <SecaoLegenda
                  numero={3}
                  legenda={legendaAtual}
                  onLegenda={setLegenda}
                  tema={tema}
                />
              </>
            )}
          </>
        )}
      </Gaveta>

      <ConfirmDialog
        aberto={!!confirmar}
        titulo={
          confirmar?.tipo === 'gif'
            ? 'Descartar este GIF?'
            : 'Descartar esta imagem?'
        }
        descricao={
          confirmar?.tipo === 'gif'
            ? 'Não volta, mas não gastou franquia.'
            : 'Já contou na franquia deste mês e não volta.'
        }
        rotuloConfirmar="Descartar"
        onConfirmar={async () => {
          if (!confirmar) return;
          await descartar.mutateAsync(confirmar.id);
          if (atualId === confirmar.id) setAtualId(null);
        }}
        onFechar={() => setConfirmar(null)}
      />
    </>
  );
}

function Bloqueio({
  tipo,
  pres,
  total,
}: {
  tipo: 'nao' | 'semperm' | 'semfranq' | 'esgotada';
  pres: boolean;
  total?: number;
}) {
  const ir = (rotulo: string) =>
    pres ? (
      <Button asChild variant="primary">
        <Link to="/integracoes">{rotulo}</Link>
      </Button>
    ) : (
      <p className="text-sm text-muted-foreground">
        Só o presidente faz isso, em Integrações › DMS Graph.
      </p>
    );
  const m = {
    nao: [
      'O DMS Graph ainda não está ligado ao GoGeM',
      'Para criar imagens com IA, o presidente liga o GoGeM ao DMS Graph da empresa. Enquanto não estiver ligado, nada é criado nem cobrado.',
      ir('Ligar em Integrações'),
    ],
    semperm: [
      'Falta a permissão de editar fotos',
      'O GoGeM está ligado ao DMS Graph sem a permissão de editar fotos, que ele usa para partir das fotos do catálogo e para o GIF.',
      ir('Pedir a permissão em Integrações'),
    ],
    semfranq: [
      'A empresa ainda não tem franquia de imagens',
      'O DMS Graph está ligado, mas a franquia de imagens da empresa não foi liberada. Quem libera é a DMS: fale com o suporte. O GIF continua, na aba "Vídeo".',
      null,
    ],
    esgotada: [
      total
        ? `As ${total} imagens deste mês já foram criadas`
        : 'As imagens deste mês já foram criadas',
      'A franquia renova no dia 1º do mês que vem. O que já está no carrossel continua nos totens; as criadas e não usadas continuam abaixo; o GIF continua, na aba "Vídeo".',
      null,
    ],
  }[tipo] as [string, string, React.ReactNode];
  return (
    <div className="space-y-2 rounded-lg border border-border p-4">
      <AlertCircle className="size-6 text-amber-300" aria-hidden />
      <h3 className="font-display font-semibold">{m[0]}</h3>
      <p className="text-sm text-muted-foreground">{m[1]}</p>
      {m[2]}
    </div>
  );
}

function CaixaDeErro({
  erro,
  onRepetir,
}: {
  erro: { motivo: MotivoDaRecusa; mensagem: string };
  onRepetir?: () => void;
}) {
  const classe =
    'space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm';
  if (erro.motivo === 'recusa')
    return (
      <div role="alert" className={classe}>
        <b>O criador recusou este pedido.</b> Nada foi descontado da franquia.
        Mude o pedido abaixo e tente de novo.
      </div>
    );
  if (REPETE.includes(erro.motivo))
    return (
      <div role="alert" className={classe}>
        <p>
          <b>
            {erro.motivo === 'graph' || !erro.mensagem
              ? 'Não deu para falar com o DMS Graph agora.'
              : erro.mensagem}
          </b>{' '}
          {erro.motivo === 'graph' && 'Nada foi descontado da franquia.'}
        </p>
        {onRepetir && (
          <p>
            <button
              type="button"
              className="font-semibold text-primary underline"
              onClick={onRepetir}
            >
              Tentar de novo
            </button>{' '}
            <span className="text-xs text-muted-foreground">
              — com o mesmo pedido: se ficou pronto do outro lado, aparece aqui
              sem contar duas vezes.
            </span>
          </p>
        )}
      </div>
    );
  return (
    <div role="alert" className={classe}>
      {erro.mensagem || 'Não deu para criar com este pedido.'}
    </div>
  );
}

function Franquia({
  modo,
  gav,
  bloqueada,
}: {
  modo: 'imagem' | 'video';
  gav: SituacaoDaGaveta;
  bloqueada: boolean;
}) {
  if (modo === 'video')
    return (
      <p className="text-xs text-muted-foreground">
        Sem IA e sem franquia: o GIF sai em poucos segundos.
      </p>
    );
  if (gav.tipo !== 'ligado' || bloqueada) return null;
  const f = gav.franquia;
  if (!f)
    return (
      <p className="text-xs text-muted-foreground">
        Não deu para ler a franquia agora: o DMS Graph confere ao criar. Cada
        imagem conta 1 (cerca de R$ 0,30); recusada ou com falha não conta.
      </p>
    );
  const pct = Math.min(100, Math.round((f.usados / Math.max(1, f.total)) * 100));
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
        <span>
          <b>
            {f.usados} de {f.total}
          </b>{' '}
          imagens neste mês
        </span>
        <span className="text-muted-foreground">
          franquia da empresa no DMS Graph
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Franquia de imagens do mês"
        aria-valuemin={0}
        aria-valuemax={f.total}
        aria-valuenow={f.usados}
        className="h-2 overflow-hidden rounded-full bg-secondary"
      >
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">
        Cada imagem conta 1 (cerca de R$ 0,30). Recusada ou com falha não
        conta.
      </p>
    </div>
  );
}
