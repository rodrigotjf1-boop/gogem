import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:gogem_kiosk/data/catalog/aparencia.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/domain/order/cart.dart';
import 'package:gogem_kiosk/features/pedido/produto_screen.dart';
import 'package:gogem_kiosk/features/templates/kiosk_template.dart';
import 'package:gogem_kiosk/features/templates/movimento.dart';
import 'package:gogem_kiosk/features/templates/providers.dart';

/// Em TODOS os modelos, a etapa que deixa repetir a opção ganha o "− 1 +" embaixo de cada
/// opção: o combo de 4 sanduíches com 3 opções aparecia "Esgotado" porque o totem só deixava
/// escolher cada uma uma vez (pergunta do dono, 26/12/2026). O laço passa por todo modelo
/// REGISTRADO (V38).

OpcaoComplemento _op(String id, String nome, [int delta = 0]) => OpcaoComplemento(
      id: id,
      nome: nome,
      precoCentavosDelta: delta,
      imagemUrl: null,
      externalRefs: const [],
    );

Produto _combo(List<GrupoComplemento> grupos) => Produto(
      id: 'p1',
      categoriaId: 'c1',
      nome: 'Combo da turma',
      descricao: '4 sanduíches à sua escolha',
      precoCentavos: 9900,
      disponivel: true,
      imagemUrl: null,
      externalRefs: const [],
      grupos: grupos,
    );

/// 4 sanduíches entre 3 opções: só dá para completar repetindo.
final _comRepeticao = _combo([
  GrupoComplemento(
    id: 'g1',
    nome: 'Escolha os sanduíches',
    min: 4,
    max: 4,
    obrigatorio: true,
    permiteRepetir: true,
    opcoes: [_op('s1', 'Burger da casa'), _op('s2', 'Burger de frango'), _op('s3', 'Burger especial', 300)],
  ),
]);

/// Muitas opções de nome comprido, para a grade mais apertada de cada modelo, e a etapa vizinha
/// que NÃO deixa repetir.
final _cheio = _combo([
  GrupoComplemento(
    id: 'g1',
    nome: 'Escolha os sanduíches do combo',
    min: 10,
    max: 10,
    obrigatorio: true,
    permiteRepetir: true,
    opcoes: [
      for (var i = 0; i < 9; i++) _op('s$i', i % 3 == 0 ? 'Simples $i' : 'Sanduíche artesanal com bacon e cheddar número $i',
            i.isEven ? 0 : 1250),
    ],
  ),
  GrupoComplemento(
    id: 'g2',
    nome: 'Molhos',
    min: 0,
    max: 3,
    obrigatorio: false,
    opcoes: [_op('m1', 'Barbecue'), _op('m2', 'Maionese da casa'), _op('m3', 'Mostarda')],
  ),
]);

Future<void> _passos(WidgetTester t) async {
  for (var i = 0; i < 4; i++) {
    await t.pump(const Duration(milliseconds: 300));
  }
}

Future<ProviderContainer> _abrir(WidgetTester t, String chave, Size tamanho, Produto produto) async {
  t.view.physicalSize = tamanho;
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  final container = ProviderContainer(overrides: [
    aparenciaProvider.overrideWith((ref) async => Aparencia.fromJson({'temaPreset': chave})),
    menuProvider.overrideWith((ref) async => MenuSnapshot(versao: 1, categorias: const [], produtos: [produto])),
    movimentoProvider.overrideWithValue(Movimento.parado),
  ]);
  addTearDown(container.dispose);
  final rotas = GoRouter(initialLocation: '/produto/p1', routes: [
    GoRoute(path: '/produto/:id', builder: (_, s) => ProdutoScreen(produtoId: s.pathParameters['id']!)),
    GoRoute(path: '/carrinho', builder: (_, __) => const Scaffold(body: Text('SACOLA'))),
  ]);
  await t.pumpWidget(UncontrolledProviderScope(
    container: container,
    child: MaterialApp.router(routerConfig: rotas),
  ));
  await _passos(t);
  return container;
}

String _vezes(WidgetTester t, String id) => t.widget<Text>(find.byKey(ValueKey('rep-$id-valor'))).data!;

Future<void> _tocar(WidgetTester t, String chave) async {
  final alvo = find.byKey(ValueKey(chave));
  await t.ensureVisible(alvo);
  await t.pump();
  await t.tapAt(t.getTopLeft(alvo) + const Offset(20, 20));
  await _passos(t);
}

