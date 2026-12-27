import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/core/util/cpf.dart';
import 'package:gogem_kiosk/data/catalog/catalog_models.dart';
import 'package:gogem_kiosk/domain/order/order_models.dart';
import 'fixtures.dart';

void main() {
  final menu = MenuSnapshot.fromPublicadoJson(publicadoFixture);
  final burger = menu.produtos.first; // 2990, grupo Adicionais 0..3, Bacon +400

  test('preço unitário soma deltas e total multiplica quantidade', () {
    final bacon = burger.grupos.single.opcoes.single;
    final item = ItemCarrinho(
        produto: burger, selecoes: {'g1': [bacon]}, quantidade: 2);
    expect(item.precoUnitarioCentavos, 3390);
    expect(item.totalCentavos, 6780);
  });

  test('validação de grupos: min/max e obrigatorio', () {
    const g = GrupoComplemento(
        id: 'x', nome: 'Ponto', min: 0, max: 1, obrigatorio: true, opcoes: []);
    expect(minEfetivo(g), 1); // obrigatorio com min 0 exige 1
    expect(selecaoValida(g, const []), isFalse);
    final op = burger.grupos.single.opcoes.single;
    expect(selecaoValida(g, [op]), isTrue);
    final livre = burger.grupos.single; // min 0 max 3
    expect(selecaoValida(livre, const []), isTrue);
    OpcaoComplemento outra(int i) => OpcaoComplemento(
        id: 'outra$i', nome: 'Outra $i', precoCentavosDelta: 0, imagemUrl: null, externalRefs: const []);
    expect(selecaoValida(livre, [op, outra(1), outra(2)]), isTrue);
    expect(selecaoValida(livre, [op, outra(1), outra(2), outra(3)]), isFalse);
  });

  test('PedidoLocal.toJson emite o VendaTotemDto (codigo_pdv, pagamentos, '
      'consumo) e UUID v4', () {
    final bacon = burger.grupos.single.opcoes.single;
    final p = PedidoLocal(
        itens: [ItemCarrinho(produto: burger, selecoes: {'g1': [bacon]})],
        forma: FormaPagamento.pix,
        cpf: '52998224725',
        consumo: 'viagem');
    final j = p.toJson(senhaLocal: 7);
    // idempotência canônica + tipo de consumo.
    expect(j['idempotencyKey'], p.uuid);
    expect(j['consumo'], 'viagem');
    expect(j['senhaLocal'], 7);
    expect(j['cpf'], '52998224725');
    // produto vira 1ª linha; opção COM código PDV vira linha vendável separada.
    expect(j['itens'][0]['codigoPdv'], '101');
    expect(j['itens'][0]['quantidade'], 1);
    expect(j['itens'][1]['codigoPdv'], '201');
    // pagamento único no split, valor em CENTAVOS (produto 2990 + bacon 400).
    expect(j['pagamentos'][0]['forma'], 'pix');
    expect(j['pagamentos'][0]['valor'], 3390);
    expect(RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
            .hasMatch(p.uuid),
        isTrue);
    expect(p.uuid[14], '4'); // versão 4
  });

  test('cpfValido: DV correto, repetidos e tamanho', () {
    expect(cpfValido('52998224725'), isTrue);
    expect(cpfValido('529.982.247-25'), isTrue);
    expect(cpfValido('11111111111'), isFalse);
    expect(cpfValido('52998224724'), isFalse);
    expect(cpfValido('123'), isFalse);
    expect(formatCpf('52998224725'), '529.982.247-25');
  });

  // ERR-011 — opção sem código PDV sumia do pedido: o "sem cebola" nunca chegava à cozinha.
  test('opção GRÁTIS sem código vai na observação da linha, com o nome da etapa', () {
    final p = Produto.fromJson({
      'id': 'p1',
      'categoriaId': 'c1',
      'nome': 'X-Burger',
      'precoCentavos': 2990,
      'disponivel': true,
      'externalRefs': [
        {'sistema': 'regem', 'codigo_pdv': 'P1'}
      ],
      'grupos': [
        {
          'id': 'g-ret',
          'nome': 'Retirar',
          'min': 0,
          'max': 3,
          'opcoes': [
            {'id': 'o1', 'nome': 'cebola', 'precoCentavosDelta': 0, 'externalRefs': []},
            {'id': 'o2', 'nome': 'tomate', 'precoCentavosDelta': 0, 'externalRefs': []},
          ],
        },
        {
          'id': 'g-add',
          'nome': 'Adicionais',
          'min': 0,
          'max': 3,
          'opcoes': [
            {
              'id': 'o3',
              'nome': 'Bacon',
              'precoCentavosDelta': 400,
              'externalRefs': [
                {'sistema': 'regem', 'codigo_pdv': 'BAC'}
              ],
            },
          ],
        },
      ],
    });
    final item = ItemCarrinho(
      produto: p,
      selecoes: {
        'g-ret': p.grupos[0].opcoes,
        'g-add': p.grupos[1].opcoes,
      },
      observacao: 'bem passado',
    );
    final corpo = PedidoLocal(itens: [item], forma: FormaPagamento.pix).toJson();
    final itens = corpo['itens'] as List;
    expect(itens[0], {
      'codigoPdv': 'P1',
      'quantidade': 1,
      'observacao': 'bem passado · Retirar: cebola, tomate',
    });
    // A opção COM código continua sendo linha vendável.
    expect(itens[1], {'codigoPdv': 'BAC', 'quantidade': 1});
    expect(itens, hasLength(2));
  });

  // ERR-094 — "2 do mesmo sanduíche": o combo de 4 com 3 opções só fecha repetindo.
  group('etapa que deixa repetir a opção', () {
    Produto combo({bool repetir = true}) => Produto.fromJson({
          'id': 'p1',
          'categoriaId': 'c1',
          'nome': 'Combo',
          'precoCentavos': 9900,
          'disponivel': true,
          'externalRefs': [
            {'sistema': 'regem', 'codigo_pdv': 'P1'}
          ],
          'grupos': [
            {
              'id': 'g1',
              'nome': 'Sanduíches',
              'min': 4,
              'max': 4,
              'permiteRepetir': repetir,
              'opcoes': [
                {
                  'id': 'a',
                  'nome': 'Da casa',
                  'precoCentavosDelta': 0,
                  'externalRefs': [
                    {'sistema': 'regem', 'codigo_pdv': 'S1'}
                  ],
                },
                {
                  'id': 'b',
                  'nome': 'Especial',
                  'precoCentavosDelta': 300,
                  'externalRefs': [
                    {'sistema': 'regem', 'codigo_pdv': 'S2'}
                  ],
                },
                {'id': 'c', 'nome': 'Sem molho', 'precoCentavosDelta': 0, 'externalRefs': []},
              ],
            },
          ],
        });

    test('o toque soma uma até completar; o "−" tira uma', () {
      final g = combo().grupos.single;
      final [a, b, c] = g.opcoes;
      var sel = <OpcaoComplemento>[];
      for (final o in [a, b, a]) {
        expect(selecaoValida(g, sel), isFalse);
        sel = aoTocar(g, sel, o);
      }
      expect(vezesDaOpcao(sel, a), 2);
      sel = aoTocar(g, sel, c);
      expect(selecaoValida(g, sel), isTrue);
      expect(cabeMaisUma(g, sel), isFalse);
      expect(aoTocar(g, sel, a), same(sel)); // a quinta não entra
      sel = umaAMenos(sel, a);
      expect([for (final o in sel) o.id], ['a', 'b', 'c']);
      expect(umaAMenos(const [], a), isEmpty);
    });

    test('sem repetição, o toque marca e desmarca, e a mesma opção duas vezes é recusada', () {
      final g = combo(repetir: false).grupos.single;
      final [a, b, _] = g.opcoes;
      final sel = aoTocar(g, aoTocar(g, const [], a), b);
      expect([for (final o in aoTocar(g, sel, a)) o.id], ['b']);
      expect(selecaoValida(g, [a, a, b, b]), isFalse);
    });

    test('ao Regem vai uma linha por escolha, com a quantidade do item', () {
      final p = combo();
      final [a, b, c] = p.grupos.single.opcoes;
      final item = ItemCarrinho(produto: p, quantidade: 3, selecoes: {
        'g1': [a, b, a, c]
      });
      expect(item.precoUnitarioCentavos, 9900 + 300);
      final itens = PedidoLocal(itens: [item], forma: FormaPagamento.pix).toJson()['itens'] as List;
      expect(itens, [
        {'codigoPdv': 'P1', 'quantidade': 3, 'observacao': 'Sanduíches: Sem molho'},
        {'codigoPdv': 'S1', 'quantidade': 3},
        {'codigoPdv': 'S2', 'quantidade': 3},
        {'codigoPdv': 'S1', 'quantidade': 3},
      ]);
    });

    test('a opção sem código repetida vai na observação com quantas', () {
      final p = combo();
      final [a, _, c] = p.grupos.single.opcoes;
      final item = ItemCarrinho(produto: p, selecoes: {
        'g1': [c, a, c, a]
      });
      final itens = PedidoLocal(itens: [item], forma: FormaPagamento.pix).toJson()['itens'] as List;
      expect((itens.first as Map)['observacao'], 'Sanduíches: 2x Sem molho');
      expect([for (final (o, n) in escolhasJuntas(item.todasOpcoes)) nomeComVezes(o, n)],
          ['2x Sem molho', '2x Da casa']);
    });

    test('a sacola em dia: a repetição continua; se a etapa deixou de repetir, a linha sai', () {
      final p = combo();
      final [a, b, _] = p.grupos.single.opcoes;
      final item = ItemCarrinho(produto: p, selecoes: {
        'g1': [a, a, b, b]
      });
      MenuSnapshot menu(Produto q) => MenuSnapshot(versao: 2, categorias: const [], produtos: [q]);
      expect(item.pelo(menu(p))!.todasOpcoes, hasLength(4));
      expect(item.pelo(menu(combo(repetir: false))), isNull);
    });
  });
}
