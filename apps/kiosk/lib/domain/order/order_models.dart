import 'dart:math';
import '../../data/catalog/catalog_models.dart';

/// Mínimo efetivo do grupo: `obrigatorio` com `min = 0` conta como 1.
int minEfetivo(GrupoComplemento g) => g.minimo;

/// Seleção válida? (respeita min/max/obrigatorio do snapshot; a mesma opção duas vezes, só na
/// etapa que deixa repetir)
bool selecaoValida(GrupoComplemento g, List<OpcaoComplemento> sel) =>
    sel.length >= minEfetivo(g) &&
    sel.length <= max(g.max, minEfetivo(g)) &&
    (g.repete || {for (final o in sel) o.id}.length == sel.length);

/// Quantas vezes a opção foi escolhida nesta etapa.
int vezesDaOpcao(List<OpcaoComplemento> sel, OpcaoComplemento o) =>
    sel.where((x) => x.id == o.id).length;

/// Ainda cabe mais uma escolha na etapa?
bool cabeMaisUma(GrupoComplemento g, List<OpcaoComplemento> sel) =>
    sel.length < max(g.max, minEfetivo(g));

/// As escolhas depois do toque na opção. Na etapa que deixa repetir, o toque soma um (tirar é no
/// "−"); nas outras, marca ou desmarca — e a de escolha única troca.
List<OpcaoComplemento> aoTocar(
    GrupoComplemento g, List<OpcaoComplemento> sel, OpcaoComplemento o) {
  if (g.repete) return cabeMaisUma(g, sel) ? [...sel, o] : sel;
  if (sel.any((x) => x.id == o.id)) {
    return [for (final x in sel) if (x.id != o.id) x];
  }
  if (g.max <= 1) return [o];
  return sel.length < g.max ? [...sel, o] : sel;
}

/// As escolhas com uma a menos desta opção (o "−").
List<OpcaoComplemento> umaAMenos(
    List<OpcaoComplemento> sel, OpcaoComplemento o) {
  final i = sel.lastIndexWhere((x) => x.id == o.id);
  return i < 0 ? sel : [...sel.sublist(0, i), ...sel.sublist(i + 1)];
}

/// As escolhas na ordem do cliente, com as repetidas juntas: Coca, Guaraná, Coca = 2x Coca e Guaraná.
List<(OpcaoComplemento, int)> escolhasJuntas(Iterable<OpcaoComplemento> opcoes) {
  final vezes = <String, int>{};
  final primeira = <String, OpcaoComplemento>{};
  for (final o in opcoes) {
    primeira.putIfAbsent(o.id, () => o);
    vezes[o.id] = (vezes[o.id] ?? 0) + 1;
  }
  return [for (final o in primeira.values) (o, vezes[o.id]!)];
}

/// "Bacon" ou "2x Bacon".
String nomeComVezes(OpcaoComplemento o, int vezes) =>
    vezes > 1 ? '${vezes}x ${o.nome}' : o.nome;

/// A regra da etapa que deixa repetir, na língua do cliente ("Escolha 4 · pode repetir").
String regraComRepeticao(GrupoComplemento g) {
  final min = minEfetivo(g);
  final livre = g.max >= GrupoComplemento.semLimite;
  final quantas = min > 0
      ? (g.max <= min ? 'Escolha $min' : livre ? 'Escolha $min ou mais' : 'Escolha $min a ${g.max}')
      : (livre ? '' : 'Até ${g.max}');
  return quantas.isEmpty ? 'Pode repetir' : '$quantas · pode repetir';
}

/// UUID v4 sem dependência externa (Random.secure).
String uuidV4() {
  final r = Random.secure();
  final b = List<int>.generate(16, (_) => r.nextInt(256));
  b[6] = (b[6] & 0x0F) | 0x40;
  b[8] = (b[8] & 0x3F) | 0x80;
  String h(int i) => b[i].toRadixString(16).padLeft(2, '0');
  return '${h(0)}${h(1)}${h(2)}${h(3)}-${h(4)}${h(5)}-${h(6)}${h(7)}-'
      '${h(8)}${h(9)}-${h(10)}${h(11)}${h(12)}${h(13)}${h(14)}${h(15)}';
}

class ItemCarrinho {
  ItemCarrinho({
    String? linhaId,
    required this.produto,
    required this.selecoes,
    this.quantidade = 1,
    this.observacao = '',
  }) : linhaId = linhaId ?? uuidV4();

  final String linhaId;
  final Produto produto;
  /// grupoId -> opções escolhidas
  final Map<String, List<OpcaoComplemento>> selecoes;
  final int quantidade;
  final String observacao;

  List<OpcaoComplemento> get todasOpcoes =>
      [for (final l in selecoes.values) ...l];

  int get precoUnitarioCentavos =>
      produto.precoCentavos +
      todasOpcoes.fold<int>(0, (s, o) => s + o.precoCentavosDelta);

  int get totalCentavos => precoUnitarioCentavos * quantidade;

  ItemCarrinho comQuantidade(int q) => ItemCarrinho(
      linhaId: linhaId,
      produto: produto,
      selecoes: selecoes,
      quantidade: q,
      observacao: observacao);

