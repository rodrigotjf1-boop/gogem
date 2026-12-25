import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/core/kiosk/inatividade_guard.dart';
import 'package:gogem_kiosk/core/kiosk/uso_do_totem.dart';
import 'package:gogem_kiosk/core/pareamento/device_token.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/data/update/atualizacao.dart';
import 'package:gogem_kiosk/data/update/prova_da_versao.dart';
import 'package:gogem_kiosk/data/update/updater.dart';
import 'package:gogem_kiosk/printing/fila_impressao.dart'
    show filaImpressaoProvider;
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'fakes.dart';

const _min = Duration(minutes: 1);

KioskRelease _versao(int codigo, {String soma = 'a', bool obrigatorio = false}) =>
    KioskRelease(
        versionCode: codigo,
        versionName: '0.6.$codigo',
        apkUrl: 'http://x/$codigo.apk',
        sha256: soma,
        obrigatorio: obrigatorio);

/// O Android e a internet de mentira: o que há para baixar e o que acontece ao instalar.
class _Updater implements Updater {
  ModoInstalacao modo = ModoInstalacao.silencioso;
  KioskRelease? publicada;
  int consultas = 0;
  int conferenciasNaPlay = 0;
  int limpezas = 0;
  final baixadas = <KioskRelease>[];
  final instaladas = <int>[];

  Object? erroAoConsultar;
  Object? erroAoBaixar;
  Object? erroAoInstalar;
  DesfechoDaInstalacao desfecho = DesfechoDaInstalacao.instalada;

  /// Segura a instalação no meio, como o Android antes de fechar o app.
  Completer<void>? instalando;
  FutureOr<void> Function()? aoBaixar;

  late final File _arquivo = File(
      '${Directory.systemTemp.createTempSync('gogem-atualizacao').path}/a.apk')
    ..writeAsStringSync('apk');

  void limpar() => _arquivo.parent.deleteSync(recursive: true);

  @override
  Future<int> versaoInstalada() async => 45;

  @override
  Future<ModoInstalacao> modoInstalacao() async => modo;

  @override
  Future<KioskRelease?> checar() async {
    consultas++;
    final e = erroAoConsultar;
    if (e != null) throw e;
    return publicada;
  }

  @override
  Future<void> conferirNaPlay() async => conferenciasNaPlay++;

  @override
  Future<File> baixar(KioskRelease r) async {
    baixadas.add(r);
    await aoBaixar?.call();
    final e = erroAoBaixar;
    if (e != null) throw e;
    return _arquivo;
  }

  @override
  Future<DesfechoDaInstalacao> instalar(KioskRelease r, File apk) async {
    instaladas.add(r.versionCode);
    await instalando?.future;
    final e = erroAoInstalar;
    if (e != null) throw e;
    return desfecho;
  }

  @override
  Future<void> apagarBaixados() async => limpezas++;
}

class _Pareamento extends DeviceTokenNotifier {
  _Pareamento(this.valor);
  final DeviceTokenState valor;
  @override
  DeviceTokenState build() => valor;
}

class _SemVendas implements ProvaDaVersao {
  @override
  Future<bool> vendeu(int versao) async => false;
}

/// Um totem na bancada: o relógio só anda quando o teste manda.
class _Bancada {
  _Bancada({
    DeviceTokenState pareamento =
        const DeviceTokenState(carregando: false, token: 'tok'),
  }) {
    c = ProviderContainer(overrides: [
      deviceTokenProvider.overrideWith(() => _Pareamento(pareamento)),
      updaterProvider.overrideWithValue(android),
      usoDoTotemProvider.overrideWithValue(uso),
      filaImpressaoProvider.overrideWith((ref) => FakeFilaImpressao()),
      provaDaVersaoProvider.overrideWithValue(_SemVendas()),
      gogemApiProvider.overrideWithValue(GogemApi(
        baseUrl: 'http://t/api/v1',
        bearer: '',
        deviceToken: 'tok',
        client: MockClient(_responder),
      )),
    ]);
    addTearDown(() {
      c.dispose();
      android.limpar();
    });
  }

  final android = _Updater();
  Duration agora = Duration.zero;
  late final uso = UsoDoTotem(() => agora);
  late final ProviderContainer c;
  bool noDescanso = true;

