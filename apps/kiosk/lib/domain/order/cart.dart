import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../data/catalog/catalog_models.dart';
import 'order_models.dart';

class Carrinho {
  const Carrinho({this.itens = const []});
  final List<ItemCarrinho> itens;
  int get totalCentavos => itens.fold<int>(0, (s, i) => s + i.totalCentavos);
  int get totalItens => itens.fold<int>(0, (s, i) => s + i.quantidade);
  bool get vazio => itens.isEmpty;
}

/// O que mudou no carrinho ao pôr em dia com o cardápio.
class MudancaDoCarrinho {
  const MudancaDoCarrinho({this.sairam = const [], this.mudouPreco = false});

  /// Nomes dos itens que não podem mais ser pedidos assim (já fora do carrinho).
  final List<String> sairam;
  final bool mudouPreco;

  /// O cliente precisa rever antes de pagar.
  bool get mudou => sairam.isNotEmpty || mudouPreco;
}

class CartNotifier extends Notifier<Carrinho> {
  @override
  Carrinho build() => const Carrinho();

  void adicionar(ItemCarrinho item) =>
      state = Carrinho(itens: [...state.itens, item]);

  void remover(String linhaId) => state =
      Carrinho(itens: [for (final i in state.itens) if (i.linhaId != linhaId) i]);

  void alterarQuantidade(String linhaId, int q) {
    if (q <= 0) return remover(linhaId);
    state = Carrinho(itens: [
      for (final i in state.itens) i.linhaId == linhaId ? i.comQuantidade(q) : i
    ]);
  }

  /// Põe cada linha em dia com o cardápio de agora: preço e código novos entram, o item que não
  /// pode mais ser pedido sai.
  MudancaDoCarrinho atualizarPelo(MenuSnapshot menu) {
    final itens = <ItemCarrinho>[];
    final sairam = <String>[];
    var mudouPreco = false;
    for (final antes in state.itens) {
      final agora = antes.pelo(menu);
      if (agora == null) {
        sairam.add(antes.produto.nome);
        continue;
      }
      if (agora.precoUnitarioCentavos != antes.precoUnitarioCentavos) {
        mudouPreco = true;
      }
      itens.add(agora);
    }
    state = Carrinho(itens: itens);
    return MudancaDoCarrinho(sairam: sairam, mudouPreco: mudouPreco);
  }

  void limpar() => state = const Carrinho();
}

final cartProvider = NotifierProvider<CartNotifier, Carrinho>(CartNotifier.new);

/// Dados transientes do checkout: CPF (opcional), tipo de consumo
/// ('local' comer aqui | 'viagem') e nome do cliente (opcional, F4).
class CheckoutState {
  const CheckoutState({
    this.cpf = '',
    this.consumo = 'local',
    this.cliente = '',
  });
  final String cpf;
  final String consumo;
  final String cliente;

  CheckoutState copyWith({String? cpf, String? consumo, String? cliente}) =>
      CheckoutState(
        cpf: cpf ?? this.cpf,
        consumo: consumo ?? this.consumo,
        cliente: cliente ?? this.cliente,
      );
}

class CheckoutNotifier extends Notifier<CheckoutState> {
  @override
  CheckoutState build() => const CheckoutState();
  void setCpf(String cpf) => state = state.copyWith(cpf: cpf);
  void setConsumo(String consumo) => state = state.copyWith(consumo: consumo);
  void setCliente(String cliente) => state = state.copyWith(cliente: cliente);
  void limpar() => state = const CheckoutState();
}

final checkoutProvider =
    NotifierProvider<CheckoutNotifier, CheckoutState>(CheckoutNotifier.new);
