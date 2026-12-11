import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/widgets.dart';

import '../../../data/catalog/aparencia.dart';

/// O vídeo do carrossel do descanso (G3 do "Criar com IA" — docs/graph-carrossel/plano.md).
///
/// Regras (V4–V6):
/// - o vídeo toca MUDO, do começo ao fim, e então passa para a próxima mídia; o intervalo do
///   painel vale para as fotos;
/// - por baixo fica sempre a CAPA (a `url` da mídia): ela aparece enquanto o vídeo carrega,
///   se ele falhar, no totem fraco, com "Animações: Desligado" e onde não há tocador (Windows);
/// - o vídeo que falhou não é tentado de novo por [esperaDepoisDaFalha] — o carrossel segue
///   com a capa, sem baixar o mesmo arquivo a cada volta.

/// O tocador de UM vídeo. O de verdade (`video_player`, com o arquivo guardado pelo
/// `flutter_cache_manager`) mora em `tocador_video_player.dart` e é ligado no `main.dart`, só
/// no Android; nos testes, um dublê.
abstract class TocadorDeVideo {
  /// Baixa (ou pega do cache) e prepara o primeiro quadro. Falha = exceção.
  Future<void> preparar();

  /// O tamanho do quadro, depois de [preparar].
  Size get tamanho;

  /// A duração, depois de [preparar].
  Duration get duracao;

  /// O quadro do vídeo, para pôr na tela.
  Widget quadro();

  /// Começa do início, mudo. `repetir`: a única mídia do carrossel fica em volta.
  /// [aoTerminar] e [aoFalhar] são chamados no máximo uma vez cada.
  Future<void> tocar({
    required bool repetir,
    required VoidCallback aoTerminar,
    required VoidCallback aoFalhar,
  });

  /// Para e solta o decodificador. Pode ser chamado mais de uma vez.
  Future<void> fechar();
}

typedef AbrirTocador = TocadorDeVideo Function(String url);

/// O que a [MidiaDoCarrossel] da vez avisa ao carrossel ([CarrosselComVideo.chamadasDaVez]).
typedef ChamadasDoVideo = ({
  ValueChanged<Duration> aoComecar,
  VoidCallback aoTerminar,
  VoidCallback aoFalhar,
});

/// Quem abre o vídeo neste aparelho. Nulo = só a capa (Windows e os testes sem dublê).
AbrirTocador? abrirTocadorDeVideo;

/// Quanto a mídia espera o vídeo ficar pronto (o primeiro download pode demorar). Passou: a capa
/// fica, sem marcar falha — o download segue no cache e a volta seguinte toca do disco.
const esperaPeloVideo = Duration(seconds: 30);

/// Quanto o CARROSSEL espera o vídeo começar antes de passar para a próxima mídia: o intervalo
/// das fotos, com o mínimo de [esperaMinimaNoCarrossel].
const esperaMinimaNoCarrossel = Duration(seconds: 10);

/// Folga depois da duração do vídeo: se o "terminou" não vier (travou no meio), segue.
const folgaDoVideo = Duration(seconds: 2);

/// Quanto tempo um vídeo que falhou fica só com a capa.
const esperaDepoisDaFalha = Duration(minutes: 30);

final Map<String, DateTime> _falhas = {};

/// O relógio das falhas — trocado nos testes.
@visibleForTesting
DateTime Function() relogioDoVideo = DateTime.now;

/// Esquece as falhas (testes).
@visibleForTesting
void esquecerFalhasDoVideo() => _falhas.clear();

bool _falhouHaPouco(String url) {
  final quando = _falhas[url];
  if (quando == null) return false;
  if (relogioDoVideo().difference(quando) < esperaDepoisDaFalha) return true;
  _falhas.remove(url);
  return false;
}

/// O carrossel vai TENTAR tocar o vídeo desta mídia agora? (a mesma régua da [MidiaDoCarrossel]).
bool vaiTocarVideo(DescansoMidia? m, {required bool tocaVideo}) =>
    m != null && m.ehVideo && tocaVideo && abrirTocadorDeVideo != null && !_falhouHaPouco(m.video!);

/// Uma mídia do carrossel: a [capa] (cada tema desenha a foto do seu jeito) e, por cima, o
/// vídeo quando ele está pronto para tocar.
class MidiaDoCarrossel extends StatefulWidget {
  const MidiaDoCarrossel({
    super.key,
    required this.midia,
    required this.capa,
    required this.tocaVideo,
    this.repetir = false,
    this.encaixe = BoxFit.cover,
    this.aoComecar,
    this.aoTerminar,
    this.aoFalhar,
  });

  final DescansoMidia midia;
  final Widget capa;

  /// `Movimento.video` — falso: só a capa.
  final bool tocaVideo;

  /// A única mídia do carrossel: o vídeo fica em volta.
  final bool repetir;
  final BoxFit encaixe;

  /// O vídeo começou, com a duração dele.
  final ValueChanged<Duration>? aoComecar;
  final VoidCallback? aoTerminar;

  /// Não carregou, passou de [esperaPeloVideo] ou quebrou no meio: a capa fica.
  final VoidCallback? aoFalhar;

  @override
  State<MidiaDoCarrossel> createState() => _MidiaDoCarrosselState();
}

class _MidiaDoCarrosselState extends State<MidiaDoCarrossel> {
  TocadorDeVideo? _tocador;
  bool _tocando = false;

