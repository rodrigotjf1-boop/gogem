import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/app.dart';
import 'package:gogem_kiosk/core/hardware/hardware_profile.dart';
import 'package:gogem_kiosk/core/router.dart';
import 'package:gogem_kiosk/data/catalog/aparencia.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart' show aparenciaProvider;
import 'package:gogem_kiosk/features/templates/comum/midia_do_carrossel.dart';
import 'package:gogem_kiosk/features/templates/kiosk_template.dart';
import 'package:gogem_kiosk/features/templates/movimento.dart';

/// O vídeo do carrossel do descanso (G3 do "Criar com IA", docs/graph-carrossel/plano.md):
/// V4 mudo, V5 o vídeo toca até o fim e o intervalo vale para as fotos, V6 a capa no lugar
/// quando não toca. O tocador de verdade (`video_player`) só existe no aparelho: aqui, um
/// dublê que o teste comanda (preparou, terminou, falhou).
///
/// Com animação ligada, NUNCA `pumpAndSettle` (os temas têm laços): pumps de duração fixa.

const _capa = 'https://x/capa-a.jpg';
const _mp4 = 'https://x/video-a.mp4';
const _foto = 'https://x/foto-b.jpg';

const _video = DescansoMidia(url: _capa, video: _mp4, titulo: 'Smash na chapa');
const _fotoB = DescansoMidia(url: _foto, titulo: 'Combo da casa');

/// Com animação e com o vídeo liberado (perfil forte).
const _comVideo = Movimento(anima: true, particulas: false, blur: false, video: true);

/// O perfil fraco: anima, mas mostra a capa.
const _semVideo = Movimento(anima: true, particulas: false, blur: false);

enum _Preparo { ok, falha, nunca }

class _Dubles {
  final abertos = <_Duble>[];
  _Preparo preparo = _Preparo.ok;
  Duration duracao = const Duration(seconds: 4);
}

class _Duble implements TocadorDeVideo {
  _Duble(this.url, this.d);
  final String url;
  final _Dubles d;
  bool fechado = false;
  bool? repetiu;
  VoidCallback? _terminar;
  VoidCallback? _falhar;

  void terminar() => _terminar?.call();
  void quebrar() => _falhar?.call();

  @override
  Future<void> preparar() {
    switch (d.preparo) {
      case _Preparo.ok:
        return Future<void>.value();
      case _Preparo.falha:
        return Future<void>.error(Exception('arquivo inválido'));
      case _Preparo.nunca:
        return Completer<void>().future;
    }
  }

  @override
  Size get tamanho => const Size(720, 1280);

  @override
  Duration get duracao => d.duracao;

  @override
  Widget quadro() => const ColoredBox(key: ValueKey('quadro-do-duble'), color: Color(0xFF00FF00));

  @override
  Future<void> tocar({
    required bool repetir,
    required VoidCallback aoTerminar,
    required VoidCallback aoFalhar,
  }) async {
    repetiu = repetir;
    _terminar = aoTerminar;
    _falhar = aoFalhar;
  }

  @override
  Future<void> fechar() async => fechado = true;
}

late _Dubles _d;

/// A foto B desenhada em algum lugar da tela (todo tema desenha a imagem pela
/// `CachedNetworkImage`): a troca de slide aparece na hora, antes do fim da transição.
Finder _fotoNaTela() => find.byWidgetPredicate((w) => w is CachedNetworkImage && w.imageUrl == _foto);

void _ligarDubles() {
  _d = _Dubles();
  abrirTocadorDeVideo = (url) {
    final t = _Duble(url, _d);
    _d.abertos.add(t);
    return t;
  };
}

Future<void> _passos(WidgetTester t, Duration total, {Duration passo = const Duration(milliseconds: 100)}) async {
  var feito = Duration.zero;
  while (feito < total) {
    await t.pump(passo);
    feito += passo;
  }
}

