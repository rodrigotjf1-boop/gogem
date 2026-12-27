import 'dart:async';
import 'dart:convert';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/core/pareamento/device_token.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/data/catalog/catalog_repository.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/domain/order/order_models.dart';
import 'package:gogem_kiosk/domain/order/order_repository.dart';
import 'package:gogem_kiosk/domain/order/venda_sync.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sqflite/sqflite.dart';
import 'db_helper.dart';
import 'fakes.dart';
import 'fixtures.dart';

/// ERR-047 — o totem perdia o pareamento a cada reinício.
///
/// Na abertura do app, `deviceTokenProvider.carregar()` (lê o token do banco) e a
/// primeira sync do cardápio disparam juntos. A sync podia sair SEM o token; a nuvem
/// responde 401 "Token de dispositivo ausente"; quando a resposta voltava o token já
/// tinha carregado, e o `catch` via "pareado + 401" e APAGAVA o token. Visto na loja
/// em 18/11/2026: os 3 totens voltaram à tela de pareamento depois da atualização.
/// Sem widgets de propósito (ver host_servidor_test.dart).
Future<(ProviderContainer, Database)> montar(
    Future<http.Response> Function(http.Request req, ProviderContainer c) responder,
    {String? tokenGuardado}) async {
  final db = await novaDbMemoria();
  if (tokenGuardado != null) {
    await db.insert('kv', {'chave': 'device_token', 'valor': tokenGuardado});
  }
  late final ProviderContainer c;
  final cliente = MockClient((req) => responder(req, c));
  c = ProviderContainer(overrides: [
    databaseProvider.overrideWith((ref) async => db),
    // Como o de produção: o cliente sai com o token que estiver carregado.
    gogemApiProvider.overrideWith((ref) => GogemApi(
          baseUrl: 'http://t/api/v1',
          bearer: '',
          deviceToken: ref.watch(deviceTokenProvider).token,
          client: cliente,
        )),
    apiDePareamentoProvider.overrideWithValue(
        GogemApi(baseUrl: 'http://t/api/v1', bearer: '', client: cliente)),
  ]);
  return (c, db);
}

http.Response nao401(String msg) => http.Response(
    jsonEncode({'message': msg, 'error': 'Unauthorized', 'statusCode': 401}), 401,
    headers: {'content-type': 'application/json; charset=utf-8'});

Future<String?> tokenNoBanco(Database db) async {
  final r = await db.query('kv', where: 'chave = ?', whereArgs: ['device_token']);
  return r.isEmpty ? null : r.first['valor'] as String?;
}

/// A identificação na mão do teste, sem banco.
class _Identificacao extends DeviceTokenNotifier {
  bool bancoOcupado = false;

  set token(String? t) =>
      state = DeviceTokenState(carregando: false, token: t);

  @override
  Future<void> desparear() async {
    if (bancoOcupado) throw StateError('banco ocupado');
    token = null;
  }
}

/// A primeira leitura do banco falha.
class _BancoOcupado extends FakeOrderRepository {
  var _leituras = 0;

  @override
  Future<List<Map<String, Object?>>> listarAguardandoPagamento() async {
    if (_leituras++ == 0) throw StateError('banco ocupado');
    return super.listarAguardandoPagamento();
  }
}

/// O cardápio que não muda.
class _CardapioEmDia extends Fake implements CatalogRepository {
  @override
  Future<int?> versaoCorrente() async => 1;
  @override
  Future<void> salvarAparencia(Object? aparencia) async {}
  @override
  Future<void> salvarFiscal(Object? fiscal) async {}
  @override
  Future<void> salvarPainel(Object? painel) async {}
  @override
  Future<bool> salvarDisponibilidade(Object? disponibilidade) async => false;
}

