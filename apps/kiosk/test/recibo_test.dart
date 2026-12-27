import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_escpos/escpos.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/domain/order/conclusao_venda.dart';
import 'package:gogem_kiosk/domain/order/order_models.dart';
import 'package:gogem_kiosk/printing/recibo.dart';
import 'fixtures.dart';

/// O que sai branco no preto, na ordem do papel.
List<String> _tarjas(List<LinhaDoPapel> papel) =>
    [for (final l in papel) if (l.inverso) l.texto.trim()];

/// Nenhuma linha passa das 42 colunas: o que passa a impressora quebra no meio da palavra.
void _cabeNoPapel(List<LinhaDoPapel> papel) {
  for (final l in papel) {
    expect(l.colunas, lessThanOrEqualTo(42), reason: '$l');
  }
}

void main() {
  test('cupom contém itens, total, senha e corte', () {
    final menu = MenuSnapshot.fromPublicadoJson(publicadoFixture);
    final bacon = menu.produtos.first.grupos.single.opcoes.single;
    final p = PedidoLocal(itens: [
      ItemCarrinho(
          produto: menu.produtos.first, selecoes: {'g1': [bacon]}, quantidade: 2)
    ], forma: FormaPagamento.credito);
    final bytes = montarCupom(p, '042');
    final txt = String.fromCharCodes(bytes); // sem filtro: contains() ignora bytes de comando
    expect(txt, contains('2x Mister Burguer'));
    expect(txt, contains('+ Bacon'));
    expect(txt, contains('67,80')); // 2 x 33,90
    expect(txt, contains('042'));
    expect(txt, contains('NAO E DOCUMENTO FISCAL'));
    expect(bytes.sublist(bytes.length - 4), [0x1D, 0x56, 0x42, 0x10]);
  });

  test('a opção repetida sai uma vez no papel, com quantas e o preço de todas', () {
    final menu = MenuSnapshot.fromPublicadoJson(publicadoFixture);
    final bacon = menu.produtos.first.grupos.single.opcoes.single;
    final p = PedidoLocal(itens: [
      ItemCarrinho(produto: menu.produtos.first, selecoes: {
        'g1': [bacon, bacon]
      })
    ], forma: FormaPagamento.credito);
    final linhas = [for (final l in lerPapel(montarCupom(p, '045'))) l.texto.trim()];
    expect(linhas.where((l) => l.contains('Bacon')), hasLength(1));
    expect(linhas.singleWhere((l) => l.contains('Bacon')), matches(r'^\+ 2x Bacon \(R\$ ?8,00\)$'));
    _cabeNoPapel(lerPapel(montarCupom(p, '045')));
  });

  test('dinheiro: cupom destaca PAGUE NO CAIXA PARA SER PRODUZIDO', () {
    final menu = MenuSnapshot.fromPublicadoJson(publicadoFixture);
    final dinheiro = PedidoLocal(
        itens: [ItemCarrinho(produto: menu.produtos.first, selecoes: {})],
        forma: FormaPagamento.dinheiro);
    final papel = lerPapel(montarCupom(dinheiro, 'T-43'));
    // As duas metades da frase, uma embaixo da outra, em tarja preta e letra grande — e cada uma
    // INTEIRA na linha dela.
    expect(_tarjas(papel), ['PAGUE NO CAIXA', 'PARA SER PRODUZIDO']);
    final tarjas = papel.where((l) => l.inverso).toList();
    expect(tarjas.map((l) => l.tamanho), [3, 2]);
    expect(tarjas.map((l) => l.colunas), [42, 42]); // de um lado ao outro
    expect(papel.indexOf(tarjas[1]), papel.indexOf(tarjas[0]) + 1);
    _cabeNoPapel(papel);
    expect(papel.map((l) => l.texto), contains('pagamento: dinheiro'));
    expect(papel.singleWhere((l) => l.texto == 'T-43').tamanho, 3);

    // Outras formas NÃO trazem o aviso.
    final cartao = PedidoLocal(
        itens: [ItemCarrinho(produto: menu.produtos.first, selecoes: {})],
        forma: FormaPagamento.credito);
    expect(_tarjas(lerPapel(montarCupom(cartao, '044'))), isEmpty);
  });

  test('senha provisória: o papel diz que é provisória e manda mostrá-lo no balcão', () {
    final menu = MenuSnapshot.fromPublicadoJson(publicadoFixture);
    PedidoLocal pedido(FormaPagamento f) => PedidoLocal(
        itens: [ItemCarrinho(produto: menu.produtos.first, selecoes: {})], forma: f);

    final papel =
        lerPapel(montarCupom(pedido(FormaPagamento.pix), '007', provisoria: true));
    expect(papel.map((l) => l.texto), contains('SENHA PROVISÓRIA'));
    expect(_tarjas(papel), ['MOSTRE ESTE PAPEL', 'NO BALCÃO']);
    _cabeNoPapel(papel);

    // Em dinheiro, as duas orientações saem: pagar no caixa e mostrar o papel.
    final dinheiro =
        lerPapel(montarCupom(pedido(FormaPagamento.dinheiro), '007', provisoria: true));
    expect(_tarjas(dinheiro),
        ['PAGUE NO CAIXA', 'PARA SER PRODUZIDO', 'MOSTRE ESTE PAPEL', 'NO BALCÃO']);
    _cabeNoPapel(dinheiro);

    // Com a senha da loja, nada disso.
    final normal = lerPapel(montarCupom(pedido(FormaPagamento.pix), 'T-7'));
    expect(normal.map((l) => l.texto), contains('SENHA'));
    expect(normal.map((l) => l.texto), isNot(contains('SENHA PROVISÓRIA')));
  });

  test('pagou e ficou sem o pedido: o papel mostra o valor, o destino do dinheiro e o número', () {
    final menu = MenuSnapshot.fromPublicadoJson(publicadoFixture);
    final p = PedidoLocal(
        itens: [ItemCarrinho(produto: menu.produtos.first, selecoes: {})],
        forma: FormaPagamento.pix);
    for (final s in SituacaoEstorno.values) {
      final papel = lerPapel(montarAvisoNaoConcluida(p, textoDoEstorno(s)));
      _cabeNoPapel(papel);
      final texto = papel.map((l) => l.texto).join(' ').replaceAll(RegExp(r'\s+'), ' ');
      expect(_tarjas(papel), ['PEDIDO NÃO CONCLUÍDO'], reason: s.name);
      expect(texto, contains('R\$ 29,90'), reason: s.name);
      expect(texto, contains(textoDoEstorno(s)), reason: s.name); // nenhuma palavra perdida
      expect(texto, contains('PEDIDO ${p.uuid.substring(0, 8).toUpperCase()}'));
      expect(texto, isNot(contains('?')), reason: 'letra que a impressora não tem');
      // Não é cupom de retirada nem nota.
      expect(texto, isNot(contains('SENHA')));
    }
  });
}
