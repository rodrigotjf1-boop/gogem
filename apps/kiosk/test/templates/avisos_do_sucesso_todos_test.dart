import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/data/catalog/aparencia.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/features/pedido/confirmacao_screen.dart';
import 'package:gogem_kiosk/features/templates/comum/sucesso_comum.dart';
import 'package:gogem_kiosk/features/templates/kiosk_template.dart';
import 'package:gogem_kiosk/features/templates/movimento.dart';
import 'package:gogem_kiosk/features/templates/providers.dart';

/// Os avisos da tela final em TODOS os modelos, pela tela de verdade (`ConfirmacaoScreen`).
///
/// O cliente sai do totem com o que esta tela diz. Um modelo sem o aviso deixa a pessoa parada
/// no painel esperando um número que ninguém chama (senha provisória) ou esperando um pedido
/// que a cozinha não recebeu (dinheiro sem pagar no caixa). O laço passa pelos modelos
/// registrados, pela GoGen e pela tela padrão: modelo novo sem um dos avisos reprova aqui.

const _avisos = {
  'provisoria': 'aviso-senha-provisoria',
  'caixa': 'aviso-caixa',
  'cupom': 'aviso-sem-cupom',
  'nota': 'aviso-sem-nota',
};

Finder _aviso(String qual) => find.byKey(ValueKey(_avisos[qual]!));

Future<void> _abrir(
  WidgetTester t,
  String preset,
  Size tamanho, {
  required ConfirmacaoScreen tela,
}) async {
  t.view.physicalSize = tamanho;
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  final aparencia = Aparencia.fromJson({'temaPreset': preset});
  await t.pumpWidget(ProviderScope(
    overrides: [
      aparenciaProvider.overrideWith((ref) async => aparencia),
      movimentoProvider.overrideWithValue(Movimento.parado),
    ],
    child: MaterialApp(home: tela),
  ));
  // A impressão da tela dura 1,4 s; o contador anda de 1 em 1 s.
  for (var i = 0; i < 8; i++) {
    await t.pump(const Duration(milliseconds: 250));
  }
}

void main() {
  final modelos = ['brasa', 'gogen', ...templatesRegistrados];

  test('o laço cobre as sete telas de hoje', () {
    expect(modelos,
        containsAll(['brasa', 'gogen', 'brasa2', 'vitrine', 'estudio', 'neon', 'diner']));
    expect(templateDe(Aparencia.fromJson({'temaPreset': 'brasa'})), isNull);
    expect(Aparencia.fromJson({'temaPreset': 'gogen'}).gogen, isTrue);
  });

  for (final preset in modelos) {
    for (final tamanho in const [Size(1080, 1920), Size(800, 600)]) {
      final nome = '$preset (${tamanho.width.toInt()}×${tamanho.height.toInt()})';

      testWidgets('$nome: os quatro avisos juntos cabem e aparecem', (t) async {
        await _abrir(t, preset, tamanho,
            tela: const ConfirmacaoScreen(
                senha: 'T-105',
                provisoria: true,
                dinheiro: true,
                impresso: false,
                fiscal: false));
        for (final qual in _avisos.keys) {
          expect(_aviso(qual), findsOneWidget, reason: qual);
        }
        expect(find.text(textoPagueNoCaixa), findsOneWidget);
        // O pedido ainda não chegou ao caixa: nada diz que ele foi enviado ou confirmado.
        expect(find.textContaining(RegExp(textoVaAoCaixa, caseSensitive: false)), findsOneWidget);
        expect(find.textContaining(RegExp('pedido (enviado|confirmado)', caseSensitive: false)),
            findsNothing);
        // Com a senha provisória, nada na tela manda esperar o painel chamar.
        expect(find.textContaining(RegExp('vamos chamar', caseSensitive: false)), findsNothing);
        expect(t.takeException(), isNull);
      });

      testWidgets('$nome: pedido em dinheiro com a senha da loja', (t) async {
        await _abrir(t, preset, tamanho,
            tela: const ConfirmacaoScreen(senha: 'T-105', dinheiro: true));
        expect(_aviso('caixa'), findsOneWidget);
        expect(find.text(textoPagueNoCaixa), findsOneWidget);
        expect(find.textContaining(RegExp(textoVaAoCaixa, caseSensitive: false)), findsNothing);
        for (final qual in ['provisoria', 'cupom', 'nota']) {
          expect(_aviso(qual), findsNothing, reason: qual);
        }
        expect(find.textContaining('T-105'), findsWidgets);
        expect(t.takeException(), isNull);
      });

      testWidgets('$nome: pedido pago, tudo certo: nenhum aviso', (t) async {
        await _abrir(t, preset, tamanho, tela: const ConfirmacaoScreen(senha: 'T-105'));
        for (final qual in _avisos.keys) {
          expect(_aviso(qual), findsNothing, reason: qual);
        }
        expect(find.textContaining('T-105'), findsWidgets);
        expect(t.takeException(), isNull);
      });
    }
  }
}