  /// O que o servidor responde a quem pede a vez; `null` = sem resposta.
  Map<String, dynamic>? vez = {'vez': true, 'motivo': null};
  FutureOr<void> Function()? aoPedirVez;
  int pedidosDeVez = 0;
  final avisosADistribuicao = <Map<String, dynamic>>[];

  Future<http.Response> _responder(http.Request req) async {
    final corpo = jsonDecode(req.body) as Map<String, dynamic>;
    if (req.url.path.endsWith('/telemetria/evento')) {
      avisosADistribuicao.add(corpo);
      return http.Response('{}', 201);
    }
    if ((corpo['atualizacao'] as Map?)?['pedeVez'] == true) {
      pedidosDeVez++;
      await aoPedirVez?.call();
    }
    if (vez == null) throw const SocketException('sem rede');
    return http.Response(jsonEncode({'ok': true, 'atualizacao': vez}), 201,
        headers: {'content-type': 'application/json; charset=utf-8'});
  }

  AtualizacaoNotifier get n => c.read(atualizacaoProvider.notifier);
  Atualizacao get estado => c.read(atualizacaoProvider);

  /// O app abriu, com o totem pareado.
  Future<void> ligar() async {
    uso.abertoHa;
    n.iniciar(noDescanso: () => noDescanso);
    await pumpEventQueue();
  }

  /// Passa o tempo e dá o passo seguinte da atualização.
  Future<void> depoisDe(Duration quanto) async {
    agora += quanto;
    await n.passo();
    await pumpEventQueue();
  }
}

