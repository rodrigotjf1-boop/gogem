import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_escpos/escpos.dart';
import 'package:gogem_kiosk/core/theme/gogem_theme.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/data/update/atualizacao.dart';
import 'package:gogem_kiosk/data/update/updater.dart';
import 'package:gogem_kiosk/domain/order/order_repository.dart'
    show orderRepositoryProvider;
import 'package:gogem_kiosk/domain/painel/senha_do_painel.dart';
import 'package:gogem_kiosk/features/admin/admin_panel_screen.dart';
import 'package:gogem_kiosk/features/admin/porta_do_painel.dart';
import 'package:gogem_kiosk/printing/fila_impressao.dart'
    show filaImpressaoProvider;
import 'package:gogem_kiosk/printing/printer_providers.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'fakes.dart';
import 'fixtures.dart';

Future<void> bombear(WidgetTester t, [int n = 6]) async {
  for (var i = 0; i < n; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

/// Consome o timer de auto-dismiss do SnackBar (2s) para não deixar timer
/// pendente ao fim do teste.
Future<void> consumirSnackbar(WidgetTester t) async {
  await t.pump(const Duration(seconds: 2));
  await t.pump();
}

const _v46 = KioskRelease(
    versionCode: 46, versionName: '0.6.15', apkUrl: 'u', sha256: 's');

/// A atualização parada num estado, com o modo que o Android responder.
class _Atualizacao extends AtualizacaoNotifier {
  _Atualizacao(this.valor, this.modoAgora);
  final Atualizacao valor;
  final ModoInstalacao Function() modoAgora;
  @override
  Atualizacao build() => valor;
  @override
  Future<ModoInstalacao> lerModo() async {
    state = Atualizacao(modo: modoAgora());
    return modoAgora();
  }
}

/// O painel com a atualização em [valor]; devolve o que ele pediu ao Android.
Future<List<String>> _abrirPainel(
  WidgetTester tester, {
  required Atualizacao valor,
  Object? Function(String metodo)? android,
  ModoInstalacao Function()? modoAgora,
  SenhaDoPainel? senha,
}) async {
  final pedidos = <String>[];
  final mensageiro = tester.binding.defaultBinaryMessenger;
  const kiosk = MethodChannel('gogem/kiosk');
  mensageiro.setMockMethodCallHandler(kiosk, (c) async {
    pedidos.add(c.method);
    return android?.call(c.method);
  });
  mensageiro.setMockMethodCallHandler(SystemChannels.platform, (c) async {
    if (c.method == 'SystemNavigator.pop') pedidos.add('fechar o app');
    return null;
  });
  addTearDown(() {
    mensageiro.setMockMethodCallHandler(kiosk, null);
    mensageiro.setMockMethodCallHandler(SystemChannels.platform, null);
  });
  await tester.pumpWidget(ProviderScope(
    overrides: [
      printerTransportProvider.overrideWithValue(FakeTransport()),
      filaImpressaoProvider.overrideWith((ref) => FakeFilaImpressao()),
      orderRepositoryProvider.overrideWith((ref) => FakeOrderRepository()),
      atualizacaoProvider.overrideWith(
          () => _Atualizacao(valor, modoAgora ?? () => valor.modo!)),
      senhaDoPainelProvider.overrideWith((ref) => senha),
    ],
    child: MaterialApp(theme: gogemTheme(), home: const AdminPanelScreen()),
  ));
  await bombear(tester);
  return pedidos;
}

Future<void> _tocar(WidgetTester tester, String chave) async {
  final botao = find.byKey(ValueKey(chave));
  await tester.scrollUntilVisible(botao, 120,
      scrollable: find.byType(Scrollable).first);
  await tester.ensureVisible(botao); // o botão inteiro, não só a borda
  await bombear(tester);
  await tester.tap(botao);
  await bombear(tester);
}

void main() {
  testWidgets('painel: teste de impressora escreve no transporte e '
      'reimprimir drena a fila', (tester) async {
    final fila = FakeFilaImpressao();
    await fila.enfileirar('u1', '001', [0x1B, 0x40, 0x41]);
    final fake = FakeTransport();

    await tester.pumpWidget(ProviderScope(
      overrides: [
        printerTransportProvider.overrideWithValue(fake),
        filaImpressaoProvider.overrideWith((ref) => fila),
        orderRepositoryProvider.overrideWith((ref) => FakeOrderRepository()),
      ],
      child: MaterialApp(theme: gogemTheme(), home: const AdminPanelScreen()),
    ));
    await bombear(tester);
    expect(find.text('PAINEL DO TOTEM'), findsOneWidget);

    await _tocar(tester, 'acao-teste-imp');
    await consumirSnackbar(tester);
    expect(String.fromCharCodes(fake.tudoEscrito.where((c) => c >= 0x20)),
        contains('TESTE DE IMPRESSORA'));

    // A ListView é lazy: o botão fica abaixo da dobra em 800x600 e não é
    // construído até rolarmos até ele (ensureVisible exige o elemento já na
    // árvore; scrollUntilVisible constrói+rola).
    await tester.scrollUntilVisible(
        find.byKey(const ValueKey('acao-reimprimir')), 120,
        scrollable: find.byType(Scrollable).first);
    await tester.tap(find.byKey(const ValueKey('acao-reimprimir')));
    await bombear(tester);
    await consumirSnackbar(tester);
    expect(await fila.pendentes(), 0); // fila drenada
  });

  testWidgets('reimprimir com SEM PAPEL não remove da fila', (tester) async {
    final fila = FakeFilaImpressao();
    await fila.enfileirar('u1', '001', [0x1B, 0x40]);
    final fake = FakeTransport()..semPapel = true;

    await tester.pumpWidget(ProviderScope(
      overrides: [
        printerTransportProvider.overrideWithValue(fake),
        filaImpressaoProvider.overrideWith((ref) => fila),
        orderRepositoryProvider.overrideWith((ref) => FakeOrderRepository()),
      ],
      child: MaterialApp(theme: gogemTheme(), home: const AdminPanelScreen()),
    ));
    await bombear(tester);
    // A ListView é lazy: o botão fica abaixo da dobra em 800x600 e não é
    // construído até rolarmos até ele (ensureVisible exige o elemento já na
    // árvore; scrollUntilVisible constrói+rola).
    await tester.scrollUntilVisible(
        find.byKey(const ValueKey('acao-reimprimir')), 120,
        scrollable: find.byType(Scrollable).first);
    await tester.tap(find.byKey(const ValueKey('acao-reimprimir')));
    await bombear(tester);
    await consumirSnackbar(tester);
    expect(await fila.pendentes(), 1); // preservado até ter papel
  });

  testWidgets('o painel avisa enquanto a senha é a de fábrica', (tester) async {
    const valor = Atualizacao(modo: ModoInstalacao.silencioso);
    await _abrirPainel(tester, valor: valor);
    expect(find.text('de fábrica · defina a da loja em Auto atendimentos'),
        findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    await _abrirPainel(tester,
        valor: valor, senha: SenhaDoPainel.deJson(senhaDaLojaFixture));
    expect(find.text('da loja'), findsOneWidget);
  });

  group('atualização', () {
    test('uma frase para cada situação', () {
      const s = SituacaoDaAtualizacao.pronta;
      const frases = {
        Atualizacao(): 'conferindo',
        Atualizacao(modo: ModoInstalacao.silencioso):
            'em dia · atualiza sozinho',
        Atualizacao(modo: ModoInstalacao.confirmacao):
            'em dia · pede um toque para atualizar',
        Atualizacao(modo: ModoInstalacao.semPermissao):
            'em dia · falta liberar "instalar apps desconhecidos"',
        Atualizacao(modo: ModoInstalacao.play): 'pela Google Play',
        Atualizacao(modo: ModoInstalacao.indisponivel):
            'não atualiza pelo app',
        Atualizacao(modo: ModoInstalacao.silencioso, situacao: s, nova: _v46):
            '0.6.15: pronta · entra com o totem parado',
        Atualizacao(modo: ModoInstalacao.confirmacao, situacao: s, nova: _v46):
            '0.6.15: pronta · toque em ATUALIZAR O APP',
        Atualizacao(
            modo: ModoInstalacao.silencioso,
            situacao: s,
            nova: _v46,
            detalhe: 'outro totem está atualizando'):
            '0.6.15: pronta · outro totem está atualizando',
        Atualizacao(
            modo: ModoInstalacao.silencioso,
            situacao: SituacaoDaAtualizacao.falhou,
            nova: _v46,
            detalhe: 'sem conexão com a internet'):
            '0.6.15: não entrou: sem conexão com a internet',
        Atualizacao(
            modo: ModoInstalacao.semPermissao,
            situacao: SituacaoDaAtualizacao.disponivel,
            nova: _v46):
            '0.6.15: falta liberar "instalar apps desconhecidos"',
        Atualizacao(
            modo: ModoInstalacao.silencioso,
            situacao: SituacaoDaAtualizacao.disponivel,
            nova: _v46):
            '0.6.15: baixa com o totem parado',
      };
      frases.forEach((a, frase) => expect(fraseDaAtualizacao(a), frase));
    });

    testWidgets('o painel mostra a versão do app e a situação', (tester) async {
      PackageInfo.setMockInitialValues(
          appName: 'GoGeM',
          packageName: 'br.com.dms.gogem_kiosk',
          version: '0.6.14',
          buildNumber: '45',
          buildSignature: '');
      await _abrirPainel(tester,
          valor: const Atualizacao(modo: ModoInstalacao.silencioso));
      expect(find.text('0.6.14 (45)'), findsOneWidget);
      expect(find.text('em dia · atualiza sozinho'), findsOneWidget);
    });

    testWidgets('DEVOLVER só aparece no totem que é dono do aparelho',
        (tester) async {
      await _abrirPainel(tester,
          valor: const Atualizacao(modo: ModoInstalacao.confirmacao));
      await tester.scrollUntilVisible(
          find.byKey(const ValueKey('sair-kiosk')), 120,
          scrollable: find.byType(Scrollable).first);
      await bombear(tester);
      expect(find.byKey(const ValueKey('devolver-aparelho')), findsNothing);
    });

    testWidgets('DEVOLVER confirma, devolve e o painel passa a dizer o novo modo',
        (tester) async {
      var modo = ModoInstalacao.silencioso;
      final pedidos = await _abrirPainel(tester,
          valor: const Atualizacao(modo: ModoInstalacao.silencioso),
          modoAgora: () => modo,
          android: (metodo) {
            modo = ModoInstalacao.confirmacao;
            return true;
          });
      await _tocar(tester, 'devolver-aparelho');
      await tester.tap(find.text('CANCELAR'));
      await bombear(tester);
      expect(pedidos, isEmpty);

      await _tocar(tester, 'devolver-aparelho');
      await tester.tap(find.byKey(const ValueKey('confirmar-devolver')));
      await bombear(tester);
      expect(pedidos, ['devolver']);
      expect(find.text('Devolver o aparelho: feito'), findsOneWidget);
      await consumirSnackbar(tester);
      expect(find.byKey(const ValueKey('devolver-aparelho')), findsNothing);
    });

    testWidgets('SAIR abre as Configurações quando o totem é a tela inicial',
        (tester) async {
      final pedidos = await _abrirPainel(tester,
          valor: const Atualizacao(modo: ModoInstalacao.silencioso),
          android: (_) => true);
      await _tocar(tester, 'sair-kiosk');
      await tester.tap(find.byKey(const ValueKey('confirmar-sair')));
      await bombear(tester);
      expect(pedidos, ['manutencao']);
    });

    testWidgets('SAIR fecha o app quando ele não é a tela inicial',
        (tester) async {
      final pedidos = await _abrirPainel(tester,
          valor: const Atualizacao(modo: ModoInstalacao.confirmacao),
          android: (_) => false);
      await _tocar(tester, 'sair-kiosk');
      await tester.tap(find.byKey(const ValueKey('confirmar-sair')));
      await bombear(tester);
      expect(pedidos, ['manutencao', 'fechar o app']);
    });
  });
}