void main() {
  test('a sync que saiu SEM token antes de ele carregar NÃO apaga o pareamento', () async {
    String? cabecalhoVisto = 'nao-chamado';
    final (c, db) = await montar((req, c) async {
      cabecalhoVisto = req.headers['X-Device-Token'];
      // Enquanto a chamada está no ar, o token termina de carregar do banco.
      await c.read(deviceTokenProvider.notifier).carregar();
      return nao401('Token de dispositivo ausente.');
    }, tokenGuardado: 'tok-guardado');

    await c.read(catalogSyncProvider.notifier).sincronizar();

    expect(cabecalhoVisto, isNull, reason: 'a chamada saiu sem o token (a corrida)');
    expect(c.read(catalogSyncProvider).status, SyncStatus.erro);
    expect(c.read(deviceTokenProvider).pareado, isTrue);
    expect(await tokenNoBanco(db), 'tok-guardado');
  });

  test('401 para a chamada COM o token de agora = revogado: desfaz o pareamento', () async {
    final (c, db) = await montar((req, c) async {
      expect(req.headers['X-Device-Token'], 'tok-revogado');
      return nao401('Token de dispositivo inválido.');
    }, tokenGuardado: 'tok-revogado');
    await c.read(deviceTokenProvider.notifier).carregar();

    await c.read(catalogSyncProvider.notifier).sincronizar();

    expect(c.read(deviceTokenProvider).pareado, isFalse);
    expect(await tokenNoBanco(db), isNull);
    expect(c.read(catalogSyncProvider).mensagem, contains('refazer pareamento'));
  });

  test('token trocado no meio da chamada: o 401 do antigo não apaga o novo', () async {
    final (c, db) = await montar((req, c) async {
      // Pareado de novo enquanto a chamada antiga estava no ar.
      final banco = await c.read(databaseProvider.future);
      await banco.insert('kv', {'chave': 'device_token', 'valor': 'tok-novo'},
          conflictAlgorithm: ConflictAlgorithm.replace);
      await c.read(deviceTokenProvider.notifier).carregar();
      return nao401('Token de dispositivo inválido.');
    }, tokenGuardado: 'tok-velho');
    await c.read(deviceTokenProvider.notifier).carregar();

    await c.read(catalogSyncProvider.notifier).sincronizar();

    expect(c.read(deviceTokenProvider).token, 'tok-novo');
    expect(await tokenNoBanco(db), 'tok-novo');
  });

  // ERR-091 — a corrida acima não apagava mais o pareamento, mas a chamada seguia perdida:
  // o cardápio só chegava 2 minutos depois de ligar, e a conferência do pagamento preso,
  // que era uma por ligada, nunca funcionava.
  group('ao ligar, nada sai sem a identificação do totem', () {
    late List<String> recusadas;
    late List<String> atendidas;
    late Map<String, String> pagamentos;
    late bool semRede;

    setUp(() {
      recusadas = [];
      atendidas = [];
      pagamentos = {};
      semRede = false;
    });

    Future<http.Response> nuvem(http.Request req, ProviderContainer _) async {
      final rota =
          '${req.method} ${req.url.path.replaceFirst('/api/v1', '')}';
      if (rota == 'POST /publico/dispositivos/parear') {
        return http.Response(jsonEncode({'token': 'tok'}), 201);
      }
      if (req.headers['X-Device-Token'] != 'tok') {
        recusadas.add(rota);
        return nao401('Token de dispositivo ausente.');
      }
      if (semRede) throw Exception('sem rede');
      atendidas.add(rota);
      return http.Response(
          jsonEncode(switch (rota) {
            'GET /catalogo/publicado' => {'atualizado': false},
            'POST /vendas' => {'id': 'v1', 'senha': 'T-5'},
            _ => {
                'tipo': 'point',
                'status': pagamentos[req.url.pathSegments.last] ?? 'nenhum'
              },
          }),
          200);
    }

    /// Na ordem do app.dart.
    Future<void> ligar(ProviderContainer c) async {
      final lido = c.read(deviceTokenProvider.notifier).carregar();
      c.read(catalogSyncProvider.notifier).iniciarAgendador();
      c.read(vendaSyncProvider.notifier).iniciarAgendador();
      await lido;
    }

    Future<void> cardapioChegar(ProviderContainer c) async {
      for (var i = 0; i < 200; i++) {
        if (c.read(catalogSyncProvider).status == SyncStatus.atualizado) return;
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }
    }

    PedidoLocal pedido() => PedidoLocal(itens: [
          ItemCarrinho(
              produto:
                  MenuSnapshot.fromPublicadoJson(publicadoFixture).produtos[1],
              selecoes: const {})
        ], forma: FormaPagamento.credito);

    /// Sem banco: o relógio de mentira não espera o sqflite.
    (ProviderContainer, _Identificacao) semBanco(FakeOrderRepository repo) {
      late final ProviderContainer c;
      c = ProviderContainer(overrides: [
        deviceTokenProvider.overrideWith(_Identificacao.new),
        catalogRepositoryProvider.overrideWith((_) async => _CardapioEmDia()),
        orderRepositoryProvider.overrideWith((_) async => repo),
        gogemApiProvider.overrideWith((ref) => GogemApi(
              baseUrl: 'http://t/api/v1',
              bearer: '',
              deviceToken: ref.watch(deviceTokenProvider).token,
              client: MockClient((req) => nuvem(req, c)),
            )),
      ]);
      return (c, c.read(deviceTokenProvider.notifier) as _Identificacao);
    }

    test('o cardápio chega na hora', () async {
      final (c, _) = await montar(nuvem, tokenGuardado: 'tok');
      addTearDown(c.dispose);

      await ligar(c);
      await cardapioChegar(c);

      expect(recusadas, isEmpty);
      expect(atendidas, ['GET /catalogo/publicado']);
    });

    testWidgets('a rede do totem subiu depois do app: o cardápio vem em seguida',
        (tester) async {
      final (c, totem) = semBanco(FakeOrderRepository());
      totem.token = 'tok';
      semRede = true;
      c.read(catalogSyncProvider.notifier).iniciarAgendador();
      await tester.pump(const Duration(seconds: 5));

      semRede = false;
      await tester.pump(const Duration(seconds: 5));
      expect(atendidas, ['GET /catalogo/publicado']);
      c.dispose();
    });

    testWidgets('pagou e o totem apagou antes de gravar: ao voltar, a venda vai',
        (tester) async {
      final repo = FakeOrderRepository();
      final (c, totem) = semBanco(repo);
      final p = pedido();
      await repo.salvarPreCobranca(p);
      pagamentos[p.uuid] = 'approved';

      c.read(vendaSyncProvider.notifier).iniciarAgendador();
      totem.token = 'tok';
      await tester.pump(const Duration(seconds: 5));

      expect(recusadas, isEmpty);
      expect(atendidas, ['GET /pagamentos/status/${p.uuid}', 'POST /vendas']);
      expect(await repo.pendentes(), 0);
      c.dispose();
    });

    test('sem rede ao voltar, pergunta de novo, e só pelo que ficou de antes',
        () async {
      final (c, _) = await montar(nuvem, tokenGuardado: 'tok');
      addTearDown(c.dispose);
      await c.read(deviceTokenProvider.notifier).carregar();
      final repo = await c.read(orderRepositoryProvider.future);
      final vendas = c.read(vendaSyncProvider.notifier);
      final deAntes = pedido();
      await repo.salvarPreCobranca(deAntes);
      semRede = true;
      await vendas.resolverPendencias();

      // Com a rede de volta, já há outro cliente pagando: o pedido dele está gravado, e a
      // cobrança ainda não nasceu ("nenhum").
      final deAgora = pedido();
      await repo.salvarPreCobranca(deAgora);
      semRede = false;
      pagamentos[deAntes.uuid] = 'approved';
      await vendas.resolverPendencias();

      expect(atendidas, ['GET /pagamentos/status/${deAntes.uuid}']);
      expect([for (final r in await repo.listarPendentes()) r['uuid']],
          [deAntes.uuid]);
      expect([for (final r in await repo.listarAguardandoPagamento()) r['uuid']],
          [deAgora.uuid]);
    });

    test('pareado agora, o cardápio chega na hora', () async {
      final (c, _) = await montar(nuvem);
      addTearDown(c.dispose);
      await ligar(c);

      await c.read(deviceTokenProvider.notifier).parear('123456');
      await cardapioChegar(c);

      expect(recusadas, isEmpty);
      expect(atendidas, ['GET /catalogo/publicado']);
    });

    testWidgets('erro no banco do totem: a venda guardada vai na volta seguinte',
        (tester) async {
      final repo = _BancoOcupado();
      final (c, totem) = semBanco(repo);
      totem.token = 'tok';
      await repo.salvarPedido(pedido());
      final erros = <Object>[];

      runZonedGuarded(
          () => c.read(vendaSyncProvider.notifier).iniciarAgendador(),
          (e, _) => erros.add(e));
      await tester.pump(const Duration(seconds: 5));
      expect(erros, hasLength(1), reason: 'sobe para o relatório de erros');
      expect(atendidas, isEmpty);

      await tester.pump(const Duration(seconds: 90));
      expect(atendidas, ['POST /vendas']);
      expect(erros, hasLength(1));
      c.dispose();
    });

    testWidgets('revogado, e o banco do totem falhou ao desfazer: desfaz na volta seguinte',
        (tester) async {
      final (c, totem) = semBanco(FakeOrderRepository());
      totem
        ..token = 'revogado'
        ..bancoOcupado = true;
      final erros = <Object>[];

      runZonedGuarded(
          () => c.read(catalogSyncProvider.notifier).iniciarAgendador(),
          (e, _) => erros.add(e));
      await tester.pump(const Duration(seconds: 5));
      expect(erros, hasLength(1), reason: 'sobe para o relatório de erros');
      expect(c.read(deviceTokenProvider).pareado, isTrue);

      totem.bancoOcupado = false;
      await tester.pump(const Duration(seconds: 5));
      expect(c.read(deviceTokenProvider).pareado, isFalse);
      c.dispose();
    });

    testWidgets('perdeu o pareamento: espera calado, e recomeça no próximo',
        (tester) async {
      final repo = FakeOrderRepository();
      final (c, totem) = semBanco(repo);
      c.read(catalogSyncProvider.notifier).iniciarAgendador();
      c.read(vendaSyncProvider.notifier).iniciarAgendador();
      await tester.pump(const Duration(hours: 1));
      expect(atendidas, isEmpty);

      totem.token = 'tok';
      await tester.pump(const Duration(seconds: 5));
      expect(atendidas, ['GET /catalogo/publicado']);

      totem.token = null;
      await repo.salvarPedido(pedido());
      await tester.pump(const Duration(hours: 1));
      expect(atendidas, hasLength(1));

      totem.token = 'tok';
      await tester.pump(const Duration(seconds: 5));
      expect(atendidas.skip(1), ['GET /catalogo/publicado', 'POST /vendas']);
      expect(recusadas, isEmpty);
      c.dispose();
    });
  });
}
