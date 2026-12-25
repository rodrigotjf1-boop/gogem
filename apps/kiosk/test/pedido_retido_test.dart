import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:gogem_kiosk/app.dart';
import 'package:gogem_kiosk/core/config/host_servidor.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/domain/order/cart.dart';
import 'package:gogem_kiosk/domain/order/order_models.dart';
import 'package:gogem_kiosk/domain/order/order_repository.dart'
    show orderRepositoryProvider;
import 'package:gogem_kiosk/domain/payment/payment_provider.dart';
import 'package:gogem_payment/payment.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'fakes.dart';
import 'fixtures.dart';

/// K4 — pedido RETIDO (loja com servidor local).
///
/// O pedido entra no servidor ANTES de cobrar, sem ir para a cozinha. O que estes
/// testes garantem: a senha que o cliente vê é a do SERVIDOR; o pagamento aprovado
/// LIBERA o que já está lá (não lança uma venda nova); e a recusa NÃO encerra o pedido —
/// ele fica esperando o cliente decidir, com o botão de cancelar aparecendo.

/// Notifier falso: força a loja em "modo servidor" sem tocar em banco.
class _ComServidor extends HostServidorNotifier {
  @override
  DestinoServidor build() =>
      const DestinoServidor(apiBase: 'https://servidor.loja/api/v1');
}

/// Recusa o 1º cartão e aprova o 2º.
class _RecusaEDepoisAprova extends FakePaymentProvider {
  _RecusaEDepoisAprova() : super(delay: Duration.zero);
  int cobrancas = 0;

  @override
  Future<PaymentResult> start(PaymentRequest req) => cobrancas++ == 0
      ? FakePaymentProvider(outcome: FakeOutcome.denied, delay: Duration.zero)
          .start(req)
      : super.start(req);
}

