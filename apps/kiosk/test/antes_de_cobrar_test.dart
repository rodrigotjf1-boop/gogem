import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_escpos/escpos.dart';
import 'package:gogem_kiosk/app.dart';
import 'package:gogem_kiosk/core/kiosk/inatividade_guard.dart'
    show vendaEmAndamentoDesdeProvider;
import 'package:gogem_kiosk/core/pareamento/device_token.dart';
import 'package:gogem_kiosk/core/router.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/data/catalog/aparencia.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/domain/fiscal/fiscal_loja.dart';
import 'package:gogem_kiosk/domain/order/cart.dart';
import 'package:gogem_kiosk/domain/order/order_models.dart';
import 'package:gogem_kiosk/domain/order/order_repository.dart'
    show orderRepositoryProvider;
import 'package:gogem_kiosk/domain/payment/payment_provider.dart';
import 'package:gogem_kiosk/features/pedido/maquininha_com_cobranca.dart';
import 'package:gogem_kiosk/printing/fila_impressao.dart'
    show filaImpressaoProvider;
import 'package:gogem_kiosk/printing/printer_providers.dart';
import 'package:gogem_payment/payment.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:qr_flutter/qr_flutter.dart';
import 'fakes.dart';
import 'fixtures.dart';

/// Antes de cobrar, o totem põe o carrinho em dia com o cardápio e pergunta ao sistema da loja se o
/// pedido vira venda.
///
/// O caso real (21/12/2026): um combo cobrado por R$ 103,00 e recusado pela loja DEPOIS de pago — o
/// cliente saiu sem o lanche, esperando o estorno. O que estes testes garantem: o que a loja
/// recusaria não chega à maquininha, e o cliente lê o que fazer; sem resposta da conferência, a
/// venda segue como sempre (ela não pode virar mais um motivo de o totem parar); um toque é uma
/// cobrança; e quem desiste não fica com um QR (ou uma maquininha) que ainda recebe o dinheiro.

/// O cardápio que o totem tem na tela.
final _cardapio = StateProvider<MenuSnapshot>((ref) => _menu());

/// O cardápio dos testes, com o Refri (R$ 7,00) mudado.
MenuSnapshot _menu({int preco = 700, bool disponivel = true}) {
  final j = jsonDecode(jsonEncode(publicadoFixture)) as Map<String, dynamic>;
  final refri = ((j['snapshot'] as Map)['produtos'] as List)[1] as Map;
  refri['precoCentavos'] = preco;
  refri['disponivel'] = disponivel;
  return MenuSnapshot.fromPublicadoJson(j);
}

class _Sincroniza extends CatalogSyncNotifier {
  _Sincroniza(this._cena);
  final _Cena _cena;

  @override
  Future<void> sincronizar() async {
    _cena.sincronizacoes++;
    final novo = _cena.cardapioNovo;
    if (novo != null) ref.read(_cardapio.notifier).state = novo;
  }
}

class _Maquininha extends FakePaymentProvider {
  _Maquininha() : super(delay: Duration.zero);
  final cobrancas = <PaymentRequest>[];

  @override
  Future<PaymentResult> start(PaymentRequest req) {
    cobrancas.add(req);
    return super.start(req);
  }
}

class _Pix implements PixGateway {
  /// O que o servidor responde ao cancelamento. Enquanto não completa, a tela espera.
  final fim = Completer<String>();

  @override
  Future<PixCharge> criar(PaymentRequest req) async => PixCharge(
      id: 'chg',
      status: 'pending',
      amountCents: req.amountCents,
      copiaECola: '00020126BR.GOV.BCB.PIX.TEST6304ABCD');

  @override
  Future<PixCharge> status(String id) async =>
      PixCharge(id: id, status: 'pending', amountCents: 700);

  @override
  Future<PixCharge> cancelar(String id) async =>
      PixCharge(id: id, status: await fim.future, amountCents: 700);
}

class _BancoQueFalha extends FakeOrderRepository {
  @override
  Future<String> salvarPreCobranca(PedidoLocal pedido) async =>
      throw Exception('disk I/O error');
}

/// O aparelho da revisão da Google Play: não tem loja nenhuma por trás.
class _Demonstracao extends DeviceTokenNotifier {
  @override
  DeviceTokenState build() =>
      const DeviceTokenState(carregando: false, token: 'tok', demonstracao: true);
}

