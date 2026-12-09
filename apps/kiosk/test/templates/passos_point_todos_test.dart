import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/data/catalog/aparencia.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart';
import 'package:gogem_kiosk/features/templates/kiosk_template.dart';
import 'package:gogem_kiosk/features/templates/movimento.dart';
import 'package:gogem_kiosk/features/templates/providers.dart';

/// A tela da maquininha de TODOS os modelos mostra os passos da Point em modo PDV:
/// "Na maquininha, toque em [Atualizar]" e "Escolha a forma … e pague".
///
/// A Point Pro 3 nem sempre carrega a cobrança sozinha (a doc do Mercado Pago manda tocar
/// "Atualizar"). O Diner 58 e o Estúdio já mostravam os passos; o Brasa 2.0, o Vitrine e o
/// Neon não — com eles o cliente ficava parado olhando a maquininha (pedido do dono,
/// 09/12/2026). O laço passa por todo modelo REGISTRADO: um modelo novo sem os passos
/// reprova aqui.

PagamentoProps _point() => PagamentoProps(
      totalCentavos: 9880,
      bloqueado: false,
      motivo: '',
      processando: true,
      erro: null,
      pointAtivo: true,
      pixCopiaECola: null,
      pixContador: '04:59',
      onVoltar: () {},
      onVoltarCarrinho: () {},
      onTentarNovamente: () {},
      onPagarPix: () {},
      onPagarCartao: () {},
      onPagarDinheiro: () {},
      onCancelarPix: () {},
      onCancelarPoint: () {},
    );

void main() {
  test('o laço cobre os cinco modelos de hoje', () {
    expect(templatesRegistrados.toSet(),
        containsAll(['brasa2', 'vitrine', 'estudio', 'neon', 'diner']));
  });

  for (final chave in templatesRegistrados) {
    for (final tamanho in const [Size(1080, 1920), Size(800, 600)]) {
      testWidgets(
          '$chave (${tamanho.width.toInt()}×${tamanho.height.toInt()}): '
          'a tela da maquininha mostra os passos do "Atualizar"', (t) async {
        t.view.physicalSize = tamanho;
        t.view.devicePixelRatio = 1;
        addTearDown(t.view.reset);
        final aparencia = Aparencia.fromJson({'temaPreset': chave});
        final tpl = templateDe(aparencia)!;

        // Como no app: o logo e as cores leem a aparência pelo provider.
        await t.pumpWidget(ProviderScope(
          overrides: [
            aparenciaProvider.overrideWith((ref) async => aparencia),
            movimentoProvider.overrideWithValue(Movimento.parado),
          ],
          child: MaterialApp(home: tpl.pagamento(_point())),
        ));
        await t.pump(const Duration(milliseconds: 300));
        await t.pump(const Duration(milliseconds: 300));

        expect(find.byKey(const ValueKey('maquininha')), findsOneWidget);
        expect(find.textContaining('Na maquininha, toque em'), findsOneWidget);
        expect(find.text('Atualizar'), findsOneWidget);
        expect(find.textContaining('crédito, débito ou vale'), findsWidgets);
        // Todos pela peça comum, e grandes: no totem os passos pequenos passavam despercebidos.
        expect(find.byKey(const ValueKey('passos-point')), findsOneWidget);
        if (tamanho.width == 1080) {
          final passo = t.widget<Text>(find.textContaining('Na maquininha, toque em'));
          expect(passo.style?.fontSize, greaterThanOrEqualTo(36));
        }
        expect(t.takeException(), isNull);
      });
    }
  }
}