void main() {
  late List<String> chamadas;
  late Map<String, String> corpos;

  http.Client servidorFake(
          {bool falhaAoAbrir = false,
          String? recusaAoAbrir,
          bool liberarFora = false,
          String? prefixo}) =>
      MockClient((req) async {
        chamadas.add('${req.method} ${req.url.path}');
        corpos['${req.method} ${req.url.path}'] = req.body;
        if (req.url.path.endsWith('/vendas/retido')) {
          if (falhaAoAbrir) return http.Response('erro', 500);
          if (recusaAoAbrir != null) {
            return http.Response(jsonEncode({'message': recusaAoAbrir}), 422,
                headers: {'content-type': 'application/json; charset=utf-8'});
          }
          return http.Response(
              jsonEncode({
                'pedidoId': 'ped-1',
                'senha': 42,
                if (prefixo != null) 'senhaPrefixo': prefixo,
                'total': 7
              }),
              201,
              headers: {'content-type': 'application/json'});
        }
        if (req.url.path.endsWith('/vendas/ped-1/liberar')) {
          if (liberarFora) return http.Response('fora do ar', 503);
          // Como o Regem responde (`venderTotem`): o número e a letra, separados.
          return http.Response(
              jsonEncode({
                'comandaId': 'c1',
                'senha': 42,
                if (prefixo != null) 'senhaPrefixo': prefixo,
                'total': 7
              }),
              201,
              headers: {'content-type': 'application/json'});
        }
        if (req.url.path.endsWith('/vendas/ped-1/cancelar')) {
          return http.Response(jsonEncode({'ok': true}), 201,
              headers: {'content-type': 'application/json'});
        }
        return http.Response('{}', 200,
            headers: {'content-type': 'application/json'});
      });

  Future<void> ateOPagamento(
    WidgetTester tester, {
    required http.Client client,
    FakeOutcome outcome = FakeOutcome.approved,
    FakePaymentProvider? maquininha,
  }) async {
    final snap = MenuSnapshot.fromPublicadoJson(publicadoFixture);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        menuProvider.overrideWith((ref) async => snap),
        orderRepositoryProvider.overrideWith((ref) => FakeOrderRepository()),
        hostServidorProvider.overrideWith(_ComServidor.new),
        gogemApiProvider.overrideWithValue(GogemApi(
            baseUrl: 'https://servidor.loja/api/v1',
            bearer: '',
            deviceToken: 'tok',
            client: client)),
        paymentProviderProvider.overrideWithValue(maquininha ??
            FakePaymentProvider(outcome: outcome, delay: Duration.zero)),
      ],
      child: const GogemKioskApp(iniciarSync: false),
    ));
    await tester.pump(const Duration(milliseconds: 300));
    final container =
        ProviderScope.containerOf(tester.element(find.byType(MaterialApp)));
    container.read(cartProvider.notifier).adicionar(
        ItemCarrinho(produto: snap.produtos[1], selecoes: const {}));
    _ir(tester, '/carrinho');
    await _bombear(tester);
    await tester.tap(find.byKey(const ValueKey('continuar')));
    await _bombear(tester);
    await tester.tap(find.byKey(const ValueKey('pular')));
    await _bombear(tester);
    expect(find.text('PAGAMENTO'), findsOneWidget);
  }

  setUp(() {
    chamadas = [];
    corpos = {};
  });

  String senhaNaTela(WidgetTester t) =>
      t.widget<Text>(find.byKey(const ValueKey('senha'))).data!;

  testWidgets('aprovado: abre o retido, mostra a senha do servidor e LIBERA',
      (tester) async {
    await ateOPagamento(tester, client: servidorFake());
    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(seconds: 1));
    await _bombear(tester);

    // Retido primeiro, liberar depois — nunca a venda direta.
    expect(chamadas, contains('POST /api/v1/vendas/retido'));
    expect(chamadas, contains('POST /api/v1/vendas/ped-1/liberar'));
    expect(chamadas.any((c) => c.endsWith('POST /api/v1/vendas')), isFalse);

    expect(find.text('PEDIDO CONFIRMADO!'), findsOneWidget);
    // A senha na tela é a do SERVIDOR (42), não a sequencial local do totem.
    expect(find.textContaining('42'), findsWidgets);
  });

  testWidgets('recusado: o retido NAO e encerrado e aparece cancelar a compra',
      (tester) async {
    await ateOPagamento(tester,
        client: servidorFake(), outcome: FakeOutcome.denied);
    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(seconds: 1));
    await _bombear(tester);

    expect(find.byKey(const ValueKey('pagamento-erro')), findsOneWidget);
    expect(chamadas, contains('POST /api/v1/vendas/retido'));
    // Recusa não cancela: o cliente ainda pode tentar de novo com a MESMA senha.
    expect(chamadas.any((c) => c.contains('cancelar')), isFalse);
    expect(find.byKey(const ValueKey('cancelar-compra')), findsOneWidget);
  });

  testWidgets('cliente desiste: cancela no servidor e volta ao inicio',
      (tester) async {
    await ateOPagamento(tester,
        client: servidorFake(), outcome: FakeOutcome.denied);
    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(seconds: 1));
    await _bombear(tester);

    await tester.tap(find.byKey(const ValueKey('cancelar-compra')));
    await _bombear(tester);
    expect(chamadas, contains('POST /api/v1/vendas/ped-1/cancelar'));
  });

  testWidgets('servidor fora: nao cobra — avisa e nao deixa pedido orfao',
      (tester) async {
    await ateOPagamento(tester, client: servidorFake(falhaAoAbrir: true));
    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(seconds: 1));
    await _bombear(tester);

    // Cobrar sem conseguir registrar deixaria o cliente pago e a cozinha sem pedido.
    expect(find.byKey(const ValueKey('pagamento-erro')), findsOneWidget);
    expect(chamadas.any((c) => c.contains('liberar')), isFalse);
  });

  testWidgets('a senha vem com a letra da série: o número sozinho repete o do balcão',
      (tester) async {
    await ateOPagamento(tester, client: servidorFake(prefixo: 'T'));
    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await _bombear(tester, 20);
    expect(senhaNaTela(tester), 'T-42');
    // Não pergunta à nuvem: quem responde pelo pedido aqui é o servidor da loja.
    expect(chamadas.any((c) => c.contains('conferir')), isFalse);
    await tester.pump(const Duration(seconds: 41));
    await _bombear(tester);
  });

  testWidgets('recusou, pagou na 2ª tentativa e a loja caiu: segue a MESMA senha da loja',
      (tester) async {
    final maquininha = _RecusaEDepoisAprova();
    await ateOPagamento(tester,
        client: servidorFake(prefixo: 'T', liberarFora: true),
        maquininha: maquininha);
    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await _bombear(tester, 12);
    expect(find.byKey(const ValueKey('pagamento-erro')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await _bombear(tester, 10);
    await tester.pump(const Duration(seconds: 3)); // a pausa até a repetição
    await _bombear(tester, 20);

    expect(maquininha.cobrancas, 2);
    expect(chamadas.where((c) => c.endsWith('/vendas/retido')), hasLength(1));
    // A 2ª tentativa grava outra linha no totem, com outro número — que o balcão não conhece.
    expect(senhaNaTela(tester), 'T-42');
    // É a senha que a loja deu, mesmo sem a confirmação agora: não é provisória.
    expect(find.byKey(const ValueKey('aviso-senha-provisoria')), findsNothing);
    await tester.pump(const Duration(seconds: 41));
    await _bombear(tester);
  });

  testWidgets('a loja RECUSA o pedido: manda ao balcão, sem cobrar nem falar em conexão',
      (tester) async {
    final maquininha = _RecusaEDepoisAprova();
    await ateOPagamento(tester,
        client: servidorFake(recusaAoAbrir: 'Código(s) PDV não encontrado(s): 301'),
        maquininha: maquininha);
    await tester.tap(find.byKey(const ValueKey('forma-cartao')));
    await _bombear(tester, 12);

    expect(maquininha.cobrancas, 0);
    expect(find.textContaining('Peça no balcão — nada foi cobrado.'), findsOneWidget);
    expect(find.textContaining('Sem conexão'), findsNothing);
    // O motivo técnico vai para o relatório, não para o cliente.
    expect(corpos['POST /api/v1/vendas/falha'], contains('301'));
  });
}

void _ir(WidgetTester t, String path) {
  final ctx = t.element(find.byType(Scaffold).first);
  GoRouter.of(ctx).go(path);
}

/// Mesma cadência do teste de checkout (8 × 100ms): menos que isso e a tela de
/// identificação ainda não montou quando o teste procura o botão.
Future<void> _bombear(WidgetTester t, [int vezes = 8]) async {
  for (var i = 0; i < vezes; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}
