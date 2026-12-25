import 'dart:convert';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/domain/order/cart.dart';
import 'package:gogem_kiosk/domain/order/order_models.dart';
import 'fixtures.dart';

void main() {
  final menu = MenuSnapshot.fromPublicadoJson(publicadoFixture);
  test('adicionar/alterar/remover/limpar e totais', () {
    final c = ProviderContainer();
    final n = c.read(cartProvider.notifier);
    final item = ItemCarrinho(produto: menu.produtos[1], selecoes: const {});
    n.adicionar(item); // Refri 700
    expect(c.read(cartProvider).totalCentavos, 700);
    n.alterarQuantidade(item.linhaId, 3);
    expect(c.read(cartProvider).totalCentavos, 2100);
    expect(c.read(cartProvider).totalItens, 3);
    n.alterarQuantidade(item.linhaId, 0); // zera => remove
    expect(c.read(cartProvider).vazio, isTrue);
    n.adicionar(item);
    n.limpar();
    expect(c.read(cartProvider).vazio, isTrue);
  });

  // O carrinho guarda o produto de quando o cliente o pôs. Cobrar por ele depois de uma mudança é
  // a loja recusar a venda já paga ("o total não confere", "código não encontrado").
  group('atualizarPelo (o cardápio mudou com o cliente no totem)', () {
    MenuSnapshot com(void Function(Map<String, dynamic> burger, Map<String, dynamic> refri) mudar) {
      final j = jsonDecode(jsonEncode(publicadoFixture)) as Map<String, dynamic>;
      final p = (j['snapshot'] as Map)['produtos'] as List;
      mudar(p[0] as Map<String, dynamic>, p[1] as Map<String, dynamic>);
      return MenuSnapshot.fromPublicadoJson(j);
    }

    // 2x Mister Burguer com Bacon (33,90 cada) + 1 Refri (7,00).
    (CartNotifier, Carrinho Function()) carrinho() {
      final c = ProviderContainer();
      addTearDown(c.dispose);
      final n = c.read(cartProvider.notifier);
      final burger = menu.produtos[0];
      n.adicionar(ItemCarrinho(
          linhaId: 'l1',
          produto: burger,
          selecoes: {'g1': [burger.grupos.single.opcoes.single]},
          quantidade: 2,
          observacao: 'sem cebola'));
      n.adicionar(ItemCarrinho(linhaId: 'l2', produto: menu.produtos[1], selecoes: const {}));
      return (n, () => c.read(cartProvider));
    }

    Map<String, dynamic> opcao(Map<String, dynamic> burger) =>
        ((burger['grupos'] as List).single['opcoes'] as List).single as Map<String, dynamic>;

    test('nada mudou: o carrinho fica igual', () {
      final (n, lido) = carrinho();
      final m = n.atualizarPelo(com((_, __) {}));
      expect(m.mudou, isFalse);
      expect(lido().totalCentavos, 2 * 3390 + 700);
    });

    test('preço do produto e do complemento: entram os novos, e o resto da linha fica', () {
      final (n, lido) = carrinho();
      final m = n.atualizarPelo(com((burger, _) {
        burger['precoCentavos'] = 3090;
        opcao(burger)['precoCentavosDelta'] = 500;
      }));
      expect(m.mudouPreco, isTrue);
      expect(m.sairam, isEmpty);
      final linha = lido().itens.first;
      expect(linha.precoUnitarioCentavos, 3590);
      expect((linha.linhaId, linha.quantidade, linha.observacao), ('l1', 2, 'sem cebola'));
      expect(lido().totalCentavos, 2 * 3590 + 700);
    });

    test('só o código mudou: entra o novo, sem incomodar o cliente', () {
      final (n, lido) = carrinho();
      final m = n.atualizarPelo(com((_, refri) => refri['externalRefs'] = [
            {'sistema': 'regem', 'codigo_pdv': '999'}
          ]));
      expect(m.mudou, isFalse);
      expect(lido().itens.last.produto.codigoPdvRegem, '999');
    });

    test('produto indisponível ou apagado sai, com o nome para avisar', () {
      final (n, lido) = carrinho();
      expect(n.atualizarPelo(com((_, refri) => refri['disponivel'] = false)).sairam,
          ['Refri Lata']);
      expect(lido().itens.map((i) => i.linhaId), ['l1']);

      final (n2, lido2) = carrinho();
      expect(n2.atualizarPelo(com((burger, _) => burger['id'] = 'outro')).sairam,
          ['Mister Burguer']);
      expect(lido2().itens.map((i) => i.linhaId), ['l2']);
    });

    test('a opção escolhida saiu, o grupo sumiu, ou agora há um obrigatório: a linha sai', () {
      for (final (nome, mudar) in <(String, void Function(Map<String, dynamic>))>[
        ('opção trocada', (b) => opcao(b)['id'] = 'o9'),
        ('grupo sumiu', (b) => b['grupos'] = <dynamic>[]),
        (
          'grupo obrigatório novo',
          (b) => (b['grupos'] as List).add({
                'id': 'g2',
                'nome': 'Ponto da carne',
                'min': 1,
                'max': 1,
                'obrigatorio': true,
                'opcoes': [
                  {'id': 'p1', 'nome': 'Ao ponto', 'precoCentavosDelta': 0}
                ],
              })
        ),
      ]) {
        final (n, lido) = carrinho();
        final m = n.atualizarPelo(com((burger, _) => mudar(burger)));
        expect(m.sairam, ['Mister Burguer'], reason: nome);
        expect(lido().itens.map((i) => i.linhaId), ['l2'], reason: nome);
      }
    });
  });
}
