import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:gogem_kiosk/data/catalog/aparencia.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/features/pedido/produto_screen.dart';
import 'package:gogem_kiosk/features/templates/comum/grupo_em_falta.dart';
import 'package:gogem_kiosk/features/templates/kiosk_template.dart';
import 'package:gogem_kiosk/features/templates/movimento.dart';
import 'package:gogem_kiosk/features/templates/providers.dart';

/// Em TODOS os modelos, tocar "Adicionar" com um grupo obrigatório sem escolha leva o cliente
/// até ele: a tela rola, o grupo ganha o aviso "Escolha 1 opção para continuar" e nada vai
/// para a sacola. Antes o botão só ficava apagado e o cliente não achava o que faltava
/// (pedido do dono, 09/12/2026). O laço passa por todo modelo REGISTRADO (V38).

OpcaoComplemento _op(String id, String nome, [int delta = 0]) => OpcaoComplemento(
      id: id,
      nome: nome,
      precoCentavosDelta: delta,
      imagemUrl: null,
      externalRefs: const [],
    );

/// Dois grupos opcionais grandes em cima e o obrigatório no fim, fora da tela.
final _produto = Produto(
  id: 'p1',
  categoriaId: 'c1',
  nome: 'Duplo Bacon',
  descricao: '2 blends de 120 g, cheddar e bacon',
  precoCentavos: 3000,
  disponivel: true,
  imagemUrl: null,
  externalRefs: const [],
  grupos: [
    GrupoComplemento(
      id: 'g1',
      nome: 'Adicionais',
      min: 0,
      max: 30,
      obrigatorio: false,
      opcoes: [for (var i = 0; i < 30; i++) _op('a$i', 'Adicional $i', 300)],
    ),
    GrupoComplemento(
      id: 'g2',
      nome: 'Molhos',
      min: 0,
      max: 20,
      obrigatorio: false,
      opcoes: [for (var i = 0; i < 20; i++) _op('m$i', 'Molho $i')],
    ),
    GrupoComplemento(
      id: 'g3',
      nome: 'Ponto da carne',
      min: 1,
      max: 1,
      obrigatorio: true,
      opcoes: [_op('c1', 'Ao ponto'), _op('c2', 'Bem passado')],
    ),
  ],
);

Future<void> _passos(WidgetTester t) async {
  for (var i = 0; i < 4; i++) {
    await t.pump(const Duration(milliseconds: 300));
  }
}

void main() {
  group('textoDoQueFalta', () {
    final g = _produto.grupos[2];
    test('nada escolhido', () => expect(textoDoQueFalta(g, const []), 'Escolha 1 opção para continuar'));
    test('mínimo 3 com 1 escolhida', () {
      const g3 = GrupoComplemento(id: 'x', nome: 'X', min: 3, max: 5, obrigatorio: true, opcoes: []);
      expect(textoDoQueFalta(g3, [_op('a', 'A')]), 'Escolha mais 2 opções para continuar');
    });
    test('primeiroGrupoEmFalta segue a ordem da tela', () {
      expect(primeiroGrupoEmFalta(_produto.grupos, const {})?.id, 'g3');
      expect(primeiroGrupoEmFalta(_produto.grupos, {'g3': [_op('c1', 'Ao ponto')]}), isNull);
    });
  });

  for (final chave in templatesRegistrados) {
    for (final tamanho in const [Size(1080, 1920), Size(800, 600)]) {
      testWidgets(
          '$chave (${tamanho.width.toInt()}×${tamanho.height.toInt()}): "Adicionar" sem o '
          'obrigatório rola até ele e avisa o que falta', (t) async {
        t.view.physicalSize = tamanho;
        t.view.devicePixelRatio = 1;
        addTearDown(t.view.reset);
        final rotas = GoRouter(initialLocation: '/produto/p1', routes: [
          GoRoute(path: '/produto/:id', builder: (_, s) => ProdutoScreen(produtoId: s.pathParameters['id']!)),
          GoRoute(path: '/carrinho', builder: (_, __) => const Scaffold(body: Text('SACOLA'))),
        ]);
        await t.pumpWidget(ProviderScope(
          overrides: [
            aparenciaProvider.overrideWith((ref) async => Aparencia.fromJson({'temaPreset': chave})),
            menuProvider.overrideWith(
                (ref) async => MenuSnapshot(versao: 1, categorias: const [], produtos: [_produto])),
            movimentoProvider.overrideWithValue(Movimento.parado),
          ],
          child: MaterialApp.router(routerConfig: rotas),
        ));
        await _passos(t);

        // O grupo obrigatório começa fora da tela e sem aviso.
        final opcao = find.byKey(const ValueKey('op-c1'));
        expect(t.getRect(opcao).top, greaterThan(tamanho.height));
        expect(find.byKey(const ValueKey('falta-g3')), findsNothing);

        // "Adicionar" sem o obrigatório: não vai à sacola; rola até o grupo e avisa.
        await t.tap(find.byKey(const ValueKey('adicionar')));
        await _passos(t);
        expect(find.text('SACOLA'), findsNothing);
        final aviso = find.byKey(const ValueKey('falta-g3'));
        expect(aviso, findsOneWidget);
        expect(find.text('Escolha 1 opção para continuar'), findsOneWidget);
        final r = t.getRect(aviso);
        expect(r.top, greaterThanOrEqualTo(0));
        expect(r.top, lessThan(tamanho.height));

        // Escolheu: o aviso some e o "Adicionar" leva à sacola.
        // No alto do cartão: deitado (800×600) a faixa que rola é mais baixa que o cartão e o
        // meio dele fica sob o rodapé.
        await t.ensureVisible(opcao);
        await t.pump();
        await t.tapAt(t.getTopLeft(opcao) + const Offset(12, 12));
        await _passos(t);
        expect(find.byKey(const ValueKey('falta-g3')), findsNothing);
        await t.tap(find.byKey(const ValueKey('adicionar')));
        await _passos(t);
        expect(find.text('SACOLA'), findsOneWidget);
        expect(t.takeException(), isNull);
      });
    }
  }
}
