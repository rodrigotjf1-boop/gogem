import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:gogem_kiosk/core/theme/gogem_theme.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/domain/painel/senha_do_painel.dart';
import 'package:gogem_kiosk/features/admin/admin_gate_screen.dart';
import 'package:gogem_kiosk/features/admin/porta_do_painel.dart';
import 'db_helper.dart';
import 'fixtures.dart';

/// A de fábrica, lida do código: não se escreve em mais lugar nenhum.
final String deFabrica = RegExp(r"defaultValue: '(\d+)'")
    .firstMatch(File('lib/features/admin/admin_gate_screen.dart')
        .readAsStringSync())!
    .group(1)!;

final senhaDaLoja = SenhaDoPainel.deJson(senhaDaLojaFixture)!;

class _Memoria implements MemoriaDaPorta {
  int erros = 0;
  bool travada = false;
  @override
  Future<({int erros, bool travada})> ler() async =>
      (erros: erros, travada: travada);
  @override
  Future<void> gravar(int erros, {required bool travada}) async {
    this.erros = erros;
    this.travada = travada;
  }
}

Future<void> _abrir(WidgetTester tester, Future<SenhaDoPainel?> Function() ler,
    {_Memoria? memoria}) async {
  await tester.pumpWidget(ProviderScope(
    key: UniqueKey(), // cada chamada é um app que acabou de abrir
    overrides: [
      senhaDoPainelProvider.overrideWith((ref) => ler()),
      memoriaDaPortaProvider.overrideWithValue(memoria ?? _Memoria()),
    ],
    child: MaterialApp.router(
      theme: gogemTheme(),
      routerConfig: GoRouter(initialLocation: '/admin', routes: [
        GoRoute(path: '/admin', builder: (_, __) => const AdminGateScreen()),
        GoRoute(
            path: '/admin/painel', builder: (_, __) => const Text('ABRIU')),
        GoRoute(path: '/descanso', builder: (_, __) => const Text('DESCANSO')),
      ]),
    ),
  ));
  await tester.pump();
  await tester.pump();
}

Future<void> _digitar(WidgetTester tester, String senha) async {
  for (final n in senha.split('')) {
    await tester.tap(find.byKey(ValueKey('k$n')));
    await tester.pump();
  }
  await tester.pump(); // depois de conferir
}

Future<void> _errar(WidgetTester tester, int vezes) async {
  for (var i = 0; i < vezes; i++) {
    await _digitar(tester, '111111');
  }
}

String? _aviso() {
  final a = find.byKey(const ValueKey('aviso-da-porta')).evaluate();
  return a.isEmpty ? null : (a.single.widget as Text).data;
}

bool _tecladoAberto(WidgetTester tester) =>
    tester.widget<FilledButton>(find.byKey(const ValueKey('k7'))).enabled;

void main() {
  testWidgets('sem a senha da loja, abre com a de fábrica', (tester) async {
    await _abrir(tester, () async => null);
    await _digitar(tester, deFabrica);
    await tester.pumpAndSettle();
    expect(find.text('ABRIU'), findsOneWidget);
  });

  testWidgets('com a senha da loja, só ela abre', (tester) async {
    await _abrir(tester, () async => senhaDaLoja);
    // A de fábrica é mais curta: completada até o 6º número, é uma senha errada.
    await _digitar(tester, deFabrica.padRight(SenhaDoPainel.digitos, '0'));
    expect(find.text('ABRIU'), findsNothing);
    expect(_aviso(), 'Senha errada');
    await _digitar(tester, '480617');
    await tester.pumpAndSettle();
    expect(find.text('ABRIU'), findsOneWidget);
  });

  testWidgets('LIMPAR apaga o que foi digitado, sem contar erro',
      (tester) async {
    final memoria = _Memoria();
    await _abrir(tester, () async => senhaDaLoja, memoria: memoria);
    await _digitar(tester, '4899');
    await tester.tap(find.byKey(const ValueKey('k-limpar')));
    await tester.pump();
    await _digitar(tester, '480617');
    await tester.pumpAndSettle();
    expect(find.text('ABRIU'), findsOneWidget);
    expect(memoria.erros, 0);
  });

  testWidgets('sem conseguir ler a senha, o teclado não abre', (tester) async {
    await _abrir(tester, () async => throw const FormatException('ilegível'));
    expect(_tecladoAberto(tester), isFalse);
    expect(_aviso(), startsWith('Não consegui ler a senha'));
  });

  testWidgets('trava a cada 5 erros, por mais tempo a cada vez; acertar zera',
      (tester) async {
    final memoria = _Memoria();
    await _abrir(tester, () async => senhaDaLoja, memoria: memoria);
    await _errar(tester, 4);
    expect(_tecladoAberto(tester), isTrue);

    for (final (minutos, texto) in [
      (1, '1:00'),
      (2, '2:00'),
      (4, '4:00'),
      (8, '8:00'),
      (15, '15:00'),
      (15, '15:00'),
    ]) {
      await _errar(tester, 1);
      expect(_tecladoAberto(tester), isFalse);
      expect(_aviso(), 'Muitas tentativas. Tente de novo em $texto');
      expect(memoria.travada, isTrue);
      await tester.pump(Duration(minutes: minutos) - const Duration(seconds: 1));
      await tester.pump();
      expect(_aviso(), endsWith(' em 0:01'));
      expect(_tecladoAberto(tester), isFalse);
      await tester.pump(const Duration(seconds: 1));
      await tester.pump();
      expect(_tecladoAberto(tester), isTrue);
      expect(memoria.travada, isFalse);
      await _errar(tester, 4);
      expect(_tecladoAberto(tester), isTrue);
    }

    await _digitar(tester, '480617');
    await tester.pumpAndSettle();
    expect(find.text('ABRIU'), findsOneWidget);
    expect(memoria.erros, 0);
  });

  testWidgets('reiniciar o app no meio da espera não abre a porta',
      (tester) async {
    final memoria = _Memoria();
    await _abrir(tester, () async => senhaDaLoja, memoria: memoria);
    await _errar(tester, 5);
    await tester.pump(const Duration(seconds: 40));

    await _abrir(tester, () async => senhaDaLoja, memoria: memoria);
    expect(_tecladoAberto(tester), isFalse);
    expect(_aviso(), endsWith(' em 1:00'));
    await tester.pump(const Duration(minutes: 1));
    await tester.pump();
    expect(_tecladoAberto(tester), isTrue);

    // Cumprida a espera, reiniciar não trava de novo, e a conta continua de onde parou.
    await _abrir(tester, () async => senhaDaLoja, memoria: memoria);
    expect(_tecladoAberto(tester), isTrue);
    await _errar(tester, 5);
    expect(_aviso(), endsWith(' em 2:00'));
  });

  test('a conta de erros fica no banco do totem', () async {
    final db = await novaDbMemoria();
    ProviderContainer app() {
      final c = ProviderContainer(
          overrides: [databaseProvider.overrideWith((ref) async => db)]);
      addTearDown(c.dispose);
      return c;
    }

    Future<Porta> aberta(ProviderContainer c) async {
      while (!c.read(portaDoPainelProvider).pronta) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
      return c.read(portaDoPainelProvider);
    }

    final antes = app();
    expect((await aberta(antes)).livre, isTrue);
    for (var i = 0; i < 5; i++) {
      await antes.read(portaDoPainelProvider.notifier).errou();
    }
    final depois = app();
    final porta = await aberta(depois);
    expect((porta.erros, porta.espera), (5, 60));

    await depois.read(portaDoPainelProvider.notifier).acertou();
    expect((await aberta(app())).erros, 0);
  });
}
