import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/data/catalog/aparencia.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/data/catalog/catalog_sync.dart' show aparenciaProvider;
import 'package:gogem_kiosk/features/pedido/confirmacao_screen.dart';
import 'package:gogem_kiosk/features/gogen/gogen_pagamento.dart';
import 'package:gogem_kiosk/features/gogen/gogen_produto.dart';
import 'package:gogem_kiosk/features/gogen/gogen_sucesso.dart';
import 'fixtures.dart';

GogenPagamentoView _pagamento({
  bool bloqueado = false,
  bool processando = false,
  bool pointAtivo = false,
  String? pix,
  String? erro,
}) =>
    GogenPagamentoView(
      totalCentavos: 3690,
      bloqueado: bloqueado,
      motivo: 'sem papel',
      processando: processando,
      erro: erro,
      pointAtivo: pointAtivo,
      pixCopiaECola: pix,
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

Produto _mister() =>
    Produto.fromJson((publicadoFixture['snapshot']['produtos'] as List).first as Map);

void main() {
  testWidgets('sucesso GoGen mostra a senha e o aviso quando não imprimiu', (t) async {
    await t.pumpWidget(MaterialApp(
      home: GogenSucessoView(
        senha: 'A12',
        impresso: false,
        entrada: 1,
        onNovoPedido: () {},
      ),
    ));
    await t.pump();
    expect(find.byKey(const ValueKey('senha')), findsOneWidget);
    expect(find.text('A12'), findsOneWidget);
    expect(find.byKey(const ValueKey('aviso-sem-cupom')), findsOneWidget);
  });

  // ERR-022 — o modelo GoGen não tinha o aviso do cupom fiscal: a nota emitida que não
  // saía no papel passava calada nas lojas com este tema.
  testWidgets('sucesso GoGen avisa quando o CUPOM FISCAL não saiu', (t) async {
    await t.pumpWidget(MaterialApp(
      home: GogenSucessoView(
        senha: 'A12',
        impresso: true,
        fiscal: false,
        entrada: 1,
        onNovoPedido: () {},
      ),
    ));
    await t.pump();
    expect(find.byKey(const ValueKey('aviso-sem-nota')), findsOneWidget);
  });

  testWidgets('confirmação no tema GoGen repassa o aviso fiscal da rota', (t) async {
    await t.pumpWidget(ProviderScope(
      overrides: [
        aparenciaProvider.overrideWith(
            (ref) async => Aparencia.fromJson({'temaPreset': 'gogen'})),
      ],
      child: const MaterialApp(
          home: ConfirmacaoScreen(senha: 'A12', fiscal: false)),
    ));
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
    expect(find.byType(GogenSucessoView), findsOneWidget);
    expect(find.byKey(const ValueKey('aviso-sem-nota')), findsOneWidget);
    await t.pumpWidget(const SizedBox()); // desmonta: cancela o auto-retorno
  });

  testWidgets('sucesso GoGen sem aviso quando imprimiu', (t) async {
    await t.pumpWidget(MaterialApp(
      home: GogenSucessoView(senha: 'B03', impresso: true, entrada: 1, onNovoPedido: () {}),
    ));
    await t.pump();
    expect(find.byKey(const ValueKey('aviso-sem-cupom')), findsNothing);
  });

  testWidgets('produto GoGen renderiza grupo/opção e o toque dispara onToggle', (t) async {
    final p = _mister();
    GrupoComplemento? gTocado;
    OpcaoComplemento? oTocada;
    await t.pumpWidget(MaterialApp(
      home: GogenProdutoView(
        produto: p,
        selecoes: const {},
        qtd: 1,
        valido: true,
        totalCentavos: p.precoCentavos,
        onToggle: (g, o) {
          gTocado = g;
          oTocada = o;
        },
        onMenos: () {},
        onMais: () {},
        onAdicionar: () {},
        onVoltar: () {},
      ),
    ));
    await t.pump();
    expect(find.text('Adicionais'), findsOneWidget);
    expect(find.text('Bacon'), findsOneWidget);
    expect(find.byKey(const ValueKey('adicionar')), findsOneWidget);

    await t.tap(find.byKey(const ValueKey('op-o1')));
    await t.pump();
    expect(gTocado?.id, 'g1');
    expect(oTocada?.id, 'o1');
  });

  testWidgets('produto GoGen: a etapa que deixa repetir mostra o "− 1 +" (ERR-094)', (t) async {
    final base = _mister();
    final g = GrupoComplemento(
        id: 'g1',
        nome: 'Sanduíches',
        min: 2,
        max: 2,
        obrigatorio: true,
        permiteRepetir: true,
        opcoes: base.grupos.single.opcoes);
    final bacon = g.opcoes.first;
    final p = Produto(
        id: base.id,
        categoriaId: base.categoriaId,
        nome: base.nome,
        descricao: base.descricao,
        precoCentavos: base.precoCentavos,
        disponivel: true,
        imagemUrl: null,
        externalRefs: const [],
        grupos: [g]);
    final feitos = <String>[];
    Widget tela(List<OpcaoComplemento> sel) => MaterialApp(
          home: GogenProdutoView(
            produto: p,
            selecoes: {'g1': sel},
            qtd: 1,
            valido: true,
            totalCentavos: p.precoCentavos,
            onToggle: (_, __) => feitos.add('mais'),
            onMenosOpcao: (_, __) => feitos.add('menos'),
            onMenos: () {},
            onMais: () {},
            onAdicionar: () {},
            onVoltar: () {},
          ),
        );
    final mais = find.byKey(ValueKey('rep-${bacon.id}-mais'));
    final menos = find.byKey(ValueKey('rep-${bacon.id}-menos'));
    await t.pumpWidget(tela([bacon]));
    expect(find.text('Escolha 2 · pode repetir'), findsOneWidget);
    await t.tap(mais);
    await t.tap(menos);
    expect(feitos, ['mais', 'menos']);
    await t.pumpWidget(tela([bacon, bacon]));
    await t.pump();
    await t.tap(mais); // completa: o "+" não faz nada
    expect(feitos, ['mais', 'menos']);
    expect(t.takeException(), isNull);
  });

  testWidgets('pagamento GoGen idle: só PIX e Cartão', (t) async {
    await t.pumpWidget(MaterialApp(home: _pagamento()));
    await t.pump();
    expect(find.byKey(const ValueKey('forma-pix')), findsOneWidget);
    expect(find.byKey(const ValueKey('forma-cartao')), findsOneWidget);
    expect(find.text('PIX'), findsOneWidget);
    expect(find.text('Cartão'), findsOneWidget);
  });

  testWidgets('pagamento GoGen bloqueado (PORTÃO 2)', (t) async {
    await t.pumpWidget(MaterialApp(home: _pagamento(bloqueado: true)));
    await t.pump();
    expect(find.byKey(const ValueKey('pagamento-bloqueado')), findsOneWidget);
    expect(find.byKey(const ValueKey('tentar-novamente')), findsOneWidget);
  });

  testWidgets('pagamento GoGen PIX: QR + contador + cancelar', (t) async {
    await t.binding.setSurfaceSize(const Size(1080, 1920)); // totem real
    addTearDown(() => t.binding.setSurfaceSize(null));
    await t.pumpWidget(MaterialApp(
      home: _pagamento(processando: true, pix: '00020126BR.GOV.BCB.PIX'),
    ));
    await t.pump();
    expect(find.byKey(const ValueKey('pix-contador')), findsOneWidget);
    expect(find.byKey(const ValueKey('pix-cancelar')), findsOneWidget);
  });

  testWidgets('pagamento GoGen erro aparece no idle', (t) async {
    await t.pumpWidget(MaterialApp(home: _pagamento(erro: 'Pagamento não aprovado')));
    await t.pump();
    expect(find.byKey(const ValueKey('pagamento-erro')), findsOneWidget);
  });
}