  /// Cada abertura tem a sua vez: a resposta de uma abertura antiga (mídia trocada,
  /// tela fechada) não mexe em nada.
  int _vez = 0;

  @override
  void initState() {
    super.initState();
    _abrir();
  }

  @override
  void didUpdateWidget(covariant MidiaDoCarrossel old) {
    super.didUpdateWidget(old);
    if (!old.midia.mesmaMidia(widget.midia) || old.tocaVideo != widget.tocaVideo) {
      _fechar();
      _abrir();
    }
  }

  @override
  void dispose() {
    _fechar();
    super.dispose();
  }

  void _fechar() {
    _vez++;
    final t = _tocador;
    _tocador = null;
    _tocando = false;
    if (t != null) unawaited(t.fechar().catchError((Object _) {}));
  }

  Future<void> _abrir() async {
    final m = widget.midia;
    if (!vaiTocarVideo(m, tocaVideo: widget.tocaVideo)) return;
    final vez = ++_vez;
    final url = m.video!;
    // Fora da construção da tela: as chamadas ao tema nunca caem no meio de um build.
    await Future<void>.value();
    if (!mounted || vez != _vez) return;
    final TocadorDeVideo t;
    try {
      t = abrirTocadorDeVideo!(url);
    } catch (_) {
      _falhou(vez, url);
      return;
    }
    _tocador = t;
    try {
      await t.preparar().timeout(esperaPeloVideo);
      if (!mounted || vez != _vez) return;
      await t.tocar(
        repetir: widget.repetir,
        aoTerminar: () {
          if (mounted && vez == _vez) widget.aoTerminar?.call();
        },
        aoFalhar: () => _falhou(vez, url),
      );
      if (!mounted || vez != _vez) return;
      setState(() => _tocando = true);
      widget.aoComecar?.call(t.duracao);
    } on TimeoutException {
      _falhou(vez, url, marcar: false);
    } catch (_) {
      _falhou(vez, url);
    }
  }

  /// `marcar: false` = só demorou (o primeiro download): não guarda como falha.
  void _falhou(int vez, String url, {bool marcar = true}) {
    if (vez != _vez) return;
    if (marcar) _falhas[url] = relogioDoVideo();
    if (!mounted) return;
    _fechar();
    setState(() {});
    widget.aoFalhar?.call();
  }

  @override
  Widget build(BuildContext context) {
    final t = _tocador;
    return Stack(fit: StackFit.expand, children: [
      widget.capa,
      if (_tocando && t != null)
        ClipRect(
          child: FittedBox(
            key: const ValueKey('video-do-carrossel'),
            fit: widget.encaixe,
            child: SizedBox(
              width: t.tamanho.width <= 0 ? 1 : t.tamanho.width,
              height: t.tamanho.height <= 0 ? 1 : t.tamanho.height,
              child: t.quadro(),
            ),
          ),
        ),
    ]);
  }
}

/// A vez de cada mídia do carrossel (V5): foto pelo intervalo do painel; vídeo até o fim.
///
/// O tema chama [agendarVez] no `initState` (e quando as mídias mudam), [pararVez] no
/// `dispose`, e passa à [MidiaDoCarrossel] da vez as chamadas de [chamadasDaVez]. As chamadas
/// de uma vez antiga (a mídia que está saindo na transição) não mexem na vez de agora.
mixin CarrosselComVideo<T extends StatefulWidget> on State<T> {
  Timer? _proxima;
  int _geracao = 0;

  /// Quantas mídias giram (menos de 2: não gira).
  int get totalDeMidias;

  /// O intervalo das fotos, em segundos (o painel manda de 2 a 60).
  int get intervaloDasFotos;

  /// A mídia da vez.
  DescansoMidia? get midiaDaVez;

  /// `Movimento.video` do tema.
  bool get tocaVideoNoCarrossel;

  /// O carrossel pode girar agora? (ex.: o Estúdio para no bloqueio e sem animação).
  bool get carrosselGira => true;

  /// Avança o índice (com `setState`).
  void proximaMidia();

  Duration get _intervalo => Duration(seconds: math.max(2, intervaloDasFotos));

  bool get _gira => mounted && carrosselGira && totalDeMidias >= 2;

  /// (Re)começa a contar a vez da mídia atual.
  void agendarVez() {
    _proxima?.cancel();
    _proxima = null;
    _geracao++;
    if (!_gira) return;
    final g = _geracao;
    final espera = vaiTocarVideo(midiaDaVez, tocaVideo: tocaVideoNoCarrossel)
        ? (_intervalo > esperaMinimaNoCarrossel ? _intervalo : esperaMinimaNoCarrossel)
        : _intervalo;
    _proxima = Timer(espera, () => _passar(g));
  }

  void pararVez() {
    _proxima?.cancel();
    _proxima = null;
    _geracao++;
  }

  void _passar(int g) {
    if (!_gira || g != _geracao) return;
    proximaMidia();
    agendarVez();
  }

  /// As chamadas para a [MidiaDoCarrossel] da vez.
  ChamadasDoVideo get chamadasDaVez {
    final g = _geracao;
    return (
      aoComecar: (d) {
        if (!_gira || g != _geracao) return;
        _proxima?.cancel();
        _proxima = Timer(d + folgaDoVideo, () => _passar(g));
      },
      aoTerminar: () => _passar(g),
      aoFalhar: () {
        if (!_gira || g != _geracao) return;
        _proxima?.cancel();
        _proxima = Timer(_intervalo, () => _passar(g));
      },
    );
  }
}
