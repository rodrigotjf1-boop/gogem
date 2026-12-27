import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/core/theme/gogem_theme.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/features/pedido/produto_screen.dart';
import 'fixtures.dart';

/// Fixture com grupo OBRIGATÓRIO para exercitar o bloqueio do botão.
Map<String, dynamic> comGrupoObrigatorio() {
  final f = Map<String, dynamic>.from(publicadoFixture);
  final snap = Map<String, dynamic>.from(f['snapshot'] as Map);
  final produtos = List<Map<String, dynamic>>.from(
      (snap['produtos'] as List).cast<Map<String, dynamic>>());
  produtos[0] = {
    ...produtos[0],
    'grupos': [
      {
        'id': 'gPonto',
        'nome': 'Ponto da carne',
        'min': 1,
        'max': 1,
        'obrigatorio': true,
        'opcoes': [
          {'id': 'mal', 'nome': 'Mal passado', 'precoCentavosDelta': 0, 'externalRefs': []},
          {'id': 'bem', 'nome': 'Bem passado', 'precoCentavosDelta': 0, 'externalRefs': []},
        ]
      },
      ...(produtos[0]['grupos'] as List),
    ]
  };
  snap['produtos'] = produtos;
  f['snapshot'] = snap;
  return f;
}

/// A etapa pede 2 e só tem uma opção: fecha repetindo (ERR-094).
Map<String, dynamic> comRepeticao() {
  final f = comGrupoObrigatorio();
  final p = ((f['snapshot'] as Map)['produtos'] as List).first as Map<String, dynamic>;
  p['grupos'] = [
    {
      'id': 'gRep',
      'nome': 'Escolha os sanduíches',
      'min': 2,
      'max': 2,
      'permiteRepetir': true,
      'opcoes': [
        {'id': 'sa', 'nome': 'Da casa', 'precoCentavosDelta': 200, 'externalRefs': []},
      ]
    },
  ];
  return f;
}

void main() {
  testWidgets('bloqueia ADICIONAR até o grupo obrigatório e soma delta ao vivo',
      (tester) async {
    final snap = MenuSnapshot.fromPublicadoJson(comGrupoObrigatorio());
    await tester.pumpWidget(ProviderScope(
      overrides: [menuProvider.overrideWith((ref) async => snap)],
      child: MaterialApp(
          theme: gogemTheme(), home: const ProdutoScreen(produtoId: 'p1')),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));

    FilledButton btn() =>
        tester.widget<FilledButton>(find.byKey(const ValueKey('adicionar')));
    expect(btn().onPressed, isNull); // obrigatório pendente
    expect(find.text('ADICIONAR · R\$ 29,90'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('op-mal')));
    await tester.pump();
    expect(btn().onPressed, isNotNull); // liberado

    await tester.tap(find.byKey(const ValueKey('op-o1'))); // Bacon +4,00
    await tester.pump();
    expect(find.text('ADICIONAR · R\$ 33,90'), findsOneWidget);

    // max=1 age como rádio: trocar o ponto não desabilita
    await tester.tap(find.byKey(const ValueKey('op-bem')));
    await tester.pump();
    expect(btn().onPressed, isNotNull);
  });

  testWidgets('a etapa que deixa repetir soma e tira a mesma opção', (tester) async {
    final snap = MenuSnapshot.fromPublicadoJson(comRepeticao()).aplicarDisponibilidade(null);
    expect(snap.porId('p1')!.disponivel, isTrue);
    await tester.pumpWidget(ProviderScope(
      overrides: [menuProvider.overrideWith((ref) async => snap)],
      child: MaterialApp(
          theme: gogemTheme(), home: const ProdutoScreen(produtoId: 'p1')),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    String vezes() => tester.widget<Text>(find.byKey(const ValueKey('rep-sa-valor'))).data!;
    Future<void> tocar(String chave) async {
      await tester.tap(find.byKey(ValueKey(chave)));
      await tester.pump();
    }

    expect(vezes(), '0');
    await tocar('rep-sa-menos'); // em zero: nada, e o toque não cai na linha (que somaria uma)
    expect(vezes(), '0');
    await tocar('op-sa');
    await tocar('rep-sa-mais');
    expect(vezes(), '2');
    expect(find.text('ADICIONAR · R\$ 33,90'), findsOneWidget);
    await tocar('rep-sa-mais'); // cheia
    expect(vezes(), '2');
    await tocar('rep-sa-menos');
    expect(vezes(), '1');
    expect(tester.widget<FilledButton>(find.byKey(const ValueKey('adicionar'))).onPressed, isNull);
    expect(tester.takeException(), isNull);
  });
}
