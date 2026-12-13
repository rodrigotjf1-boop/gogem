import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:gogem_kiosk/core/pareamento/device_token.dart';
import 'package:gogem_kiosk/core/router.dart' show destinoDoPortao;
import 'package:gogem_kiosk/data/catalog/aparencia.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/domain/fiscal/fiscal_loja.dart';
import 'package:gogem_kiosk/features/pareamento/pareamento_screen.dart';
import 'package:gogem_kiosk/features/pedido/identificacao_screen.dart';
import 'package:gogem_kiosk/features/privacidade/politica_privacidade.dart';
import 'package:gogem_kiosk/features/privacidade/privacidade_screen.dart';
import 'package:gogem_kiosk/features/templates/kiosk_template.dart';
import 'package:gogem_kiosk/features/templates/movimento.dart';
import 'package:gogem_kiosk/features/templates/providers.dart';

/// A política de privacidade DENTRO do app (Google Play, ERR-058): o pareamento (a entrada,
/// antes de parear) e a "Seus dados" de TODOS os modelos (V20) têm o link, e ele abre e
/// volta sem perder a tela de baixo.

Future<void> _passos(WidgetTester t) async {
  for (var i = 0; i < 4; i++) {
    await t.pump(const Duration(milliseconds: 300));
  }
}

const _link = ValueKey('link-privacidade');