http.Response _json(Object corpo, [int status = 200]) =>
    http.Response(jsonEncode(corpo), status,
        headers: {'content-type': 'application/json'});

const _foraDoAr = {
  'confere': false,
  'tentarDeNovo': true,
  'motivo': 'O sistema da loja está sem resposta agora.',
};

class _Cena {
  final chamadas = <String>[];
  final corpos = <String, List<Map<String, dynamic>>>{};
  FakeOrderRepository repo = FakeOrderRepository();
  final papel = FakeTransport();
  final maquininha = _Maquininha();
  final pix = _Pix();

  /// O que a sincronização traz. Nulo = nada mudou no cardápio.
  MenuSnapshot? cardapioNovo;
  int sincronizacoes = 0;

  /// A resposta de cada conferência. O padrão é "pode cobrar".
  Future<http.Response> Function(Map<String, dynamic> corpo) conferir =
      (_) async => _json({'confere': true});
  Future<http.Response> Function() vender = () async =>
      _json({'comandaId': 'c1', 'senha': 'T-5', 'total': 7}, 201);

  /// A cobrança na maquininha, como o servidor do GoGeM a devolve.
  static Map<String, dynamic> cobranca(String situacao) =>
      {'id': 'pt-1', 'status': situacao, 'amountCents': 700, 'tipo': 'credit'};
  Future<http.Response> Function() acionar =
      () async => _json(cobranca('pending'), 201);

  /// O que a consulta (a cada 2 s) diz da cobrança.
  String naMaquininha = 'pending';

  /// O que valeu ao desistir. Enquanto não completa, a tela espera.
  final desistencia = Completer<String>();

  /// O valor já está na tela da maquininha: o servidor diz que de longe não dá para cancelar.
  bool presa = false;

  /// O modelo de tela da loja.
  Map<String, dynamic> aparencia = const {};

  late ProviderContainer container;

  int vezes(String rota) => chamadas.where((c) => c == rota).length;

  List<LinhaDoPapel> get linhas => lerPapel(papel.tudoEscrito);

  String get rota => router.routerDelegate.currentConfiguration.uri.path;

  /// Abre o totem com um Refri (R$ 7,00) no carrinho, já na tela de pagamento.
  Future<void> abrir(WidgetTester tester,
      {bool demonstracao = false, bool viaPoint = false}) async {
    final client = MockClient((req) async {
      final rota = '${req.method} ${req.url.path.replaceFirst('/api', '')}';
      chamadas.add(rota);
      final corpo = req.body.isEmpty
          ? <String, dynamic>{}
          : jsonDecode(req.body) as Map<String, dynamic>;
      corpos.putIfAbsent(rota, () => []).add(corpo);
      return switch (rota) {
        'POST /vendas/conferir' => conferir(corpo),
        'POST /vendas' => vender(),
        'POST /pagamentos/point' => acionar(),
        'GET /pagamentos/point/pt-1' => Future.value(_json(cobranca(naMaquininha))),
        'POST /pagamentos/point/pt-1/cancelar'
            when presa && corpo['esperaMaquininha'] == true =>
          Future.value(_json({...cobranca('pending'), 'naMaquininha': true}, 201)),
        'POST /pagamentos/point/pt-1/cancelar' =>
          desistencia.future.then((s) => _json(cobranca(s), 201)),
        _ => Future.value(_json({})),
      };
    });
    await tester.pumpWidget(ProviderScope(
      overrides: [
        menuProvider.overrideWith((ref) async => ref.watch(_cardapio)),
        catalogSyncProvider.overrideWith(() => _Sincroniza(this)),
        orderRepositoryProvider.overrideWith((ref) => repo),
        printerTransportProvider.overrideWithValue(papel),
        filaImpressaoProvider.overrideWith((ref) => FakeFilaImpressao()),
        fiscalProvider.overrideWith((ref) async => const FiscalLoja()),
        aparenciaProvider
            .overrideWith((ref) async => Aparencia.fromJson(aparencia)),
        // As esperas contam pelo relógio do teste, que só anda quando ele manda.
        pointProviderProvider.overrideWith((ref) {
          final p = PointProvider(HttpPointGateway(ref.watch(gogemApiProvider)),
              clock: tester.binding.clock.now);
          ref.onDispose(p.dispose);
          return p;
        }),
        gogemApiProvider.overrideWithValue(GogemApi(
            baseUrl: 'https://nuvem/api',
            bearer: '',
            deviceToken: 'tok',
            client: client)),
        paymentProviderProvider.overrideWithValue(maquininha),
        pixProviderProvider.overrideWithValue(
            PixProvider(pix, pollInterval: const Duration(milliseconds: 400))),
        cartaoViaPointProvider.overrideWithValue(viaPoint),
        if (demonstracao) deviceTokenProvider.overrideWith(_Demonstracao.new),
      ],
      child: const GogemKioskApp(iniciarSync: false),
    ));
    await tester.pump(const Duration(milliseconds: 300));
    container = ProviderScope.containerOf(tester.element(find.byType(MaterialApp)));
    container
        .read(cartProvider.notifier)
        .adicionar(ItemCarrinho(produto: _menu().produtos[1], selecoes: const {}));
    router.go('/pagamento');
    await _bombear(tester);
  }

