import 'dart:convert';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_escpos/escpos.dart';
import 'package:gogem_kiosk/core/kiosk/kiosk_service.dart';
import 'package:gogem_kiosk/core/pareamento/device_token.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/printing/printer_providers.dart';
import 'package:gogem_kiosk/printing/usb_transport.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqflite/sqflite.dart';
import 'db_helper.dart';

/// ERR-059 — o aparelho da revisão da Google Play.
///
/// O pacote da Play sai com a impressora USB do totem. No celular do revisor não há
/// impressora: o portão deixava a tela de descanso "fora de operação" e o cardápio nunca
/// abria — a revisão reprovaria o app. Só o pareamento pelo código do revisor devolve
/// `demonstracao: true`, e com ela o app usa a impressora simulada e não fixa a tela.
/// O que estes testes garantem: a marca só liga com o `true` do servidor, sobrevive ao
/// reinício, some com qualquer outro pareamento e no despareamento, e troca a impressora
/// e a fixação — e o totem de loja continua na USB e fixado.
http.Client _respondendo(Map<String, Object?> corpo) => MockClient((req) async {
      expect(req.url.path, endsWith('/publico/dispositivos/parear'));
      return http.Response(jsonEncode(corpo), 200,
          headers: {'content-type': 'application/json'});
    });

Future<(ProviderContainer, Database)> _montar(http.Client client,
    {Database? banco}) async {
  final db = banco ?? await novaDbMemoria();
  final c = ProviderContainer(overrides: [
    databaseProvider.overrideWith((ref) async => db),
    apiDePareamentoProvider.overrideWithValue(
        GogemApi(baseUrl: 'https://nuvem/api/v1', bearer: '', client: client)),
  ]);
  return (c, db);
}

Future<bool> _marcaGravada(Database db) async => (await db.query('kv',
        where: 'chave = ?', whereArgs: [kvChaveDemonstracao]))
    .isNotEmpty;

void main() {
  group('resposta do pareamento', () {
    Future<PareamentoResultado> parearCom(Object? valor) =>
        GogemApi(
                baseUrl: 'https://nuvem/api/v1',
                bearer: '',
                client: _respondendo({'token': 't', 'demonstracao': valor}))
            .parear('123456');

    test('só o booleano true liga a demonstração', () async {
      expect((await parearCom(true)).demonstracao, isTrue);
      expect((await parearCom(false)).demonstracao, isFalse);
      expect((await parearCom(null)).demonstracao, isFalse);
      expect((await parearCom('true')).demonstracao, isFalse);
      expect((await parearCom(1)).demonstracao, isFalse);
    });

    test('resposta sem o campo (servidor antigo) = totem de loja', () async {
      final r = await GogemApi(
              baseUrl: 'https://nuvem/api/v1',
              bearer: '',
              client: _respondendo({'token': 't'}))
          .parear('123456');
      expect(r.demonstracao, isFalse);
    });
  });

  group('marca guardada no aparelho', () {
    test('pareado pelo revisor: liga, grava e volta no reinício', () async {
      final (c1, db) =
          await _montar(_respondendo({'token': 'tok', 'demonstracao': true}));
      await c1.read(deviceTokenProvider.notifier).parear('482913');
      expect(c1.read(deviceTokenProvider).demonstracao, isTrue);
      expect(await _marcaGravada(db), isTrue);
      c1.dispose();

      // Mesmo banco, container novo = o celular reabrindo o app.
      final c2 = ProviderContainer(
          overrides: [databaseProvider.overrideWith((ref) async => db)]);
      await c2.read(deviceTokenProvider.notifier).carregar();
      expect(c2.read(deviceTokenProvider).pareado, isTrue);
      expect(c2.read(deviceTokenProvider).demonstracao, isTrue);
    });

    test('pareamento de loja depois do revisor: a marca some', () async {
      final (c1, db) =
          await _montar(_respondendo({'token': 'tok', 'demonstracao': true}));
      await c1.read(deviceTokenProvider.notifier).parear('482913');
      c1.dispose();

      final (c2, _) = await _montar(_respondendo({'token': 'loja'}), banco: db);
      await c2.read(deviceTokenProvider.notifier).parear('654321');
      expect(c2.read(deviceTokenProvider).demonstracao, isFalse);
      expect(await _marcaGravada(db), isFalse);
    });

    test('desparear apaga a marca', () async {
      final (c, db) =
          await _montar(_respondendo({'token': 'tok', 'demonstracao': true}));
      await c.read(deviceTokenProvider.notifier).parear('482913');
      await c.read(deviceTokenProvider.notifier).desparear();
      expect(c.read(deviceTokenProvider).demonstracao, isFalse);
      expect(await _marcaGravada(db), isFalse);
    });

    test('marca sem token (resto de uma versão antiga) não liga nada', () async {
      final db = await novaDbMemoria();
      await db.insert('kv', {'chave': kvChaveDemonstracao, 'valor': '1'});
      final c = ProviderContainer(
          overrides: [databaseProvider.overrideWith((ref) async => db)]);
      await c.read(deviceTokenProvider.notifier).carregar();
      expect(c.read(deviceTokenProvider).pareado, isFalse);
      expect(c.read(deviceTokenProvider).demonstracao, isFalse);
    });

    test('totem de loja nunca grava a marca', () async {
      final (c, db) =
          await _montar(_respondendo({'token': 'tok', 'demonstracao': false}));
      await c.read(deviceTokenProvider.notifier).parear('123456');
      expect(c.read(deviceTokenProvider).demonstracao, isFalse);
      expect(await _marcaGravada(db), isFalse);
    });
  });

  group('impressora', () {
    test('pacote da Play (USB): o revisor usa a simulada, a loja a USB', () {
      expect(transporteDaImpressora(modo: 'usb', demonstracao: true),
          isA<FakeTransport>());
      expect(transporteDaImpressora(modo: 'usb', demonstracao: false),
          isA<UsbChannelTransport>());
      expect(transporteDaImpressora(modo: 'fake', demonstracao: false),
          isA<FakeTransport>());
    });

    test('com a marca, o portão da impressora libera a venda', () async {
      final (c, _) =
          await _montar(_respondendo({'token': 'tok', 'demonstracao': true}));
      await c.read(deviceTokenProvider.notifier).parear('482913');
      expect(c.read(printerTransportProvider), isA<FakeTransport>());
      await c.read(printerDriverProvider).conectar();
      final saude = await c.read(printerHealthProvider.notifier).checarAgora();
      expect(saude.prontaParaVenda, isTrue);
    });
  });

  group('fixar a tela', () {
    test('só o totem pareado com uma loja, com a trava ligada', () {
      expect(
          deveFixarATela(travaLigada: true, pareado: true, demonstracao: false),
          isTrue);
      // O celular do revisor nunca fica preso no app.
      expect(
          deveFixarATela(travaLigada: true, pareado: true, demonstracao: true),
          isFalse);
      // Sem pareamento é a tela de configurar o aparelho (a equipe está nela).
      expect(
          deveFixarATela(travaLigada: true, pareado: false, demonstracao: false),
          isFalse);
      // APK de TESTE (celular): trava desligada no build.
      expect(
          deveFixarATela(travaLigada: false, pareado: true, demonstracao: false),
          isFalse);
    });
  });
}