void main() {
  for (final chave in templatesRegistrados) {
    for (final tamanho in const [Size(1080, 1920), Size(800, 600)]) {
      final medida = '${tamanho.width.toInt()}×${tamanho.height.toInt()}';

      testWidgets('$chave ($medida): o combo de 4 com 3 opções se completa repetindo', (t) async {
        final container = await _abrir(t, chave, tamanho, _comRepeticao);
        expect(find.text('Escolha 4 · pode repetir', findRichText: true), findsOneWidget);
        expect([for (final s in ['s1', 's2', 's3']) _vezes(t, s)], ['0', '0', '0']);

        // Tocar no cartão soma um; o "+" também.
        await _tocar(t, 'op-s1');
        expect(_vezes(t, 's1'), '1');
        await _tocar(t, 'rep-s1-mais');
        await _tocar(t, 'rep-s1-mais');
        await _tocar(t, 'rep-s2-mais');
        expect([for (final s in ['s1', 's2', 's3']) _vezes(t, s)], ['3', '1', '0']);

        // Completa: não cabe a quinta, nem pelo "+", nem pelo cartão.
        await _tocar(t, 'rep-s3-mais');
        await _tocar(t, 'op-s3');
        expect(_vezes(t, 's3'), '0');

        // O "−" tira uma só; o de quem está em zero não faz nada.
        await _tocar(t, 'rep-s3-menos');
        await _tocar(t, 'rep-s1-menos');
        expect([for (final s in ['s1', 's2', 's3']) _vezes(t, s)], ['2', '1', '0']);
        await _tocar(t, 'adicionar');
        expect(find.text('SACOLA'), findsNothing, reason: 'faltava uma');
        await _tocar(t, 'rep-s3-mais');
        await _tocar(t, 'adicionar');
        expect(find.text('SACOLA'), findsOneWidget);

        final item = container.read(cartProvider).itens.single;
        expect([for (final o in item.selecoes['g1']!) o.id], ['s1', 's1', 's2', 's3']);
        expect(item.totalCentavos, 9900 + 300);
        expect(t.takeException(), isNull);
      });

      testWidgets('$chave ($medida): o "− 1 +" cabe embaixo de cada opção', (t) async {
        await _abrir(t, chave, tamanho, _cheio);
        // Com a moldura de "falta escolher" a etapa estreita: é a medida mais apertada.
        await _tocar(t, 'adicionar');
        expect(find.byKey(const ValueKey('falta-g1')), findsOneWidget);
        // Nove numa opção só: o "+" continua inteiro com o número escrito.
        for (var i = 0; i < 9; i++) {
          await _tocar(t, 'rep-s0-mais');
        }
        expect(_vezes(t, 's0'), '9');
        for (var i = 0; i < 9; i++) {
          await t.ensureVisible(find.byKey(ValueKey('rep-s$i-mais')));
          await t.pump();
          final cartao = t.getRect(find.byKey(ValueKey('op-s$i')));
          final menos = t.getRect(find.byKey(ValueKey('rep-s$i-menos')));
          final mais = t.getRect(find.byKey(ValueKey('rep-s$i-mais')));
          expect(menos.top, greaterThanOrEqualTo(cartao.bottom - .5), reason: 'opção $i: por cima do cartão');
          expect(menos.left, greaterThanOrEqualTo(cartao.left - .5), reason: 'opção $i: vaza à esquerda');
          expect(mais.right, lessThanOrEqualTo(cartao.right + .5), reason: 'opção $i: vaza à direita');
          // Alvo de toque: 72 px de desenho (docs/templates/00 §3.5).
          expect(mais.width, closeTo(72 * tamanho.width / 1080, .5));
        }
        // Na mesma linha de cartões, os contadores ficam na mesma altura (nomes de 1 e 2 linhas,
        // com e sem preço).
        double topo(String chave) => t.getRect(find.byKey(ValueKey(chave))).top;
        for (var i = 1; i < 9; i++) {
          if ((topo('op-s$i') - topo('op-s${i - 1}')).abs() < 1) {
            expect(topo('rep-s$i-mais'), closeTo(topo('rep-s${i - 1}-mais'), .5), reason: 'opção $i');
          }
        }
        // A etapa que não deixa repetir segue sem o contador.
        expect(find.byKey(const ValueKey('rep-m1-mais')), findsNothing);
        expect(t.takeException(), isNull);
      });
    }
  }
}