  Future<void> tocar(WidgetTester tester, String chave, [int vezes = 12]) async {
    await tester.tap(find.byKey(ValueKey(chave)));
    await _bombear(tester, vezes);
  }

  /// Consome o retorno automático das telas de resultado.
  Future<void> sair(WidgetTester tester) async {
    await tester.pump(const Duration(seconds: 41));
    await _bombear(tester);
  }

  String get erro => (find
          .descendant(
              of: find.byKey(const ValueKey('pagamento-erro')),
              matching: find.byType(Text))
          .evaluate()
          .single
          .widget as Text)
      .data!;

  /// Nada foi cobrado nem guardado, e o cliente está com as formas de pagamento na frente.
  void nadaCobrado() {
    expect(maquininha.cobrancas, isEmpty);
    expect(repo.pedidos, isEmpty);
    expect(vezes('POST /vendas'), 0);
    expect(find.byKey(const ValueKey('pagamento-espera')), findsNothing);
    expect(find.byKey(const ValueKey('forma-cartao')), findsOneWidget);
  }
}

void main() {
  testWidgets('a loja aceita: cobra UMA vez, e a venda leva os itens e o total conferidos',
      (tester) async {
    final cena = _Cena();
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-cartao', 20);

    expect(cena.maquininha.cobrancas.single.amountCents, 700);
    final conferido = cena.corpos['POST /vendas/conferir']!.single;
    final vendido = cena.corpos['POST /vendas']!.single;
    expect(conferido['totalCentavos'], 700);
    expect(conferido['itens'], vendido['itens']);
    expect((conferido['itens'] as List).single['codigoPdv'], '301');
    // Perguntou ANTES de cobrar, não depois.
    expect(cena.chamadas.indexOf('POST /vendas/conferir'),
        lessThan(cena.chamadas.indexOf('POST /vendas')));

    // A senha da loja, com a letra: o número sozinho se repete com o do balcão no mesmo dia.
    expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const ValueKey('senha'))).data, 'T-5');
    expect(cena.linhas.map((l) => l.texto), contains('T-5'));
    expect(find.byKey(const ValueKey('aviso-senha-provisoria')), findsNothing);
    await cena.sair(tester);
  });

  testWidgets(
      'o preço mudou na loja: mostra o total novo SEM cobrar; no toque seguinte cobra o novo',
      (tester) async {
    final cena = _Cena()..cardapioNovo = _menu(preco: 900);
    cena.conferir = (corpo) async => _json(corpo['totalCentavos'] == 900
        ? {'confere': true}
        : {'confere': false, 'motivo': 'O preço de um item mudou agora.'});
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-cartao');

    cena.nadaCobrado();
    expect(cena.erro, contains('o total ficou R\$ 9,00'));
    expect(cena.erro, contains('nada foi cobrado'));
    expect(find.text('Total R\$ 9,00'), findsOneWidget);

    await cena.tocar(tester, 'forma-cartao', 20);
    expect(cena.maquininha.cobrancas.single.amountCents, 900);
    expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
    await cena.sair(tester);
  });

  testWidgets('o cardápio do totem já trouxe o preço novo: avisa sem nem perguntar à loja',
      (tester) async {
    final cena = _Cena();
    await cena.abrir(tester);
    cena.container.read(_cardapio.notifier).state = _menu(preco: 800);
    await _bombear(tester, 2);
    await cena.tocar(tester, 'forma-pix');

    cena.nadaCobrado();
    expect(cena.vezes('POST /vendas/conferir'), 0);
    expect(cena.erro, contains('R\$ 8,00'));
  });

  testWidgets('o item saiu do cardápio: sai do pedido, e a volta é ao cardápio', (tester) async {
    final cena = _Cena()..cardapioNovo = _menu(disponivel: false);
    cena.conferir = (_) async => _json({'confere': false, 'motivo': 'Um item saiu.'});
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-cartao');

    cena.nadaCobrado();
    expect(cena.erro, contains('não está mais disponível'));
    expect(cena.container.read(cartProvider).vazio, isTrue);
    // Pagar um carrinho vazio, ou voltar aos dados de um pedido sem itens, não leva a nada.
    await cena.tocar(tester, 'forma-cartao');
    expect(cena.rota, '/catalogo');
    expect(cena.maquininha.cobrancas, isEmpty);
  });

  testWidgets('com mais de um item, só o que saiu sai — e a mensagem diz qual', (tester) async {
    final cena = _Cena();
    await cena.abrir(tester);
    cena.container
        .read(cartProvider.notifier)
        .adicionar(ItemCarrinho(produto: _menu().produtos[0], selecoes: const {}));
    cena.container.read(_cardapio.notifier).state = _menu(disponivel: false);
    await _bombear(tester, 2);
    await cena.tocar(tester, 'forma-cartao');

    expect(cena.erro, contains('“Refri Lata” não está mais disponível'));
    expect(cena.erro, contains('R\$ 29,90'));
    expect(cena.container.read(cartProvider).itens.single.produto.nome, 'Mister Burguer');
    expect(cena.maquininha.cobrancas, isEmpty);
  });

  testWidgets('a loja recusa e o cardápio não mudou: manda ao balcão, sem cobrar',
      (tester) async {
    final cena = _Cena();
    cena.conferir = (_) async =>
        _json({'confere': false, 'motivo': 'Este pedido não pode ser concluído.'});
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-cartao');

    cena.nadaCobrado();
    expect(cena.sincronizacoes, 1); // procurou o cardápio novo antes de desistir
    expect(cena.erro, contains('Peça no balcão'));
  });

  testWidgets('a loja está fora do ar e volta: espera na tela e então cobra', (tester) async {
    final cena = _Cena();
    var perguntas = 0;
    cena.conferir = (_) async => _json(++perguntas < 3 ? _foraDoAr : {'confere': true});
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-cartao', 2);

    expect(find.text('AGUARDANDO O SISTEMA DA LOJA…'), findsOneWidget);
    expect(cena.maquininha.cobrancas, isEmpty);
    await tester.pump(const Duration(seconds: 3));
    await tester.pump(const Duration(seconds: 4));
    await _bombear(tester, 20);

    expect(perguntas, 3);
    expect(cena.maquininha.cobrancas, hasLength(1));
    expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
    await cena.sair(tester);
  });

  testWidgets('a loja continua fora do ar: não cobra e devolve a tela ao cliente',
      (tester) async {
    final cena = _Cena();
    cena.conferir = (_) async => _json(_foraDoAr);
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-cartao', 2);
    for (var i = 0; i < 25; i++) {
      await tester.pump(const Duration(seconds: 1));
    }

    cena.nadaCobrado();
    expect(cena.vezes('POST /vendas/conferir'), 5); // a 1ª e uma depois de cada pausa
    expect(cena.erro, 'O sistema da loja está sem resposta agora.');
  });

  testWidgets('dinheiro não espera a loja voltar: nada se cobra aqui, e a fila entrega depois',
      (tester) async {
    final cena = _Cena();
    cena.conferir = (_) async => _json(_foraDoAr);
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-dinheiro', 20);

    expect(cena.vezes('POST /vendas/conferir'), 1);
    expect(find.text('PAGUE NO CAIXA PARA SER PRODUZIDO'), findsOneWidget);
    expect([for (final l in cena.linhas) if (l.inverso) l.texto.trim()],
        ['PAGUE NO CAIXA', 'PARA SER PRODUZIDO']);
    await cena.sair(tester);
  });

  testWidgets('dinheiro recusado pela loja: avisa, sem papel de estorno (nada foi pago)',
      (tester) async {
    final cena = _Cena()..vender = () async => _json({'message': 'recusada'}, 422);
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-dinheiro', 20);

    expect(find.byKey(const ValueKey('venda-nao-concluida')), findsOneWidget);
    expect(find.text('Nada foi cobrado.'), findsOneWidget);
    expect(cena.linhas, isEmpty);
    await cena.sair(tester);
  });

  group('sem uma resposta clara, a venda segue como sempre', () {
    for (final (nome, resposta) in <(String, Future<http.Response> Function())>[
      ('servidor antigo (404)', () async => _json({'message': 'Cannot POST'}, 404)),
      ('erro do servidor (500)', () async => http.Response('erro', 500)),
      ('limite de chamadas (429)', () async => _json({}, 429)),
      ('sem rede', () async => throw http.ClientException('sem rede')),
      ('resposta que não se entende', () async => _json({'ok': true})),
    ]) {
      testWidgets(nome, (tester) async {
        final cena = _Cena()..conferir = (_) => resposta();
        await cena.abrir(tester);
        await cena.tocar(tester, 'forma-cartao', 20);
        expect(cena.maquininha.cobrancas, hasLength(1));
        expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
        await cena.sair(tester);
      });
    }
  });

  testWidgets('a loja nem lê os itens (400: produto sem código): não cobra e avisa o suporte',
      (tester) async {
    final cena = _Cena();
    cena.conferir = (_) async =>
        _json({'message': ['itens.0.codigoPdv should not be empty']}, 400);
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-cartao');

    cena.nadaCobrado();
    expect(cena.erro, contains('Peça no balcão'));
    expect('${cena.corpos['POST /telemetria/evento']}', contains('codigoPdv'));
  });

  testWidgets('dois toques seguidos na forma de pagamento = UMA cobrança', (tester) async {
    final cena = _Cena();
    await cena.abrir(tester);
    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await tester.tap(find.byKey(const ValueKey('forma-pix')));
    await _bombear(tester, 20);

    expect(cena.maquininha.cobrancas, hasLength(1));
    expect(cena.vezes('POST /vendas/conferir'), 1);
    expect(cena.vezes('POST /vendas'), 1);
    await cena.sair(tester);
  });

  testWidgets('o totem não consegue gravar o pedido: não cobra e a tela não fica presa',
      (tester) async {
    final cena = _Cena()..repo = _BancoQueFalha();
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-cartao');

    cena.nadaCobrado();
    expect(cena.erro, contains('Chame um atendente'));
    expect('${cena.corpos['POST /telemetria/evento']}', contains('disk I/O error'));
  });

  testWidgets('a tela sai no meio da cobrança e ela não se paga: o totem volta a poder descansar',
      (tester) async {
    final cena = _Cena();
    await cena.abrir(tester);
    await cena.tocar(tester, 'forma-pix', 3);
    expect(cena.container.read(vendaEmAndamentoDesdeProvider), isNotNull);

    router.go('/catalogo');
    await _bombear(tester);
    cena.container.read(pixProviderProvider).cancelar();
    cena.pix.fim.complete('cancelled');
    await _bombear(tester, 12);

    // Com a marca presa, a tela ficaria minutos sem voltar ao descanso.
    expect(cena.container.read(vendaEmAndamentoDesdeProvider), isNull);
    expect(tester.takeException(), isNull);
  });

  group('desistir do PIX', () {
    Future<_Cena> ateOQr(WidgetTester tester) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);
      final cena = _Cena();
      await cena.abrir(tester);
      await cena.tocar(tester, 'forma-pix', 3);
      expect(find.byType(QrImageView), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('pix-cancelar')));
      await tester.pump();
      // O servidor ainda nem respondeu, e o QR já não está na tela para ser pago.
      expect(find.byType(QrImageView), findsNothing);
      expect(find.text('CANCELANDO O PAGAMENTO…'), findsOneWidget);
      return cena;
    }

    testWidgets('cancelado: volta às formas de pagamento com o carrinho', (tester) async {
      final cena = await ateOQr(tester);
      cena.pix.fim.complete('cancelled');
      await _bombear(tester, 12);
      expect(cena.erro, 'Pagamento cancelado');
      expect(cena.container.read(cartProvider).vazio, isFalse);
      expect(cena.vezes('POST /vendas'), 0);
      expect(cena.repo.pedidos.single['status'], 'cancelado');
    });

    testWidgets('pagou no último segundo: o pedido se conclui', (tester) async {
      final cena = await ateOQr(tester);
      cena.pix.fim.complete('approved');
      await _bombear(tester, 20);
      expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
      expect(cena.vezes('POST /vendas'), 1);
      await cena.sair(tester);
    });
  });

  // O caminho do app instalado nas lojas: tela → servidor → maquininha.
  group('cartão na maquininha', () {
    Future<_Cena> ateAMaquininha(WidgetTester tester, [_Cena? pronta]) async {
      tester.view.physicalSize = const Size(1080, 2400);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);
      final cena = pronta ?? _Cena();
      await cena.abrir(tester, viaPoint: true);
      await cena.tocar(tester, 'forma-cartao', 3);
      return cena;
    }

    testWidgets('confere o pedido, aciona a maquininha UMA vez e, pago, conclui', (tester) async {
      final cena = await ateAMaquininha(tester);
      expect(find.text('PAGUE NA MAQUININHA'), findsOneWidget);
      expect(cena.chamadas.indexOf('POST /vendas/conferir'),
          lessThan(cena.chamadas.indexOf('POST /pagamentos/point')));
      final uuid = cena.repo.pedidos.single['uuid'];
      expect(cena.corpos['POST /pagamentos/point'],
          [{'amountCents': 700, 'orderId': uuid, 'tipo': 'credit'}]);
      expect(cena.vezes('POST /vendas'), 0);

      cena.naMaquininha = 'approved';
      await _bombear(tester, 40);
      expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
      expect(cena.vezes('POST /pagamentos/point'), 1);
      expect(cena.vezes('POST /vendas'), 1);
      expect(cena.maquininha.cobrancas, isEmpty); // não passou pelo cartão de bancada
      await cena.sair(tester);
    });

    testWidgets('desistiu: cancela no servidor, avisa a loja e volta às formas de pagamento',
        (tester) async {
      final cena = await ateAMaquininha(tester);
      await tester.tap(find.byKey(const ValueKey('point-cancelar')));
      await tester.pump();
      expect(find.text('PAGUE NA MAQUININHA'), findsNothing);
      expect(find.text('CANCELANDO O PAGAMENTO…'), findsOneWidget);

      await _bombear(tester, 25);
      expect(cena.corpos['POST /pagamentos/point/pt-1/cancelar'],
          [{'aceitaAprovado': true, 'esperaMaquininha': true}]);
      cena.desistencia.complete('cancelled');
      await _bombear(tester, 12);
      // Com o valor já na maquininha, só ela cancela: a tela diz isso.
      expect(cena.erro,
          'Pagamento cancelado. Se a maquininha ainda mostrar o valor, cancele nela também.');
      expect(cena.vezes('POST /vendas/falha'), 1);
      expect(cena.vezes('POST /vendas'), 0);
      expect(cena.repo.pedidos.single['status'], 'cancelado');
      expect(cena.container.read(cartProvider).vazio, isFalse);
    });

    testWidgets('desistiu, mas o cartão já tinha passado: o pedido se conclui', (tester) async {
      final cena = await ateAMaquininha(tester);
      await tester.tap(find.byKey(const ValueKey('point-cancelar')));
      cena.desistencia.complete('approved');
      await _bombear(tester, 45);
      expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
      expect(cena.vezes('POST /vendas'), 1);
      expect(cena.vezes('POST /vendas/falha'), 0);
      await cena.sair(tester);
    });

    // O valor já está na tela da maquininha, e o Mercado Pago não o tira de longe. Antes, o totem
    // dizia "cancelado" e ia embora: o próximo cliente encontrava a maquininha presa (ERR-098).
    testWidgets('desistiu com o valor na maquininha: a tela manda cancelar nela e espera',
        (tester) async {
      final cena = await ateAMaquininha(tester, _Cena()..presa = true);
      await cena.tocar(tester, 'point-cancelar', 25);
      expect(find.byKey(const ValueKey('cancele-na-maquininha')), findsOneWidget);
      expect(find.textContaining('a cobrança de R\$ 7,00'), findsOneWidget);
      expect(find.byKey(const ValueKey('pagamento-erro')), findsNothing);
      expect(cena.vezes('POST /vendas/falha'), 0); // ainda não acabou

      cena.naMaquininha = 'cancelled';
      await _bombear(tester, 25);
      expect(cena.erro, 'Pagamento cancelado. Nada foi cobrado.');
      expect(cena.vezes('POST /pagamentos/point/pt-1/cancelar'), 1);
      expect(cena.vezes('POST /vendas/falha'), 1);
      expect(cena.vezes('POST /vendas'), 0);
      expect(cena.repo.pedidos.single['status'], 'cancelado');
      expect(cena.container.read(cartProvider).vazio, isFalse);
    });

    testWidgets('mudou de ideia e pagou na maquininha: o pedido se conclui', (tester) async {
      final cena = await ateAMaquininha(tester, _Cena()..presa = true);
      await cena.tocar(tester, 'point-cancelar', 25);
      cena.naMaquininha = 'approved';
      await _bombear(tester, 45);
      expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
      expect(cena.vezes('POST /vendas'), 1);
      await cena.sair(tester);
    });

    testWidgets('ninguém cancelou nela em 90 segundos: larga a cobrança e avisa', (tester) async {
      final cena = await ateAMaquininha(tester, _Cena()..presa = true);
      cena.desistencia.complete('cancelled');
      await cena.tocar(tester, 'point-cancelar', 25);
      for (var i = 0; i < 50; i++) {
        await tester.pump(const Duration(seconds: 2));
      }
      expect(cena.erro, contains('cancele nela também'));
      // A 2ª diz ao servidor que o totem desistiu: o que for pago dali em diante volta sozinho.
      expect(cena.corpos['POST /pagamentos/point/pt-1/cancelar'], [
        {'aceitaAprovado': true, 'esperaMaquininha': true},
        {'aceitaAprovado': true},
      ]);
      expect(cena.container.read(vendaEmAndamentoDesdeProvider), isNull);
    });

    group('a maquininha está com outra cobrança', () {
      const texto = 'A maquininha está com outra cobrança aberta. Cancele nela e tente de novo.';
      Future<http.Response> ocupada() async => _json({'statusCode': 409, 'message': texto}, 409);

      testWidgets('a tela diz o que fazer, e a deste pedido entra sozinha', (tester) async {
        final cena = await ateAMaquininha(tester, _Cena()..acionar = ocupada);
        await _bombear(tester, 6);
        expect(find.byKey(const ValueKey('maquininha-ocupada')), findsOneWidget);
        expect(find.textContaining('A sua, de R\$ 7,00'), findsOneWidget);

        cena.acionar = () async => _json(_Cena.cobranca('pending'), 201);
        await _bombear(tester, 45);
        expect(find.text('PAGUE NA MAQUININHA'), findsOneWidget);
        cena.naMaquininha = 'approved';
        await _bombear(tester, 45);
        expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
        // O mesmo pedido o tempo todo: um só na fila, e uma venda.
        expect(cena.corpos['POST /pagamentos/point']!.map((c) => c['orderId']).toSet(),
            {cena.repo.pedidos.single['uuid']});
        expect(cena.vezes('POST /vendas'), 1);
        await cena.sair(tester);
      });

      testWidgets('desiste da espera: volta às formas de pagamento, sem cobrança', (tester) async {
        final cena = await ateAMaquininha(tester, _Cena()..acionar = ocupada);
        await _bombear(tester, 6);
        await cena.tocar(tester, 'point-cancelar', 45);
        expect(cena.erro, 'Pagamento cancelado. Nada foi cobrado.');
        expect(cena.vezes('POST /pagamentos/point/pt-1/cancelar'), 0);
        expect(find.byKey(const ValueKey('forma-cartao')), findsOneWidget);
      });

      testWidgets('não ficou livre em um minuto: o cliente lê o motivo', (tester) async {
        final cena = await ateAMaquininha(tester, _Cena()..acionar = ocupada);
        for (var i = 0; i < 20; i++) {
          await tester.pump(const Duration(seconds: 4));
        }
        expect(cena.erro, texto);
        expect(cena.vezes('POST /vendas'), 0);
        expect(find.byKey(const ValueKey('forma-cartao')), findsOneWidget);
      });
    });

    // Os avisos da maquininha em todos os modelos, no totem em pé e numa tela deitada.
    for (final modelo in ['padrao', 'gogen', 'brasa', 'burger', 'brasa2', 'vitrine', 'estudio', 'neon', 'diner']) {
      for (final tela in const [Size(1080, 1920), Size(800, 600)]) {
        for (final deOutro in [true, false]) {
          testWidgets(
              '$modelo ${tela.width.toInt()}×${tela.height.toInt()}: '
              '${deOutro ? 'maquininha ocupada' : 'cancele na maquininha'} sem nada cortado',
              (tester) async {
            tester.view.physicalSize = tela;
            tester.view.devicePixelRatio = 1.0;
            addTearDown(tester.view.reset);
            var toques = 0;
            await tester.pumpWidget(ProviderScope(
              overrides: [
                aparenciaProvider.overrideWith((ref) async =>
                    Aparencia.fromJson({'temaPreset': modelo, 'animacoes': 'reduzido'})),
              ],
              child: MaterialApp(
                home: MaquininhaComCobranca(
                  totalCentavos: 1234567,
                  deOutroPedido: deOutro,
                  onCancelar: () => toques++,
                ),
              ),
            ));
            await tester.pump();
            expect(tester.takeException(), isNull);
            expect(find.textContaining('R\$ 12.345,67'), findsOneWidget);
            final botao = find.byKey(const ValueKey('point-cancelar'));
            if (!deOutro) return expect(botao, findsNothing);
            await tester.ensureVisible(botao);
            await tester.tap(botao);
            expect(toques, 1);
          });
        }
      }
    }
  });

  group('a loja não respondeu depois de pago: a senha é a do totem', () {
    Future<_Cena> venderSemResposta(WidgetTester tester, {bool demonstracao = false}) async {
      final cena = _Cena()..vender = () async => http.Response('fora do ar', 503);
      await cena.abrir(tester, demonstracao: demonstracao);
      await cena.tocar(tester, 'forma-cartao', 10);
      await tester.pump(const Duration(seconds: 3)); // a pausa até a repetição
      await _bombear(tester, 20);
      expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
      return cena;
    }

    testWidgets('a tela e o papel dizem que é provisória e mandam ao balcão', (tester) async {
      final cena = await venderSemResposta(tester);
      expect(find.byKey(const ValueKey('aviso-senha-provisoria')), findsOneWidget);
      expect(cena.linhas.map((l) => l.texto), contains('SENHA PROVISÓRIA'));
      expect([for (final l in cena.linhas) if (l.inverso) l.texto.trim()],
          ['MOSTRE ESTE PAPEL', 'NO BALCÃO']);
      expect(await cena.repo.pendentes(), 1); // a fila entrega quando a loja voltar
      await cena.sair(tester);
    });

    testWidgets('em dinheiro o pedido só existe no papel: ele manda o caixa lançar, e a tela manda ao caixa',
        (tester) async {
      final cena = _Cena()..vender = () async => throw http.ClientException('sem rede');
      await cena.abrir(tester);
      await cena.tocar(tester, 'forma-dinheiro', 10);
      await tester.pump(const Duration(seconds: 3)); // a pausa até a repetição
      await _bombear(tester, 20);

      expect([for (final l in cena.linhas) if (l.inverso) l.texto.trim()], [
        'PAGUE NO CAIXA',
        'PARA SER PRODUZIDO',
        'SEM CONEXÃO',
        'O CAIXA PRECISA',
        'LANÇAR ESTE PEDIDO',
      ]);
      expect(find.text('AGORA, VÁ AO CAIXA'), findsOneWidget);
      expect(find.text('PEDIDO CONFIRMADO!'), findsNothing);
      expect(await cena.repo.pendentes(), 1); // a fila ainda o entrega: o papel avisa disso
      await cena.sair(tester);
    });

    testWidgets('no aparelho da revisão da Play não há balcão: sem o aviso', (tester) async {
      final cena = await venderSemResposta(tester, demonstracao: true);
      expect(find.byKey(const ValueKey('aviso-senha-provisoria')), findsNothing);
      expect(cena.linhas.map((l) => l.texto), contains('SENHA'));
      await cena.sair(tester);
    });
  });
}

Future<void> _bombear(WidgetTester t, [int vezes = 8]) async {
  for (var i = 0; i < vezes; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}
