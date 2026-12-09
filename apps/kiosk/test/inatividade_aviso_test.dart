import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/core/kiosk/inatividade_guard.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/domain/order/cart.dart';
import 'package:gogem_kiosk/domain/order/order_models.dart';
import 'fixtures.dart';

/// Pedido do dono (09/12/2026): 1 min sem toque no meio do pedido abre o aviso "Você ainda
/// está aí?" com a contagem de 20 s; zerou, o pedido é descartado e o totem volta ao início.
/// Um toque continua o pedido (e não aperta o que está embaixo). Fora do pedido, volta
/// direto. Nunca durante uma venda (ERR-021).

class _Montagem {
  _Montagem(this.avisar);
  bool avisar;
  int expirou = 0;
  int apertouEmbaixo = 0;
  late ProviderContainer container;
}

Future<_Montagem> _montar(WidgetTester t, {bool avisar = true}) async {
  final m = _Montagem(avisar);
  await t.pumpWidget(ProviderScope(
    child: MaterialApp(
      builder: (context, child) => InatividadeGuard(
        aoExpirar: () => m.expirou++,
        deveAvisar: () => m.avisar,
        child: child ?? const SizedBox.shrink(),
      ),
      home: Scaffold(
        body: Center(
          child: ElevatedButton(
            key: const ValueKey('botao-embaixo'),
            onPressed: () => m.apertouEmbaixo++,
            child: const Text('Adicionar'),
          ),
        ),
      ),
    ),
  ));
  m.container = ProviderScope.containerOf(t.element(find.byType(MaterialApp)));
  final snap = MenuSnapshot.fromPublicadoJson(publicadoFixture);
  m.container
      .read(cartProvider.notifier)
      .adicionar(ItemCarrinho(produto: snap.produtos[1], selecoes: const {}));
  return m;
}

void main() {
  test('as telas do pedido avisam; descanso, pareamento, painel e confirmação não', () {
    for (final r in [
      '/catalogo',
      '/produto/abc',
      '/carrinho',
      '/peca-tambem',
      '/identificacao',
      '/pagamento',
    ]) {
      expect(rotaComAvisoDeInatividade(r), isTrue, reason: r);
    }
    for (final r in ['/descanso', '/parear', '/admin', '/admin/painel', '/confirmacao', '/nao-concluida']) {
      expect(rotaComAvisoDeInatividade(r), isFalse, reason: r);
    }
    expect(limiteDeInatividade, const Duration(minutes: 1));
    expect(contagemDoAviso, const Duration(seconds: 20));
  });

  testWidgets('1 min sem toque no pedido: aviso com 20 s; zerou, descarta o pedido e volta ao início',
      (t) async {
    final m = await _montar(t);

    await t.pump(const Duration(seconds: 59));
    expect(find.byKey(const ValueKey('aviso-inatividade')), findsNothing);

    await t.pump(const Duration(seconds: 1));
    expect(find.text('Você ainda está aí?'), findsOneWidget);
    expect(find.text('20'), findsOneWidget);
    expect(m.expirou, 0);

    await t.pump(const Duration(seconds: 5));
    expect(find.text('15'), findsOneWidget);
    expect(m.container.read(cartProvider).vazio, isFalse, reason: 'ainda na contagem');

    await t.pump(const Duration(seconds: 15));
    expect(find.byKey(const ValueKey('aviso-inatividade')), findsNothing);
    expect(m.expirou, 1);
    expect(m.container.read(cartProvider).vazio, isTrue);
  });

  testWidgets('um toque durante a contagem continua o pedido e não aperta o botão de baixo',
      (t) async {
    final m = await _montar(t);
    await t.pump(const Duration(seconds: 60));
    await t.pump(const Duration(seconds: 3));
    expect(find.text('17'), findsOneWidget);

    await t.tap(find.byKey(const ValueKey('aviso-inatividade')));
    await t.pump();
    expect(find.byKey(const ValueKey('aviso-inatividade')), findsNothing);
    expect(m.apertouEmbaixo, 0, reason: 'o toque que tira o aviso não chega ao pedido');

    // A contagem não continua por trás: o prazo recomeçou do zero.
    await t.pump(const Duration(seconds: 30));
    expect(m.expirou, 0);
    expect(m.container.read(cartProvider).vazio, isFalse);
    expect(find.byKey(const ValueKey('aviso-inatividade')), findsNothing);

    // Depois do aviso, os toques voltam a chegar ao pedido.
    await t.tap(find.byKey(const ValueKey('botao-embaixo')));
    expect(m.apertouEmbaixo, 1);
  });

  testWidgets('fora do pedido (descanso, painel): volta direto em 1 min, sem aviso', (t) async {
    final m = await _montar(t, avisar: false);
    await t.pump(const Duration(seconds: 60));
    expect(find.byKey(const ValueKey('aviso-inatividade')), findsNothing);
    expect(m.expirou, 1);
    expect(m.container.read(cartProvider).vazio, isTrue);
  });

  testWidgets('venda em andamento: nem aviso nem retorno (ERR-021)', (t) async {
    final m = await _montar(t);
    m.container.read(vendaEmAndamentoDesdeProvider.notifier).state = DateTime.now();
    await t.pump();

    await t.pump(const Duration(seconds: 60));
    await t.pump(const Duration(seconds: 25));
    expect(find.byKey(const ValueKey('aviso-inatividade')), findsNothing);
    expect(m.expirou, 0);
    expect(m.container.read(cartProvider).vazio, isFalse);

    // A venda acabou: o prazo recomeça do zero e só então o aviso pode vir.
    m.container.read(vendaEmAndamentoDesdeProvider.notifier).state = null;
    await t.pump();
    await t.pump(const Duration(seconds: 60));
    expect(find.text('Você ainda está aí?'), findsOneWidget);
    await t.pump(const Duration(seconds: 20));
    expect(m.expirou, 1);
  });
}
