import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/core/kiosk/uso_do_totem.dart';
import 'package:gogem_kiosk/core/pareamento/device_token.dart';
import 'package:gogem_kiosk/core/telemetria/heartbeat.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/data/update/atualizacao.dart';
import 'package:gogem_kiosk/data/update/prova_da_versao.dart';
import 'package:gogem_kiosk/data/update/updater.dart';
import 'package:gogem_kiosk/printing/fila_impressao.dart'
    show filaImpressaoProvider;
import 'package:gogem_kiosk/printing/printer_providers.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'fakes.dart';

/// O sinal de vida leva a atualização e traz a vez de atualizar. A API recusa o sinal INTEIRO por um
/// campo que não conhece, e o totem apareceria desligado no painel: por isso o formato é conferido
/// dos dois lados pelo mesmo arquivo (a API: `test/atualizacao-totem.spec.ts`).
final _contrato =
    jsonDecode(File('../api/test/fixtures/sinal-do-totem.json').readAsStringSync())
        as Map<String, dynamic>;

Map<String, dynamic> _corpo(String caso) =>
    ((_contrato['sinais'] as List).cast<Map<String, dynamic>>())
        .firstWhere((s) => s['caso'] == caso)['corpo'] as Map<String, dynamic>;

Map<String, dynamic> _resposta(String qual) =>
    (_contrato['respostas'] as Map<String, dynamic>)[qual]
        as Map<String, dynamic>;

const _v46 = KioskRelease(
    versionCode: 46, versionName: '0.6.15', apkUrl: 'http://x/a.apk', sha256: 'a');

class _Pareado extends DeviceTokenNotifier {
  @override
  DeviceTokenState build() =>
      const DeviceTokenState(carregando: false, token: 'tok');
}

class _ImpressoraPronta extends PrinterHealthNotifier {
  @override
  PrinterHealth build() => const PrinterHealth(desconectada: false);
}

class _AtualizacaoParada extends AtualizacaoNotifier {
  _AtualizacaoParada(this.valor);
  final Atualizacao valor;
  @override
  Atualizacao build() => valor;
}

class _Prova implements ProvaDaVersao {
  _Prova(this.vendas);
  final Set<int>? vendas;
  @override
  Future<bool> vendeu(int versao) async => vendas!.contains(versao);
}

/// O totem ligado há 700 s, com a atualização em [atualizacao], falando com [servidor].
(ProviderContainer, List<Map<String, dynamic>>) _totem(
  Atualizacao atualizacao, {
  Set<int>? vendeuNas = const {},
  http.Response Function(Map<String, dynamic> corpo)? servidor,
}) {
  final recebidos = <Map<String, dynamic>>[];
  var agora = Duration.zero;
  final c = ProviderContainer(overrides: [
    deviceTokenProvider.overrideWith(_Pareado.new),
    printerHealthProvider.overrideWith(_ImpressoraPronta.new),
    filaImpressaoProvider.overrideWith((ref) => FakeFilaImpressao()),
    atualizacaoProvider.overrideWith(() => _AtualizacaoParada(atualizacao)),
    provaDaVersaoProvider.overrideWithValue(_Prova(vendeuNas)),
    usoDoTotemProvider.overrideWithValue(UsoDoTotem(() => agora)),
    gogemApiProvider.overrideWithValue(GogemApi(
      baseUrl: 'http://t/api/v1',
      bearer: '',
      deviceToken: 'tok',
      client: MockClient((req) async {
        expect(req.url.path, '/api/v1/dispositivos/heartbeat');
        final corpo = jsonDecode(req.body) as Map<String, dynamic>;
        recebidos.add(corpo);
        return servidor?.call(corpo) ?? _json({'ok': true});
      }),
    )),
  ]);
  addTearDown(c.dispose);
  c.read(usoDoTotemProvider); // o app abriu agora
  agora = const Duration(seconds: 700);
  return (c, recebidos);
}

http.Response _json(Object corpo, [int status = 201]) =>
    http.Response(jsonEncode(corpo), status,
        headers: {'content-type': 'application/json; charset=utf-8'});

/// Como a API de antes deste campo responde (ValidationPipe com `forbidNonWhitelisted`).
http.Response _apiAntiga(Map<String, dynamic> corpo) =>
    corpo.containsKey('atualizacao')
        ? _json({
            'message': ['property atualizacao should not exist'],
            'statusCode': 400,
          }, 400)
        : _json({'ok': true});