  /// A mesma linha com o cadastro de AGORA (preço, código, opções). O carrinho guarda o produto
  /// de quando o cliente o pôs: cobrar por ele depois de uma mudança é a loja recusar a venda já
  /// paga. Nulo = não dá mais para pedir assim (o produto ou uma opção escolhida saiu).
  ItemCarrinho? pelo(MenuSnapshot menu) {
    final novo = menu.porId(produto.id);
    if (novo == null || !novo.disponivel) return null;
    final escolhas = <String, List<OpcaoComplemento>>{};
    for (final g in novo.grupos) {
      final deAgora = <OpcaoComplemento>[];
      for (final antes in selecoes[g.id] ?? const <OpcaoComplemento>[]) {
        final i = g.opcoes.indexWhere((o) => o.id == antes.id);
        if (i < 0) return null;
        deAgora.add(g.opcoes[i]);
      }
      if (!selecaoValida(g, deAgora)) return null;
      if (deAgora.isNotEmpty) escolhas[g.id] = deAgora;
    }
    // Escolha feita num grupo que não existe mais: some do pedido sem o cliente saber.
    final escolhidas = todasOpcoes.length;
    if (escolhas.values.fold<int>(0, (s, l) => s + l.length) != escolhidas) {
      return null;
    }
    return ItemCarrinho(
        linhaId: linhaId,
        produto: novo,
        selecoes: escolhas,
        quantidade: quantidade,
        observacao: observacao);
  }
}

/// Formas do totem. `dinheiro` é pago no CAIXA (não cobra no totem): finaliza
/// direto, o cupom destaca "PAGUE NO CAIXA PARA SER PRODUZIDO" e o Regem trata a
/// pendência por `forma == 'dinheiro'` (nenhum campo novo no fio).
enum FormaPagamento { credito, debito, pix, vr, dinheiro }

/// Pedido finalizado no totem — nasce com UUID (idempotência, CLAUDE.md) e
/// vai para a fila local `pedidos_locais` (a F6 drena para o backend).
class PedidoLocal {
  PedidoLocal({
    String? uuid,
    required this.itens,
    required this.forma,
    this.cpf,
    this.cliente,
    this.consumo = 'local',
    DateTime? criadoEm,
  })  : uuid = uuid ?? uuidV4(),
        criadoEm = criadoEm ?? DateTime.now();

  final String uuid;
  final List<ItemCarrinho> itens;
  final FormaPagamento forma;
  final String? cpf;

  /// Nome informado no totem (opcional; coletado na F4).
  final String? cliente;

  /// Tipo de consumo: 'local' (comer aqui) | 'viagem'.
  final String consumo;
  final DateTime criadoEm;

  int get totalCentavos => itens.fold<int>(0, (s, i) => s + i.totalCentavos);

  /// Observação da linha: a digitada + as escolhas GRÁTIS sem código PDV ("Retirar: cebola").
  /// Sem código a opção não vira linha vendável — e sumia do pedido: a cozinha nunca sabia
  /// do "sem cebola" (ERR-011). Opção PAGA sem código não entra: a publicação a deixa fora
  /// na loja integrada (o Regem recusaria a venda pela soma).
  static String? _observacao(ItemCarrinho i) {
    final porGrupo = <String>[];
    for (final g in i.produto.grupos) {
      final nomes = [
        for (final (o, vezes) in escolhasJuntas(
            i.selecoes[g.id] ?? const <OpcaoComplemento>[]))
          if (o.precoCentavosDelta == 0 &&
              (ExternalRef.codigoRegem(o.externalRefs) ?? '').isEmpty)
            nomeComVezes(o, vezes)
      ];
      if (nomes.isNotEmpty) porGrupo.add('${g.nome}: ${nomes.join(', ')}');
    }
    final partes = [
      if (i.observacao.trim().isNotEmpty) i.observacao.trim(),
      ...porGrupo,
    ];
    if (partes.isEmpty) return null;
    final texto = partes.join(' · ');
    return texto.length > 500 ? texto.substring(0, 500) : texto;
  }

  /// Corpo canônico do `VendaTotemDto` do backend (`POST /vendas`):
  /// - idempotência via `idempotencyKey` (= uuid do pedido);
  /// - pagamento único no split `pagamentos[]`, `valor` em CENTAVOS;
  /// - itens SEMPRE por `codigoPdv` (de-para §4). Opção COM código PDV vira uma
  ///   linha vendável (qtd = qtd do item), e a escolhida 2 vezes vira DUAS linhas
  ///   — uma linha só com a quantidade dobrada, o Regem leria como produto à
  ///   parte. Opção grátis SEM código vai na observação da linha. `senhaLocal`
  ///   (senha de retirada) segue ao Regem.
  Map<String, dynamic> toJson({int? senhaLocal}) => {
        'idempotencyKey': uuid,
        if (cpf != null && cpf!.isNotEmpty) 'cpf': cpf,
        if (cliente != null && cliente!.isNotEmpty) 'cliente': cliente,
        'consumo': consumo,
        if (senhaLocal != null) 'senhaLocal': senhaLocal,
        'pagamentos': [
          {'forma': forma.name, 'valor': totalCentavos},
        ],
        'itens': [
          for (final i in itens) ...[
            {
              'codigoPdv': i.produto.codigoPdvRegem,
              'quantidade': i.quantidade,
              if (_observacao(i) != null) 'observacao': _observacao(i),
            },
            for (final o in i.todasOpcoes)
              if ((ExternalRef.codigoRegem(o.externalRefs) ?? '').isNotEmpty)
                {
                  'codigoPdv': ExternalRef.codigoRegem(o.externalRefs),
                  'quantidade': i.quantidade,
                },
          ],
        ],
      };
}
