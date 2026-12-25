import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/core/kiosk/inatividade_guard.dart';
import 'package:gogem_kiosk/core/kiosk/uso_do_totem.dart';
import 'package:gogem_kiosk/core/theme/gogem_theme.dart';
import 'package:gogem_kiosk/data/update/atualizacao.dart';
import 'package:gogem_kiosk/widgets/atualizando_o_totem.dart';

class _Atualizacao extends AtualizacaoNotifier {
  @override
  Atualizacao build() => const Atualizacao();
  void vai(SituacaoDaAtualizacao s) => state = Atualizacao(situacao: s);
}

void main() {
  final aviso = find.byKey(const ValueKey('aviso-atualizando'));

  testWidgets('enquanto a versão entra, o totem avisa e não aceita pedido',
      (tester) async {
    final n = _Atualizacao();
    var toques = 0;
    await tester.pumpWidget(ProviderScope(
      overrides: [atualizacaoProvider.overrideWith(() => n)],
      child: MaterialApp(
        theme: gogemTheme(),
        home: AtualizandoOTotem(
          child: Center(
            child: FilledButton(
                onPressed: () => toques++, child: const Text('PEDIR')),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('PEDIR'));
    expect(toques, 1);

    for (final s in SituacaoDaAtualizacao.values) {
      n.vai(s);
      await tester.pump();
      expect(aviso,
          s == SituacaoDaAtualizacao.instalando ? findsOneWidget : findsNothing,
          reason: '$s');
    }

    n.vai(SituacaoDaAtualizacao.instalando);
    await tester.pump();
    await tester.tap(find.text('PEDIR'), warnIfMissed: false);
    expect(toques, 1, reason: 'o pedido começado agora se perderia');

    n.vai(SituacaoDaAtualizacao.pronta); // não entrou: volta a vender
    await tester.pump();
    await tester.tap(find.text('PEDIR'));
    expect(toques, 2);
  });

  testWidgets('o aviso cabe no totem em pé, no deitado e no celular',
      (tester) async {
    addTearDown(tester.view.reset);
    tester.view.devicePixelRatio = 1;
    for (final tela in const [Size(1080, 1920), Size(800, 600), Size(360, 640)]) {
      tester.view.physicalSize = tela;
      await tester.pumpWidget(MaterialApp(
          theme: gogemTheme(), home: const AvisoDeAtualizacao()));
      expect(tester.takeException(), isNull);
      final texto = tester.getRect(find.text('Atualizando o totem, já volto'));
      expect(texto.left >= 0 && texto.right <= tela.width, isTrue,
          reason: '$tela: $texto');
    }
  });

  testWidgets('todo toque conta como uso do totem', (tester) async {
    var agora = Duration.zero;
    final uso = UsoDoTotem(() => agora);
    await tester.pumpWidget(ProviderScope(
      overrides: [usoDoTotemProvider.overrideWithValue(uso)],
      child: MaterialApp(
        home: InatividadeGuard(aoExpirar: () {}, child: const SizedBox.expand()),
      ),
    ));
    expect(uso.semToqueHa, isNull);
    await tester.tapAt(const Offset(300, 300));
    agora = const Duration(minutes: 3);
    expect(uso.semToqueHa, const Duration(minutes: 3));
    expect(uso.abertoHa, const Duration(minutes: 3));
    await tester.pumpWidget(const SizedBox());
  });
}