void main() {
  setUp(() => PackageInfo.setMockInitialValues(
      appName: 'GoGeM',
      packageName: 'br.com.dms.gogem_kiosk',
      version: '0.6.14',
      buildNumber: '45',
      buildSignature: ''));

  group('o que o totem manda é o que a API aceita', () {
    final casos = <String, (Atualizacao, bool)>{
      'antes de perguntar ao Android': (const Atualizacao(), false),
      'em dia': (const Atualizacao(modo: ModoInstalacao.silencioso), false),
      'pede a vez': (
        const Atualizacao(
            modo: ModoInstalacao.silencioso,
            situacao: SituacaoDaAtualizacao.pronta,
            nova: _v46),
        true
      ),
      'não entrou': (
        const Atualizacao(
            modo: ModoInstalacao.confirmacao,
            situacao: SituacaoDaAtualizacao.falhou,
            nova: _v46,
            detalhe: 'o arquivo baixado não confere com o publicado'),
        false
      ),
    };

    test('todo caso do contrato é conferido aqui', () {
      expect((_contrato['sinais'] as List).map((s) => (s as Map)['caso']),
          unorderedEquals(casos.keys));
    });

    casos.forEach((caso, dados) {
      test(caso, () async {
        final (atualizacao, pedeVez) = dados;
        final (c, recebidos) = _totem(atualizacao,
            vendeuNas: caso == 'em dia' ? const {45} : const {44});
        final n = c.read(heartbeatProvider.notifier);
        if (pedeVez) {
          await n.pedirVez();
        } else {
          n.iniciar();
          await pumpEventQueue();
        }
        expect(recebidos, [_corpo(caso)]);
      });
    });
  });

  test('o motivo comprido é cortado: passar do limite derrubaria o sinal inteiro',
      () {
    final m = Atualizacao(
            modo: ModoInstalacao.silencioso,
            situacao: SituacaoDaAtualizacao.falhou,
            nova: _v46,
            detalhe: 'x' * 900)
        .paraOSinal(ligadoHa: Duration.zero)!;
    expect((m['detalhe'] as String).length, 200);
  });

  test('sem conseguir ler as vendas, o sinal sai e diz que não vendeu', () async {
    final (c, recebidos) = _totem(
        const Atualizacao(modo: ModoInstalacao.silencioso),
        vendeuNas: null);
    c.read(heartbeatProvider.notifier).iniciar();
    await pumpEventQueue();
    expect((recebidos.single['atualizacao'] as Map)['vendeu'], isFalse);
  });

  group('a vez de atualizar', () {
    const pronta = Atualizacao(
        modo: ModoInstalacao.silencioso,
        situacao: SituacaoDaAtualizacao.pronta,
        nova: _v46);

    test('o servidor deu a vez', () async {
      final (c, _) = _totem(pronta, servidor: (_) => _json(_resposta('com a vez')));
      final r = await c.read(heartbeatProvider.notifier).pedirVez();
      expect(r!.vez, isTrue);
      expect(r.motivo, isNull);
    });

    test('o servidor mandou esperar, com o motivo', () async {
      final (c, _) = _totem(pronta, servidor: (_) => _json(_resposta('sem a vez')));
      final r = await c.read(heartbeatProvider.notifier).pedirVez();
      expect(r!.vez, isFalse);
      expect(r.motivo, 'outro totem está atualizando');
    });

    test('sem internet, erro ou resposta sem a vez: não é "pode"', () async {
      for (final servidor in <http.Response Function(Map<String, dynamic>)>[
        (_) => throw const SocketException('sem rede'),
        (_) => _json({'message': 'caiu'}, 502),
        (_) => _json({'ok': true}),
        _apiAntiga,
      ]) {
        final (c, _) = _totem(pronta, servidor: servidor);
        expect(await c.read(heartbeatProvider.notifier).pedirVez(), isNull);
      }
    });
  });

  test('API de antes deste campo: o sinal sai sem ele, e daí em diante também',
      () async {
    final (c, recebidos) = _totem(
        const Atualizacao(modo: ModoInstalacao.silencioso),
        servidor: _apiAntiga);
    final n = c.read(heartbeatProvider.notifier);

    n.iniciar();
    await pumpEventQueue();
    expect(recebidos.map((r) => r.containsKey('atualizacao')), [true, false]);
    expect(recebidos.last['impressoraOk'], isTrue);
    expect(c.read(heartbeatProvider), 1, reason: 'o totem aparece ligado');

    await n.pedirVez();
    expect(recebidos, hasLength(3), reason: 'não insiste no que foi recusado');
    expect(recebidos.last.containsKey('atualizacao'), isFalse);
  });

  test('recusa que não é por causa da atualização não se repete', () async {
    final (c, recebidos) = _totem(const Atualizacao(),
        servidor: (_) => _json({'message': 'outro motivo'}, 400));
    c.read(heartbeatProvider.notifier).iniciar();
    await pumpEventQueue();
    expect(recebidos, hasLength(1));
    expect(c.read(heartbeatProvider), 0);
  });
}
