import 'package:flutter/widgets.dart';
import 'package:flutter_cache_manager/flutter_cache_manager.dart';
import 'package:video_player/video_player.dart';

import 'midia_do_carrossel.dart';

/// O tocador do carrossel no Android (G3): o arquivo pelo cache do app — o mesmo das fotos,
/// baixado uma vez e tocado do disco nas voltas seguintes — e o `video_player` (ExoPlayer),
/// sempre mudo (V4). Ligado no `main.dart`; os testes usam um dublê.
///
/// Só este arquivo conhece o `video_player`: o resto do app fala com [TocadorDeVideo].
class TocadorVideoPlayer implements TocadorDeVideo {
  TocadorVideoPlayer(this.url);

  final String url;
  VideoPlayerController? _c;
  VoidCallback? _ouvinte;
  bool _fechado = false;
  bool _avisou = false;

  @override
  Future<void> preparar() async {
    final arquivo = await DefaultCacheManager().getSingleFile(url);
    if (_fechado) return;
    final c = VideoPlayerController.file(arquivo);
    _c = c;
    try {
      await c.initialize();
    } catch (_) {
      _c = null;
      await c.dispose();
      rethrow;
    }
    if (_fechado) {
      _c = null;
      await c.dispose();
      return;
    }
    await c.setVolume(0);
  }

  @override
  Size get tamanho => _c?.value.size ?? Size.zero;

  @override
  Duration get duracao => _c?.value.duration ?? Duration.zero;

  @override
  Widget quadro() {
    final c = _c;
    return c == null ? const SizedBox.shrink() : VideoPlayer(c);
  }

  @override
  Future<void> tocar({
    required bool repetir,
    required VoidCallback aoTerminar,
    required VoidCallback aoFalhar,
  }) async {
    final c = _c;
    if (c == null || _fechado) return;
    await c.setLooping(repetir);
    void ouvir() {
      if (_fechado || _avisou) return;
      final v = c.value;
      if (v.hasError) {
        _avisou = true;
        aoFalhar();
        return;
      }
      // Fim: parado e na ponta (o ExoPlayer para um pouco antes da duração exata).
      if (!repetir &&
          !v.isPlaying &&
          v.duration > Duration.zero &&
          v.position >= v.duration - const Duration(milliseconds: 300)) {
        _avisou = true;
        aoTerminar();
      }
    }

    _ouvinte = ouvir;
    c.addListener(ouvir);
    await c.seekTo(Duration.zero);
    await c.play();
  }

  @override
  Future<void> fechar() async {
    if (_fechado) return;
    _fechado = true;
    final c = _c;
    if (c == null) return;
    final o = _ouvinte;
    if (o != null) c.removeListener(o);
    // Ainda preparando: o `preparar` solta o controlador quando terminar.
    if (!c.value.isInitialized) return;
    _c = null;
    await c.dispose();
  }
}