void main() {
  group('portão do roteador', () {
    test('sem pareamento, a política abre; o resto vai para o pareamento', () {
      expect(destinoDoPortao(PairStatus.naoPareado, '/privacidade'), isNull);
      expect(destinoDoPortao(PairStatus.naoPareado, '/parear'), isNull);
      expect(destinoDoPortao(PairStatus.naoPareado, '/descanso'), '/parear');
      expect(destinoDoPortao(PairStatus.naoPareado, '/identificacao'), '/parear');
      expect(destinoDoPortao(PairStatus.naoPareado, '/admin'), '/parear');
    });

    test('pareado sai do pareamento e abre a política', () {
      expect(destinoDoPortao(PairStatus.pareado, '/parear'), '/descanso');
      expect(destinoDoPortao(PairStatus.pareado, '/privacidade'), isNull);
      expect(destinoDoPortao(PairStatus.pareado, '/descanso'), isNull);
    });

    test('enquanto o boot carrega, não redireciona', () {
      expect(destinoDoPortao(PairStatus.carregando, '/descanso'), isNull);
      expect(destinoDoPortao(PairStatus.carregando, '/privacidade'), isNull);
    });
  });

  group('o texto da política', () {
    final texto = [
      for (final s in secoesPolitica) ...[s.titulo, ...s.paragrafos],
    ].join('\n');

    test('diz o que o totem coleta, com quem divide, os direitos e a exclusão', () {
      for (final assunto in [
        'Nome (opcional)',
        'CPF (opcional)',
        'Itens e valor do pedido',
        'Mercado Pago',
        'registros de erro',
        'não identificam você',
        'ID de publicidade',
        'Lei 13.709/2018',
        'exclusão',
        'Exclusão de dados',
      ]) {
        expect(texto, contains(assunto), reason: 'falta "$assunto" na política do app');
      }
      expect(texto, contains(kEmailPrivacidade));
      expect(texto, contains(kUrlPoliticaPrivacidade));
    });

    test('a página é a mesma do campo do Play Console, em HTTPS', () {
      expect(kUrlPoliticaPrivacidade, 'https://gogem.com.br/privacidade/');
    });

    test('sem CNPJ nem CPF escrito no app (o site traz os dados da empresa)', () {
      expect(RegExp(r'\d{2}\.?\d{3}\.?\d{3}/?\d{4}-?\d{2}').hasMatch(texto), isFalse);
      expect(RegExp(r'\d{3}\.\d{3}\.\d{3}-\d{2}').hasMatch(texto), isFalse);
    });
  });

  testWidgets('pareamento: o link abre a política antes de parear e volta', (t) async {
    t.view.physicalSize = const Size(1080, 1920);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final rotas = GoRouter(
      initialLocation: '/parear',
      redirect: (_, s) => destinoDoPortao(PairStatus.naoPareado, s.matchedLocation),
      routes: [
        GoRoute(path: '/parear', builder: (_, __) => const PareamentoScreen()),
        GoRoute(path: '/privacidade', builder: (_, __) => const PrivacidadeScreen()),
        GoRoute(path: '/descanso', builder: (_, __) => const Scaffold(body: Text('DESCANSO'))),
      ],
    );
    await t.pumpWidget(ProviderScope(child: MaterialApp.router(routerConfig: rotas)));
    await _passos(t);

    expect(find.text('PAREAR TOTEM'), findsOneWidget);
    await t.tap(find.byKey(_link));
    await _passos(t);
    expect(find.byType(PrivacidadeScreen), findsOneWidget);
    expect(find.text('Política de privacidade'), findsOneWidget);
    expect(find.text('O que o totem coleta'), findsOneWidget);

    await t.tap(find.byKey(const ValueKey('privacidade-voltar')));
    await _passos(t);
    expect(find.byType(PrivacidadeScreen), findsNothing);
    expect(find.text('PAREAR TOTEM'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('a política aberta direto (sem tela embaixo) volta ao descanso', (t) async {
    final rotas = GoRouter(initialLocation: '/privacidade', routes: [
      GoRoute(path: '/privacidade', builder: (_, __) => const PrivacidadeScreen()),
      GoRoute(path: '/descanso', builder: (_, __) => const Scaffold(body: Text('DESCANSO'))),
    ]);
    await t.pumpWidget(MaterialApp.router(routerConfig: rotas));
    await _passos(t);
    // O fim da lista: o QR e o endereço para ler no celular.
    await t.scrollUntilVisible(find.byKey(const ValueKey('privacidade-qr')), 300,
        scrollable: find.descendant(
            of: find.byKey(const ValueKey('privacidade-texto')), matching: find.byType(Scrollable)));
    expect(find.textContaining(kUrlPoliticaPrivacidade), findsWidgets);
    await t.tap(find.byKey(const ValueKey('privacidade-voltar')));
    await _passos(t);
    expect(find.text('DESCANSO'), findsOneWidget);
  });

  // Todo modelo que a tela "Seus dados" desenha: o padrão, o GoGen e os registrados (V20).
  for (final chave in ['padrao', 'gogen', ...templatesRegistrados]) {
    for (final tamanho in const [Size(1080, 1920), Size(800, 600)]) {
      testWidgets(
          '$chave (${tamanho.width.toInt()}×${tamanho.height.toInt()}): "Seus dados" tem o '
          'link da política, que abre e volta para a mesma tela', (t) async {
        t.view.physicalSize = tamanho;
        t.view.devicePixelRatio = 1;
        addTearDown(t.view.reset);
        final rotas = GoRouter(initialLocation: '/identificacao', routes: [
          GoRoute(path: '/identificacao', builder: (_, __) => const IdentificacaoScreen()),
          GoRoute(path: '/privacidade', builder: (_, __) => const PrivacidadeScreen()),
          GoRoute(path: '/carrinho', builder: (_, __) => const Scaffold(body: Text('SACOLA'))),
          GoRoute(path: '/pagamento', builder: (_, __) => const Scaffold(body: Text('PAGAMENTO'))),
          GoRoute(path: '/descanso', builder: (_, __) => const Scaffold(body: Text('DESCANSO'))),
        ]);
        await t.pumpWidget(ProviderScope(
          overrides: [
            aparenciaProvider
                .overrideWith((ref) async => Aparencia.fromJson({'temaPreset': chave})),
            fiscalProvider.overrideWith((ref) async => FiscalLoja.semFiscal),
            movimentoProvider.overrideWithValue(Movimento.parado),
          ],
          child: MaterialApp.router(routerConfig: rotas),
        ));
        await _passos(t);

        final link = find.byKey(_link);
        expect(link, findsOneWidget, reason: 'o modelo $chave não mostra o link da política');
        await t.ensureVisible(link);
        await t.pump();
        final r = t.getRect(link);
        expect(r.top, greaterThanOrEqualTo(0));
        expect(r.bottom, lessThanOrEqualTo(tamanho.height));
        // Alvo de toque de pelo menos 48 px (acessibilidade).
        expect(r.height, greaterThanOrEqualTo(48));

        await t.tap(link);
        await _passos(t);
        expect(find.byType(PrivacidadeScreen), findsOneWidget);

        await t.tap(find.byKey(const ValueKey('privacidade-voltar')));
        await _passos(t);
        expect(find.byType(PrivacidadeScreen), findsNothing);
        expect(find.byType(IdentificacaoScreen), findsOneWidget);
        expect(find.byKey(_link), findsOneWidget);
        expect(t.takeException(), isNull);
      });
    }
  }
}