void main() {
  setUp(() => PackageInfo.setMockInitialValues(
      appName: 'GoGeM',
      packageName: 'br.com.dms.gogem_kiosk',
      version: '0.6.45',
      buildNumber: '45',
      buildSignature: ''));

  group('hora de instalar', () {
    bool hora(
      ModoInstalacao modo, {
      bool obrigatoria = false,
      Duration abertoHa = const Duration(hours: 2),
      Duration? semToqueHa,
      Duration? perguntouHa,
    }) =>
        horaDeInstalar(
            modo: modo,
            obrigatoria: obrigatoria,
            abertoHa: abertoHa,
            semToqueHa: semToqueHa,
            perguntouHa: perguntouHa);

    test('sozinho: só com o totem parado há 10 min', () {
      const m = ModoInstalacao.silencioso;
      expect(hora(m, semToqueHa: const Duration(minutes: 9)), isFalse);
      expect(hora(m, semToqueHa: const Duration(minutes: 10)), isTrue);
      expect(hora(m), isTrue, reason: 'ninguém tocou desde que ligou');
      expect(
          hora(m,
              semToqueHa: const Duration(minutes: 10),
              perguntouHa: Duration.zero),
          isTrue,
          reason: 'não pergunta nada a ninguém');
    });

    test('sozinho, versão obrigatória: basta 1 min parado', () {
      const m = ModoInstalacao.silencioso;
      expect(hora(m, obrigatoria: true, semToqueHa: const Duration(seconds: 50)),
          isFalse);
      expect(hora(m, obrigatoria: true, semToqueHa: _min), isTrue);
    });

    test('com o toque: a pergunta é de quem ligou o totem, uma vez', () {
      const m = ModoInstalacao.confirmacao;
      expect(hora(m, abertoHa: _min), isTrue);
      expect(hora(m, abertoHa: const Duration(minutes: 16)), isFalse,
          reason: 'quem ligou já foi embora');
      expect(hora(m, abertoHa: _min, perguntouHa: Duration.zero), isFalse);
      expect(hora(m, abertoHa: const Duration(minutes: 14), semToqueHa: _min * 11),
          isFalse,
          reason: 'já atendeu cliente: a janela do Android apareceria para ele');
    });

    test('com o toque, versão obrigatória: pergunta de novo a cada 3 h', () {
      const m = ModoInstalacao.confirmacao;
      expect(hora(m, obrigatoria: true, semToqueHa: _min), isTrue);
      expect(
          hora(m,
              obrigatoria: true,
              semToqueHa: _min,
              perguntouHa: const Duration(hours: 2)),
          isFalse);
      expect(
          hora(m,
              obrigatoria: true,
              semToqueHa: _min,
              perguntouHa: const Duration(hours: 3)),
          isTrue);
    });

    test('quem não instala pelo app nunca tem hora', () {
      for (final m in [
        ModoInstalacao.semPermissao,
        ModoInstalacao.play,
        ModoInstalacao.indisponivel,
      ]) {
        expect(hora(m, obrigatoria: true, abertoHa: _min), isFalse, reason: '$m');
      }
    });
  });

  group('o totem que atualiza sozinho', () {
    test('acha, baixa, pede a vez e instala, sem ninguém tocar', () async {
      final b = _Bancada()..android.publicada = _versao(46);
      await b.ligar();
      expect(b.android.baixadas.map((r) => r.versionCode), [46]);
      expect(b.pedidosDeVez, 1);
      expect(b.android.instaladas, [46]);
    });

    test('baixa logo, e espera 10 min sem toque para sair do ar', () async {
      final b = _Bancada();
      await b.ligar();
      b.uso.tocou();
      b.android.publicada = _versao(46);
      await b.depoisDe(const Duration(minutes: 30)); // a consulta seguinte
      expect(b.android.instaladas, [46], reason: 'estava parado há 30 min');

      final cheio = _Bancada();
      await cheio.ligar();
      cheio.android.publicada = _versao(46);
      cheio.agora += const Duration(minutes: 29);
      cheio.uso.tocou();
      await cheio.depoisDe(_min);
      expect(cheio.android.baixadas, hasLength(1));
      expect(cheio.estado.situacao, SituacaoDaAtualizacao.pronta);
      expect(cheio.pedidosDeVez, 0, reason: 'quem não pode sair não pede a vez');
      await cheio.depoisDe(const Duration(minutes: 8));
      expect(cheio.android.instaladas, isEmpty);
      await cheio.depoisDe(_min);
      expect(cheio.android.instaladas, [46]);
      expect(cheio.android.baixadas, hasLength(1), reason: 'baixa uma vez só');
    });

    test('fora do descanso, ou com venda em andamento, nem baixa', () async {
      final b = _Bancada()
        ..android.publicada = _versao(46)
        ..noDescanso = false;
      await b.ligar();
      expect(b.estado.situacao, SituacaoDaAtualizacao.disponivel);
      expect(b.android.baixadas, isEmpty);

      b.noDescanso = true;
      b.c.read(vendaEmAndamentoDesdeProvider.notifier).state = DateTime.now();
      await b.depoisDe(_min);
      expect(b.android.baixadas, isEmpty);

      b.c.read(vendaEmAndamentoDesdeProvider.notifier).state = null;
      await b.depoisDe(_min);
      expect(b.android.instaladas, [46]);
    });

    test('sem a vez, espera com o motivo e tenta no passo seguinte', () async {
      final b = _Bancada()
        ..android.publicada = _versao(46)
        ..vez = {'vez': false, 'motivo': 'outro totem está atualizando'};
      await b.ligar();
      expect(b.android.instaladas, isEmpty);
      expect(b.estado.situacao, SituacaoDaAtualizacao.pronta);
      expect(b.estado.detalhe, 'outro totem está atualizando');

      b.vez = {'vez': true, 'motivo': null};
      await b.depoisDe(_min);
      expect(b.android.instaladas, [46]);
    });

    test('servidor sem resposta não é "pode"', () async {
      final b = _Bancada()
        ..android.publicada = _versao(46)
        ..vez = null;
      await b.ligar();
      expect(b.pedidosDeVez, 1);
      expect(b.android.instaladas, isEmpty);
      expect(b.estado.detalhe, 'o servidor não respondeu');
    });

    test('tocaram na tela enquanto o servidor respondia: fica para depois',
        () async {
      final b = _Bancada()..android.publicada = _versao(46);
      b.aoPedirVez = b.uso.tocou;
      await b.ligar();
      expect(b.pedidosDeVez, 1);
      expect(b.android.instaladas, isEmpty);
    });

    test('abriram um pedido enquanto o arquivo baixava: fica para depois',
        () async {
      final b = _Bancada()..android.publicada = _versao(46);
      b.android.aoBaixar = () => b.noDescanso = false;
      await b.ligar();
      expect(b.android.baixadas, hasLength(1));
      expect(b.pedidosDeVez, 0);
      expect(b.android.instaladas, isEmpty);
    });

    test('consulta a cada 30 min; sem internet, tenta no minuto seguinte',
        () async {
      final b = _Bancada();
      await b.ligar();
      expect(b.android.consultas, 1);
      await b.depoisDe(const Duration(minutes: 29));
      expect(b.android.consultas, 1);
      b.android.erroAoConsultar = const SocketException('sem rede');
      await b.depoisDe(_min);
      await b.depoisDe(_min);
      expect(b.android.consultas, 3);
      b.android.erroAoConsultar = null;
      await b.depoisDe(_min);
      await b.depoisDe(_min);
      expect(b.android.consultas, 4);
    });

    test('a mesma versão publicada de novo é outro arquivo', () async {
      final b = _Bancada()
        ..android.publicada = _versao(46)
        ..vez = {'vez': false, 'motivo': 'espere'};
      await b.ligar();
      b.android.publicada = _versao(46, soma: 'b');
      await b.depoisDe(const Duration(minutes: 30));
      expect(b.android.baixadas.map((r) => r.sha256), ['a', 'b']);
    });

    test('em dia: apaga o que baixou, uma vez', () async {
      final b = _Bancada();
      await b.ligar();
      await b.depoisDe(const Duration(minutes: 30));
      expect(b.estado.situacao, SituacaoDaAtualizacao.emDia);
      expect(b.android.limpezas, 1);
    });

    test('enquanto instala, a tela do totem fica coberta', () async {
      final b = _Bancada()
        ..android.publicada = _versao(46)
        ..android.instalando = Completer<void>();
      await b.ligar();
      expect(b.estado.instalando, isTrue);
      b.android.desfecho = DesfechoDaInstalacao.expirou;
      b.android.instalando!.complete();
      await pumpEventQueue();
      expect(b.estado.instalando, isFalse);
    });
  });

  group('não entrou', () {
    test('diz por quê, avisa a Distribuição uma vez e espera 30 min', () async {
      final b = _Bancada()
        ..android.publicada = _versao(46)
        ..android.erroAoInstalar =
            PlatformException(code: 'INSTALL', message: 'o Android recusou (4)');
      await b.ligar();
      expect(b.estado.situacao, SituacaoDaAtualizacao.falhou);
      expect(b.estado.detalhe, 'o Android recusou (4)');
      expect(b.avisosADistribuicao, hasLength(1));
      expect(b.avisosADistribuicao.single['mensagem'],
          'A versão 0.6.46 (46) não entrou no totem');
      expect(b.avisosADistribuicao.single['detalhe'], 'o Android recusou (4)');

      await b.depoisDe(const Duration(minutes: 29));
      expect(b.android.instaladas, [46]);
      await b.depoisDe(_min);
      expect(b.android.instaladas, [46, 46]);
      expect(b.avisosADistribuicao, hasLength(1), reason: 'o mesmo motivo');
    });

    test('sem internet no download: a frase é de gente', () async {
      final b = _Bancada()
        ..android.publicada = _versao(46)
        ..android.erroAoBaixar = const SocketException('Failed host lookup');
      await b.ligar();
      expect(b.estado.detalhe, 'sem conexão com a internet');
      expect(b.pedidosDeVez, 0);
    });

    test('saiu uma versão corrigida: não espera os 30 min da que falhou',
        () async {
      final b = _Bancada()
        ..android.publicada = _versao(46)
        ..android.erroAoInstalar = Exception('x');
      await b.ligar();
      await b.depoisDe(const Duration(minutes: 29));
      b.android
        ..publicada = _versao(47)
        ..erroAoInstalar = null;
      await b.depoisDe(_min);
      expect(b.android.instaladas, [46, 47]);
    });
  });

  group('o totem que ainda pede o toque', () {
    test('pergunta uma vez, a quem acabou de ligar, e não pede a vez', () async {
      final b = _Bancada()
        ..android.modo = ModoInstalacao.confirmacao
        ..android.publicada = _versao(46)
        ..android.desfecho = DesfechoDaInstalacao.expirou;
      await b.ligar();
      expect(b.android.instaladas, [46]);
      expect(b.pedidosDeVez, 0);
      expect(b.estado.detalhe, 'ninguém tocou em Instalar');
      for (var i = 0; i < 5; i++) {
        await b.depoisDe(const Duration(hours: 1));
      }
      expect(b.android.instaladas, [46],
          reason: 'a janela do Android cobriria a tela de um cliente');
    });

    test('virou dono do aparelho com o app aberto: passa a ir sozinho', () async {
      final b = _Bancada()
        ..android.modo = ModoInstalacao.confirmacao
        ..android.publicada = _versao(46)
        ..android.desfecho = DesfechoDaInstalacao.expirou;
      await b.ligar();
      b.android.modo = ModoInstalacao.silencioso;
      await b.depoisDe(_min);
      expect(b.estado.modo, ModoInstalacao.silencioso);
      expect(b.pedidosDeVez, 1);
      expect(b.android.instaladas, [46, 46]);
    });

    test('sem a permissão do Android: sabe da versão, mas não baixa', () async {
      final b = _Bancada()
        ..android.modo = ModoInstalacao.semPermissao
        ..android.publicada = _versao(46, obrigatorio: true);
      await b.ligar();
      expect(b.estado.nova!.versionCode, 46);
      expect(b.android.baixadas, isEmpty);
    });
  });

  group('quem não é totem de loja', () {
    test('sem pareamento, não procura versão (a consulta voltaria 401)',
        () async {
      final b = _Bancada(pareamento: const DeviceTokenState(carregando: false))
        ..android.publicada = _versao(46);
      await b.ligar();
      expect(b.android.consultas, 0);
    });

    test('o aparelho da revisão da Google Play não se atualiza (ERR-059)',
        () async {
      final b = _Bancada(
          pareamento: const DeviceTokenState(
              carregando: false, token: 'tok', demonstracao: true))
        ..android.publicada = _versao(46);
      await b.ligar();
      expect(b.android.consultas, 0);
      expect(b.android.instaladas, isEmpty);
    });

    test('pela Google Play: só confere nela, a cada 3 h, nunca no pedido',
        () async {
      final b = _Bancada()
        ..android.modo = ModoInstalacao.play
        ..android.publicada = _versao(46)
        ..noDescanso = false;
      await b.ligar();
      expect(b.android.conferenciasNaPlay, 0);
      b.noDescanso = true;
      await b.depoisDe(_min);
      await b.depoisDe(const Duration(hours: 2));
      expect(b.android.conferenciasNaPlay, 1);
      await b.depoisDe(const Duration(hours: 1));
      expect(b.android.conferenciasNaPlay, 2);
      expect(b.android.consultas, 0);
    });
  });

  group('ATUALIZAR O APP, no painel do totem', () {
    test('instala na hora: sem esperar o totem parado, nem a vez, nem os 30 min',
        () async {
      final b = _Bancada();
      await b.ligar();
      b.uso.tocou();
      b
        ..noDescanso = false
        ..vez = null
        ..android.publicada = _versao(46)
        ..android.erroAoInstalar = Exception('x');
      expect(await b.n.atualizarAgora(), 'não entrou: x');
      b.android.erroAoInstalar = null;
      expect(await b.n.atualizarAgora(),
          'instalada: entra quando o app abrir de novo');
      expect(b.android.instaladas, [46, 46]);
      expect(b.pedidosDeVez, 0);
    });

    test('diz o que aconteceu em cada caso', () async {
      final b = _Bancada();
      await b.ligar();
      expect(await b.n.atualizarAgora(), 'já está na versão mais nova');

      b.android
        ..publicada = _versao(46)
        ..erroAoBaixar = Exception('o download respondeu 404');
      expect(await b.n.atualizarAgora(),
          'não baixou: o download respondeu 404');

      b.android
        ..erroAoBaixar = null
        ..modo = ModoInstalacao.confirmacao
        ..desfecho = DesfechoDaInstalacao.cancelada;
      expect(await b.n.atualizarAgora(), 'cancelada na tela');

      b.android.modo = ModoInstalacao.semPermissao;
      expect(await b.n.atualizarAgora(),
          'libere "instalar apps desconhecidos" para o GoGeM');
      b.android.modo = ModoInstalacao.indisponivel;
      expect(await b.n.atualizarAgora(), 'este aparelho não atualiza pelo app');
      b.android.modo = ModoInstalacao.play;
      expect(await b.n.atualizarAgora(), 'conferido na Google Play');
    });

    test('não corre junto com o passo do relógio', () async {
      final b = _Bancada()
        ..android.publicada = _versao(46)
        ..android.instalando = Completer<void>();
      await b.ligar();
      expect(b.android.instaladas, [46]);
      final botao = b.n.atualizarAgora();
      await pumpEventQueue();
      expect(b.android.instaladas, [46], reason: 'espera a que está em curso');
      b.android.instalando!.complete();
      await botao;
      expect(b.android.instaladas, [46, 46]);
    });
  });
}
