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
  DURACOES,
  PEDIDO_DE_VIDEO_MAX,
  TRECHO_MIN_SEGUNDOS,
  VIDEO_MAX_SEGUNDOS,
  estaNoCarrossel,
  imagemDaCriacao,
  legendaSugerida,
  limiteDoPedido,
  montarPedido,
  montarPedidoDeVideo,
  motivoDoVideoDaLoja,
  motivoDoVideoIa,
  novaChave,
  problemaDaFoto,
  problemaDoVideo,
  recusaDe,
  situacaoDaGaveta,
  temaDe,
  trechoInicial,
  useAjustarVideoDaLoja,
  useCriacoes,
  useCriarGif,
  useCriarImagem,
  useCriarVideo,
  useDescartarCriacao,
  type BaseDoGif,
  type CriacaoNaTela,
  type DuracaoDoVideo,
  type Legenda,
  type MotivoDaRecusa,
  type Origem,
  type PedidoDeImagem,
  type PedidoDeVideo,
  type PedidoDeVideoDaLoja,
  type SituacaoDaGaveta,
} from '@/lib/criar-com-ia';
import {
  graphKeys,
  useSituacaoDoGraph,
  type SituacaoDoGraph,
} from '@/lib/graph';
import { cn } from '@/lib/utils';
import { CRIANDO, Criadas } from './criadas';
import {
  ESTADO_INICIAL,
  VIDEO_INICIAL,
  fotosDoPedido,
  type ComoFazerOVideo,
  type EstadoDaImagem,
  type EstadoDoVideo,
  type FotoEscolhida,
  type VideoEscolhido,
} from './estado';
import { SecaoBase, type AbaDaBase } from './secoes-gif';
import {
  SecaoFormato,
  SecaoLegenda,
  SecaoOrigem,
  SecaoPedido,
  SecaoReferencia,
} from './secoes-imagem';
import {
  SecaoComo,
  SecaoDuracao,
  SecaoFormatoDoVideo,
  SecaoMovimento,
  SecaoVideoDaLoja,
} from './secoes-video';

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
  | { tipo: 'gif'; base: BaseDoGif; chave: string }
  | { tipo: 'video'; dados: PedidoDeVideo }
  | { tipo: 'loja'; dados: PedidoDeVideoDaLoja; video: File };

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
  const criarVideo = useCriarVideo();
  const ajustarVideo = useAjustarVideoDaLoja();
  const descartar = useDescartarCriacao();
  const t = temaDe(tema);
  const formatoDaLoja: '9:16' | '1:1' = t.formato === '1:1' ? '1:1' : '9:16';

  const [aberta, setAberta] = React.useState(false);
  const abertaRef = React.useRef(aberta);
  abertaRef.current = aberta;
  const avisoRef = React.useRef(onAviso);
  avisoRef.current = onAviso;
  const [modo, setModo] = React.useState<'imagem' | 'video'>('imagem');
  const [img, setImg] = React.useState<EstadoDaImagem>(ESTADO_INICIAL);
  const [vid, setVid] = React.useState<EstadoDoVideo>(VIDEO_INICIAL);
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

  // as prévias das fotos e do vídeo escolhidos saem da memória quando a tela sai
  const fotosRef = React.useRef<FotoEscolhida[]>([]);
  fotosRef.current = img.ups;
  const videoRef = React.useRef<VideoEscolhido | null>(null);
  videoRef.current = vid.arquivo;
  React.useEffect(
    () => () => {
      fotosRef.current.forEach((u) => URL.revokeObjectURL(u.url));
      if (videoRef.current) URL.revokeObjectURL(videoRef.current.url);
    },
    [],
  );

  // o vídeo roda no DMS Graph depois da resposta: quando termina (a lista relida mostra), avisa —
  // com a gaveta fechada, na frase abaixo do carrossel
  const acompanhando = React.useRef(new Set<string>());
  React.useEffect(() => {
    if (!criacoesQ.data) return;
    for (const c of criacoesQ.data.criacoes) {
      if (c.situacao === 'criando') {
        acompanhando.current.add(c.id);
        continue;
      }
      if (!acompanhando.current.delete(c.id)) continue;
      setAtualId(c.id);
      if (abertaRef.current) continue;
      avisoRef.current(
        c.situacao === 'feita'
          ? 'O vídeo ficou pronto: está em "Criar com IA" › Criadas com IA.'
          : 'O vídeo não ficou pronto: abra "Criar com IA" para ver o motivo.',
      );
    }
  }, [criacoesQ.data]);

  const mudar = (p: Partial<EstadoDaImagem>) => {
    setDica(null);
    setImg((e) => ({ ...e, ...p }));
  };
  const mudarVideo = (p: Partial<EstadoDoVideo>) =>
    setVid((e) => ({ ...e, ...p }));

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

  // ── o vídeo: a forma que não pode agora cai no movimento simples ──
  const motivoIa = motivoDoVideoIa(gav);
  const motivoLoja = motivoDoVideoDaLoja(gav);
  const como: ComoFazerOVideo =
    (vid.como === 'ia' && motivoIa) || (vid.como === 'seu' && motivoLoja)
      ? 'gif'
      : vid.como;
  const produtoDaBase =
    base?.tipo === 'produto'
      ? (produtos.find((p) => p.id === base.id) ?? null)
      : null;
  const sugestaoDoVideo = montarPedidoDeVideo({
    tema,
    duracao: vid.duracao,
    produto: produtoDaBase,
    detalhes: vid.detalhes,
  });
  const textoDoVideo = vid.editado ? vid.texto : sugestaoDoVideo;
  const franquiaVideo = gav.tipo === 'ligado' ? gav.franquiaVideo : null;

  const produtoDaLegenda =
    modo === 'imagem'
      ? img.origem === 'upload'
        ? null
        : (escolhidos[0] ?? null)
      : como === 'seu'
        ? null
        : produtoDaBase;
  const midiaDaBase =
    modo === 'video' && como !== 'seu' && base?.tipo === 'carrossel'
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
  const visiveis = criacoes.filter(
    (c) =>
      (c.situacao === 'feita' && !!imagemDaCriacao(c)) ||
      c.situacao === 'falhou',
  );
  const feitas = visiveis.filter((c) => c.situacao === 'feita');
  const usada = (c: CriacaoNaTela) => estaNoCarrossel(c, midias);
  const pendentes = feitas.filter((c) => !usada(c)).length;
  const atual =
    visiveis.find((c) => c.id === atualId) ??
    feitas.find((c) => !usada(c)) ??
    feitas[0] ??
    visiveis[0] ??
    null;
  const mensagemCriando = criarImagem.isPending
    ? CRIANDO.imagem
    : criarGif.isPending
      ? CRIANDO.gif
      : criarVideo.isPending
        ? CRIANDO.videoIa
        : ajustarVideo.isPending
          ? CRIANDO.videoDaLoja
          : null;
  const criando = mensagemCriando !== null;
  const videoNoGraph = criacoes.some(
    (c) => c.tipo === 'video' && c.situacao === 'criando',
  );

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
    // o vídeo volta "criando": o aviso sai quando a lista mostrar o fim
    if (r.criacao.situacao === 'criando') {
      acompanhando.current.add(r.criacao.id);
      return;
    }
    if (!abertaRef.current)
      onAviso('Ficou pronto: está em "Criar com IA" › Criadas com IA.');
  }

  function enviar(p: Pedido) {
    setUltimo(p);
    setErro(null);
    const fim = { onSuccess: pronto, onError: tratarErro };
    if (p.tipo === 'imagem')
      criarImagem.mutate({ dados: p.dados, fotos: p.fotos }, fim);
    else if (p.tipo === 'gif')
      criarGif.mutate({ base: p.base, chave: p.chave }, fim);
    else if (p.tipo === 'video') criarVideo.mutate(p.dados, fim);
    else ajustarVideo.mutate({ dados: p.dados, video: p.video }, fim);
  }

  function criar() {
    if (modo === 'video') {
      if (como === 'seu') {
        if (!vid.arquivo) return;
        enviar({
          tipo: 'loja',
          dados: {
            inicio: vid.inicio,
            fim: vid.fim,
            encaixe: vid.encaixe,
            formato: formatoDaLoja,
            chave: novaChave(),
          },
          video: vid.arquivo.file,
        });
        return;
      }
      if (!base) return;
      if (como === 'ia')
        enviar({
          tipo: 'video',
          dados: {
            base,
            pedido: textoDoVideo.trim(),
            duracao: vid.duracao,
            chave: novaChave(),
          },
        });
      else enviar({ tipo: 'gif', base, chave: novaChave() });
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
    if (modo === 'video') {
      if (como === 'seu') {
        const a = vid.arquivo;
        if (!a) return 'Escolha um vídeo.';
        if (a.erro) return 'Tire o vídeo com problema.';
        if (a.segundos === null) return 'Lendo a duração…';
        if (Math.round((vid.fim - vid.inicio) * 10) / 10 < TRECHO_MIN_SEGUNDOS)
          return 'Escolha um trecho de ao menos 1 s.';
        return null;
      }
      if (!base) return 'Escolha a imagem de partida.';
      if (como === 'gif') return null;
      if (
        franquiaVideo &&
        franquiaVideo.usados + vid.duracao > franquiaVideo.total
      )
        return 'Faltam segundos na franquia do mês.';
      if (!textoDoVideo.trim()) return 'Escreva o pedido.';
      if (textoDoVideo.trim().length > PEDIDO_DE_VIDEO_MAX)
        return `O pedido passa de ${PEDIDO_DE_VIDEO_MAX.toLocaleString('pt-BR')} letras.`;
      return null;
    }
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

  // ── o vídeo da loja ──
  function onVideo(f: File) {
    if (vid.arquivo) URL.revokeObjectURL(vid.arquivo.url);
    mudarVideo({
      arquivo: {
        file: f,
        url: URL.createObjectURL(f),
        erro: problemaDoVideo(f),
        segundos: null,
      },
      inicio: 0,
      fim: 0,
    });
  }

  function onTirarVideo() {
    if (vid.arquivo) URL.revokeObjectURL(vid.arquivo.url);
    mudarVideo({ arquivo: null, inicio: 0, fim: 0 });
  }

  /** A duração que o navegador leu (só vale para o vídeo que ainda está escolhido). */
  function onDuracaoLida(url: string, s: number) {
    setVid((e) => {
      const a = e.arquivo;
      if (!a || a.url !== url || a.segundos !== null || a.erro) return e;
      if (!Number.isFinite(s) || s <= 0)
        return {
          ...e,
          arquivo: {
            ...a,
            erro: 'Não deu para ler a duração deste vídeo. Envie em MP4.',
          },
        };
      if (s > VIDEO_MAX_SEGUNDOS)
        return {
          ...e,
          arquivo: { ...a, segundos: s, erro: 'Passa de 3 minutos' },
        };
      return { ...e, arquivo: { ...a, segundos: s }, ...trechoInicial(s) };
    });
  }

  // ── usar e descartar ──
  function usar(c: CriacaoNaTela) {
    const capa = imagemDaCriacao(c);
    if (!capa || (c.tipo === 'video' && !c.url)) return;
    const l = legendaAtual;
    onUsar({
      url: capa,
      tipo: c.tipo === 'video' ? 'video' : c.tipo === 'gif' ? 'gif' : 'imagem',
      ...(c.tipo === 'video' ? { video: c.url as string } : {}),
      ...(l.kicker.trim() ? { kicker: l.kicker.trim() } : {}),
      ...(l.titulo.trim() ? { titulo: l.titulo.trim() } : {}),
      ...(l.subtitulo.trim() ? { subtitulo: l.subtitulo.trim() } : {}),
    });
    onAviso(
      'Mídia no fim do carrossel. Clique em "Salvar aparência" para os totens receberem.',
    );
    setLegenda(null);
    const prox = feitas.find((x) => x.id !== c.id && !usada(x));
    if (prox) setAtualId(prox.id);
    else setAberta(false);
  }

  // ── o desenho ──
  const pres = s.podeLigar;
  const estadoDoQuadro = criarImagem.isPending
    ? 'Criando uma imagem…'
    : criarGif.isPending
      ? 'Criando um movimento…'
      : ajustarVideo.isPending
        ? 'Ajustando o vídeo…'
        : criarVideo.isPending || videoNoGraph
          ? 'Criando um vídeo…'
          : gav.tipo === 'nao'
            ? 'Ligue o DMS Graph para usar'
            : gav.tipo === 'semperm'
              ? 'Falta permissão no DMS Graph'
              : gav.imagem === 'semfranq'
                ? 'Sem franquia de imagens'
                : gav.imagem === 'esgotada'
                  ? 'As imagens do mês acabaram'
                  : 'Imagem ou vídeo';

  const subtitulo =
    modo === 'imagem'
      ? `Tema em uso: ${t.nome} · ${formato === '1:1' ? 'quadrado (1:1)' : 'vertical (9:16)'}`
      : como === 'gif'
        ? `Tema em uso: ${t.nome} · movimento simples (GIF)`
        : como === 'ia'
          ? `Tema em uso: ${t.nome} · vídeo vertical (9:16)`
          : `Tema em uso: ${t.nome} · vídeo ${formatoDaLoja === '1:1' ? 'quadrado (1:1)' : 'vertical (9:16)'}`;

  const bloqueioGeral = gav.tipo === 'nao' || gav.tipo === 'semperm';
  const bloqueioDaImagem =
    gav.tipo === 'ligado' && gav.imagem !== 'ok' ? gav.imagem : null;
  const porQue = porQueNaoCria();
  const rotulo =
    modo === 'video'
      ? { ia: 'Criar vídeo', gif: 'Criar movimento', seu: 'Ajustar vídeo' }[
          como
        ]
      : feitas.some((c) => c.tipo === 'imagem')
        ? 'Criar outra'
        : 'Criar imagem';

  const rodape = (
    <div className="space-y-3">
      {!bloqueioGeral && (
        <Franquia
          modo={modo}
          como={como}
          duracao={vid.duracao}
          gav={gav}
          bloqueada={!!bloqueioDaImagem}
        />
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
      mensagemCriando={mensagemCriando}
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
                <SecaoComo
                  como={como}
                  onComo={(c) => {
                    mudarVideo({ como: c });
                    setErro(null);
                  }}
                  motivoIa={motivoIa}
                  motivoLoja={motivoLoja}
                />
                {como === 'seu' ? (
                  <SecaoVideoDaLoja
                    v={vid}
                    mudar={mudarVideo}
                    formato={formatoDaLoja}
                    onArquivo={onVideo}
                    onTirar={onTirarVideo}
                    onDuracaoLida={onDuracaoLida}
                  />
                ) : (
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
                    gif={como === 'gif'}
                  />
                )}
                {como === 'ia' && (
                  <>
                    <SecaoMovimento
                      v={vid}
                      mudar={mudarVideo}
                      sugestao={sugestaoDoVideo}
                      tema={tema}
                    />
                    <SecaoDuracao
                      duracao={vid.duracao}
                      onDuracao={(d: DuracaoDoVideo) =>
                        mudarVideo({ duracao: d })
                      }
                      resta={
                        franquiaVideo
                          ? Math.max(
                              0,
                              franquiaVideo.total - franquiaVideo.usados,
                            )
                          : null
                      }
                    />
                    <SecaoFormatoDoVideo tema={tema} />
                  </>
                )}
                <SecaoLegenda
                  numero={como === 'ia' ? 6 : 3}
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
        titulo={confirmar ? tituloDoDescarte(confirmar) : ''}
        descricao={confirmar ? descricaoDoDescarte(confirmar) : ''}
        rotuloConfirmar={
          confirmar?.situacao === 'falhou' ? 'Tirar' : 'Descartar'
        }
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

function tituloDoDescarte(c: CriacaoNaTela): string {
  if (c.tipo === 'video')
    return c.situacao === 'falhou'
      ? 'Tirar este vídeo da lista?'
      : 'Descartar este vídeo?';
  return c.tipo === 'gif' ? 'Descartar este GIF?' : 'Descartar esta imagem?';
}

function descricaoDoDescarte(c: CriacaoNaTela): string {
  if (c.tipo === 'video') {
    if (c.situacao === 'falhou')
      return 'O vídeo não ficou pronto e não contou na franquia.';
    return c.contaNaFranquia
      ? 'Já contou na franquia de vídeo deste mês e não volta.'
      : 'Não volta, mas não gastou franquia.';
  }
  return c.tipo === 'gif'
    ? 'Não volta, mas não gastou franquia.'
    : 'Já contou na franquia deste mês e não volta.';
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
      'Para criar imagens e vídeos com IA, o presidente liga o GoGeM ao DMS Graph da empresa. Enquanto não estiver ligado, nada é criado nem cobrado.',
      ir('Ligar em Integrações'),
    ],
    semperm: [
      'Falta a permissão de editar fotos',
      'O GoGeM está ligado ao DMS Graph sem a permissão de editar fotos, que ele usa para partir das fotos do catálogo e para o GIF.',
      ir('Pedir a permissão em Integrações'),
    ],
    semfranq: [
      'A empresa ainda não tem franquia de imagens',
      'O DMS Graph está ligado, mas a franquia de imagens da empresa não foi liberada. Quem libera é a DMS: fale com o suporte. O GIF e o vídeo da loja continuam, na aba "Vídeo".',
      null,
    ],
    esgotada: [
      total
        ? `As ${total} imagens deste mês já foram criadas`
        : 'As imagens deste mês já foram criadas',
      'A franquia renova no dia 1º do mês que vem. O que já está no carrossel continua nos totens; as criadas e não usadas continuam abaixo; o GIF e o vídeo da loja continuam, na aba "Vídeo".',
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
  como,
  duracao,
  gav,
  bloqueada,
}: {
  modo: 'imagem' | 'video';
  como: ComoFazerOVideo;
  duracao: DuracaoDoVideo;
  gav: SituacaoDaGaveta;
  bloqueada: boolean;
}) {
  if (modo === 'video' && como !== 'ia')
    return (
      <p className="text-xs text-muted-foreground">
        {como === 'gif'
          ? 'Sem IA e sem franquia: o GIF sai em poucos segundos.'
          : 'Sem IA e sem franquia: o DMS Graph corta, ajusta e comprime.'}
      </p>
    );
  if (modo === 'video') return <FranquiaDeVideo gav={gav} duracao={duracao} />;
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

/** Os segundos de vídeo do mês (a franquia de vídeo conta em segundos) e o preço deste vídeo. */
function FranquiaDeVideo({
  gav,
  duracao,
}: {
  gav: SituacaoDaGaveta;
  duracao: DuracaoDoVideo;
}) {
  const preco = DURACOES.find((d) => d.segundos === duracao)?.preco;
  const este = `Este vídeo: ${duracao} s, cerca de R$ ${preco}. Recusado ou com falha não conta.`;
  const f = gav.tipo === 'ligado' ? gav.franquiaVideo : null;
  if (!f)
    return (
      <p className="text-xs text-muted-foreground">
        Não deu para ler a franquia de vídeo agora: o DMS Graph confere ao
        criar. {este}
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
          segundos de vídeo neste mês
        </span>
        <span className="text-muted-foreground">
          franquia da empresa no DMS Graph
        </span>
      </div>
      <div
        role="progressbar"
        aria-label="Franquia de vídeo do mês"
        aria-valuemin={0}
        aria-valuemax={f.total}
        aria-valuenow={f.usados}
        className="h-2 overflow-hidden rounded-full bg-secondary"
      >
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">{este}</p>
    </div>
  );
}