void main() {
  setUp(() {
    abrirTocadorDeVideo = null;
    esquecerFalhasDoVideo();
    relogioDoVideo = DateTime.now;
  });
  tearDown(() {
    abrirTocadorDeVideo = null;
    esquecerFalhasDoVideo();
    relogioDoVideo = DateTime.now;
  });

  group('a mídia que chega do painel', () {
    Aparencia ap(Object? m) => Aparencia.fromJson({
          'descansoTipo': 'carrossel',
          'descansoMidias': [m],
        });

    test('vídeo: a capa na url e o MP4 em video', () {
      final m = ap({'url': _capa, 'tipo': 'video', 'video': _mp4, 'titulo': 'Smash'}).descansoMidias.single;
      expect(m.url, _capa);
      expect(m.video, _mp4);
      expect(m.ehVideo, isTrue);
      expect(m.titulo, 'Smash');
    });

    test('sem o tipo "video", é foto (o vídeo é ignorado)', () {
      final m = ap({'url': _capa, 'video': _mp4}).descansoMidias.single;
      expect(m.ehVideo, isFalse);
    });

    test('vídeo só com https e servidor: o resto vira foto com a capa', () {
      for (final v in ['http://x/v.mp4', 'file:///sdcard/v.mp4', 'https:///v.mp4', '', '   ']) {
        final m = ap({'url': _capa, 'tipo': 'video', 'video': v}).descansoMidias.single;
        expect(m.ehVideo, isFalse, reason: v);
        expect(m.url, _capa);
      }
    });

    test('o app antigo lê só a url: a capa', () {
      // O que o painel grava para um vídeo continua tendo a `url` de imagem.
      final m = ap({'url': _capa, 'tipo': 'video', 'video': _mp4}).descansoMidias.single;
      expect(m.url.endsWith('.jpg'), isTrue);
    });
  });

  group('quem toca o vídeo (V6)', () {
    Aparencia ap(String animacoes) => Aparencia.fromJson({'animacoes': animacoes});

    test('perfil forte com animação: toca', () {
      expect(Movimento.de(ap('cheio'), HardwareCaps.high).video, isTrue);
      expect(Movimento.de(ap('reduzido'), HardwareCaps.high).video, isTrue);
    });

    test('perfil fraco: a capa', () {
      expect(Movimento.de(ap('cheio'), HardwareCaps.low).video, isFalse);
    });

    test('"Animações: Desligado": a capa', () {
      expect(Movimento.de(ap('off'), HardwareCaps.high).video, isFalse);
    });

    test('Movimento.parado (testes e o padrão) não toca', () {
      expect(Movimento.parado.video, isFalse);
      expect(const Movimento().video, isFalse);
    });
  });

  group('MidiaDoCarrossel', () {
    late List<Duration> comecou;
    late int terminou;
    late int falhou;

    Widget midia(DescansoMidia m, {bool toca = true, bool repetir = false}) => Directionality(
          textDirection: TextDirection.ltr,
          child: MidiaDoCarrossel(
            key: const ValueKey('peca'),
            midia: m,
            tocaVideo: toca,
            repetir: repetir,
            capa: const Text('CAPA'),
            aoComecar: comecou.add,
            aoTerminar: () => terminou++,
            aoFalhar: () => falhou++,
          ),
        );

    setUp(() {
      comecou = [];
      terminou = 0;
      falhou = 0;
    });

    testWidgets('sem tocador no aparelho (Windows): só a capa', (t) async {
      await t.pumpWidget(midia(_video));
      await t.pump();
      expect(find.text('CAPA'), findsOneWidget);
      expect(find.byKey(const ValueKey('video-do-carrossel')), findsNothing);
    });

    testWidgets('perfil fraco: não abre o tocador', (t) async {
      _ligarDubles();
      await t.pumpWidget(midia(_video, toca: false));
      await t.pump();
      expect(_d.abertos, isEmpty);
      expect(find.text('CAPA'), findsOneWidget);
    });

    testWidgets('foto: não abre o tocador', (t) async {
      _ligarDubles();
      await t.pumpWidget(midia(_fotoB));
      await t.pump();
      expect(_d.abertos, isEmpty);
    });

    testWidgets('toca por cima da capa e avisa a duração; o fim avisa uma vez', (t) async {
      _ligarDubles();
      await t.pumpWidget(midia(_video));
      await t.pump();
      await t.pump();
      expect(_d.abertos.map((a) => a.url), [_mp4]);
      expect(_d.abertos.single.repetiu, isFalse);
      expect(find.byKey(const ValueKey('video-do-carrossel')), findsOneWidget);
      expect(find.byKey(const ValueKey('quadro-do-duble')), findsOneWidget);
      // A capa continua por baixo: aparece se o vídeo cair.
      expect(find.text('CAPA'), findsOneWidget);
      expect(comecou, [const Duration(seconds: 4)]);

      _d.abertos.single.terminar();
      expect(terminou, 1);
      expect(falhou, 0);
    });

    testWidgets('a única mídia fica em volta', (t) async {
      _ligarDubles();
      await t.pumpWidget(midia(_video, repetir: true));
      await t.pump();
      await t.pump();
      expect(_d.abertos.single.repetiu, isTrue);
    });

    testWidgets('não carregou: a capa fica, e o mesmo vídeo só volta a tentar depois de 30 min', (t) async {
      _ligarDubles();
      var agora = DateTime(2026, 12, 10, 12);
      relogioDoVideo = () => agora;
      _d.preparo = _Preparo.falha;
      await t.pumpWidget(midia(_video));
      await t.pump();
      await t.pump();
      expect(falhou, 1);
      expect(_d.abertos.single.fechado, isTrue);
      expect(find.byKey(const ValueKey('video-do-carrossel')), findsNothing);
      expect(find.text('CAPA'), findsOneWidget);
      expect(vaiTocarVideo(_video, tocaVideo: true), isFalse);

      // A volta seguinte do carrossel (a peça nasce de novo): nem abre.
      _d.preparo = _Preparo.ok;
      await t.pumpWidget(const SizedBox());
      await t.pumpWidget(midia(_video));
      await t.pump();
      await t.pump();
      expect(_d.abertos, hasLength(1));

      // Passados 30 min, tenta de novo.
      agora = agora.add(esperaDepoisDaFalha);
      await t.pumpWidget(const SizedBox());
      await t.pumpWidget(midia(_video));
      await t.pump();
      await t.pump();
      expect(_d.abertos, hasLength(2));
      expect(find.byKey(const ValueKey('video-do-carrossel')), findsOneWidget);
    });

    testWidgets('quebrou no meio: volta para a capa e avisa', (t) async {
      _ligarDubles();
      await t.pumpWidget(midia(_video));
      await t.pump();
      await t.pump();
      _d.abertos.single.quebrar();
      await t.pump();
      expect(falhou, 1);
      expect(_d.abertos.single.fechado, isTrue);
      expect(find.byKey(const ValueKey('video-do-carrossel')), findsNothing);
      expect(find.text('CAPA'), findsOneWidget);
    });

    testWidgets('demorou mais de 30 s (o primeiro download): a capa fica, sem marcar falha', (t) async {
      _ligarDubles();
      _d.preparo = _Preparo.nunca;
      await t.pumpWidget(midia(_video));
      await t.pump();
      await t.pump(esperaPeloVideo + const Duration(seconds: 1));
      expect(falhou, 1);
      expect(_d.abertos.single.fechado, isTrue);
      // Não guardou como falha: a volta seguinte tenta de novo (o arquivo já estará no cache).
      expect(vaiTocarVideo(_video, tocaVideo: true), isTrue);
    });

    testWidgets('saiu da tela: fecha o tocador', (t) async {
      _ligarDubles();
      await t.pumpWidget(midia(_video));
      await t.pump();
      await t.pump();
      await t.pumpWidget(const SizedBox());
      expect(_d.abertos.single.fechado, isTrue);
    });
  });

  group('o carrossel de cada tema', () {
    // O Diner mostra as mídias paradas (3 polaroides): fica com a capa.
    final comVideo = [for (final c in templatesRegistrados) if (c != 'diner') c];

    test('todos os temas com carrossel de mídias estão no laço', () {
      expect(comVideo.toSet(), {'brasa2', 'neon', 'vitrine', 'estudio'});
    });

    DescansoProps props(List<DescansoMidia> midias, Movimento mov) => DescansoProps(
          chamada: 'Toque para começar',
          mov: mov,
          bloqueado: false,
          onIniciar: (_) {},
          midias: midias,
          intervaloSeg: 3,
        );

    Future<void> montar(WidgetTester t, String chave, List<DescansoMidia> midias, Movimento mov) async {
      t.view.physicalSize = const Size(1080, 1920);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final tpl = templateDe(Aparencia.fromJson({'temaPreset': chave}))!;
      await t.pumpWidget(MaterialApp(key: UniqueKey(), home: Scaffold(body: tpl.descanso(props(midias, mov)))));
      await _passos(t, const Duration(milliseconds: 300));
    }

    for (final chave in comVideo) {
      testWidgets('$chave: o vídeo toca até o fim e a foto fica o intervalo (V5)', (t) async {
        _ligarDubles();
        await montar(t, chave, const [_video, _fotoB], _comVideo);
        expect(_d.abertos.map((a) => a.url), [_mp4], reason: 'o 1º slide é o vídeo');
        expect(find.byKey(const ValueKey('video-do-carrossel')), findsOneWidget);
        expect(_fotoNaTela(), findsNothing);

        // Passou o intervalo das fotos (3 s): o vídeo de 4 s continua — a foto B nem entrou.
        await _passos(t, const Duration(milliseconds: 3500));
        expect(_fotoNaTela(), findsNothing, reason: 'o intervalo das fotos não corta o vídeo');
        expect(_d.abertos.single.fechado, isFalse);

        // O vídeo chega ao fim: passa para a foto.
        await _passos(t, const Duration(milliseconds: 600));
        _d.abertos.single.terminar();
        await _passos(t, const Duration(seconds: 2));
        expect(_fotoNaTela(), findsWidgets);
        expect(_d.abertos.single.fechado, isTrue);
        expect(_d.abertos, hasLength(1));

        // A foto fica o intervalo (3 s) e o vídeo volta, do começo.
        await _passos(t, const Duration(seconds: 3));
        expect(_d.abertos, hasLength(2));
        expect(_d.abertos.last.fechado, isFalse);
        await t.pumpWidget(const SizedBox());
      });

      testWidgets('$chave: o vídeo que não carrega não trava o carrossel', (t) async {
        _ligarDubles();
        _d.preparo = _Preparo.falha;
        await montar(t, chave, const [_video, _fotoB], _comVideo);
        expect(_d.abertos, hasLength(1));
        // Com falha, a capa fica o intervalo das fotos e o carrossel segue.
        await _passos(t, const Duration(seconds: 3, milliseconds: 600));
        await _passos(t, const Duration(seconds: 3, milliseconds: 600));
        // Voltou ao vídeo, que está na espera de 30 min: só a capa, sem abrir de novo.
        expect(_d.abertos, hasLength(1));
        expect(find.byKey(const ValueKey('video-do-carrossel')), findsNothing);
        await t.pumpWidget(const SizedBox());
      });

      testWidgets('$chave: perfil fraco mostra a capa (V6)', (t) async {
        _ligarDubles();
        await montar(t, chave, const [_video, _fotoB], _semVideo);
        await _passos(t, const Duration(seconds: 4));
        expect(_d.abertos, isEmpty);
        expect(find.byKey(const ValueKey('video-do-carrossel')), findsNothing);
        await t.pumpWidget(const SizedBox());
      });

      testWidgets('$chave: um vídeo só fica em volta', (t) async {
        _ligarDubles();
        await montar(t, chave, const [_video], _comVideo);
        expect(_d.abertos.single.repetiu, isTrue);
        await _passos(t, const Duration(seconds: 8));
        expect(_d.abertos, hasLength(1));
        expect(_d.abertos.single.fechado, isFalse);
        await t.pumpWidget(const SizedBox());
      });
    }
  });

  group('o carrossel do descanso padrão (estilos sem tema próprio)', () {
    setUp(() => router.go('/descanso'));

    Future<void> app(WidgetTester t, {required HardwareCaps caps, String animacoes = 'cheio'}) async {
      await t.pumpWidget(ProviderScope(
        overrides: [
          aparenciaProvider.overrideWith((ref) async => Aparencia.fromJson({
                'temaPreset': 'brasa',
                'descansoTipo': 'carrossel',
                'descansoIntervaloSeg': 3,
                'animacoes': animacoes,
                'descansoMidias': [
                  {'url': _capa, 'tipo': 'video', 'video': _mp4, 'titulo': 'Smash na chapa'},
                  {'url': _foto, 'titulo': 'Combo da casa'},
                ],
              })),
          hardwareCapsProvider.overrideWithValue(caps),
        ],
        child: const GogemKioskApp(iniciarSync: false),
      ));
      await _passos(t, const Duration(milliseconds: 300));
    }

    testWidgets('toca o vídeo até o fim e segue para a foto', (t) async {
      _ligarDubles();
      await app(t, caps: HardwareCaps.high);
      expect(_d.abertos.map((a) => a.url), [_mp4]);
      expect(find.text('Smash na chapa'), findsOneWidget);
      // Passou o intervalo das fotos (3 s): o vídeo de 4 s continua na tela.
      await _passos(t, const Duration(seconds: 3, milliseconds: 500));
      expect(_d.abertos.single.fechado, isFalse);
      expect(find.text('Smash na chapa'), findsOneWidget);
      expect(find.text('Combo da casa'), findsNothing);
      _d.abertos.single.terminar();
      await _passos(t, const Duration(seconds: 1));
      expect(_d.abertos.single.fechado, isTrue);
      expect(find.text('Combo da casa'), findsOneWidget);
      await _passos(t, const Duration(seconds: 3));
      expect(_d.abertos, hasLength(2));
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('"Animações: Desligado" mostra a capa', (t) async {
      _ligarDubles();
      await app(t, caps: HardwareCaps.high, animacoes: 'off');
      await _passos(t, const Duration(seconds: 4));
      expect(_d.abertos, isEmpty);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('perfil fraco mostra a capa', (t) async {
      _ligarDubles();
      await app(t, caps: HardwareCaps.low);
      await _passos(t, const Duration(seconds: 4));
      expect(_d.abertos, isEmpty);
      await t.pumpWidget(const SizedBox());
    });
  });
}
