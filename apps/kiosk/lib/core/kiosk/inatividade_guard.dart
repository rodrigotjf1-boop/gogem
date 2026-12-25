import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../domain/order/cart.dart';
import 'uso_do_totem.dart';

/// Desde quando há uma VENDA em andamento (cobrança na maquininha/PIX, confirmação com o
/// servidor, emissão da nota, impressão). `null` = nenhuma.
///
/// Durante a venda o cliente não toca na tela — paga no celular, na maquininha, espera a
/// nota. Sem esta marca, o retorno por inatividade levava o totem ao descanso NO MEIO da
/// venda: a tela de pagamento era descartada e a finalização, que ainda ia marcar o pedido
/// pago, enviá-lo e imprimir, morria no primeiro `ref.read` (ERR-021).
final vendaEmAndamentoDesdeProvider = StateProvider<DateTime?>((ref) => null);

/// Teto da suspensão: PIX (5 min) + confirmação (45 s) + folga. Se a marca ficar presa
/// (tela descartada sem limpá-la), o totem não fica para sempre fora do descanso.
const tetoVendaEmAndamento = Duration(minutes: 8);

bool haVendaEmAndamento(DateTime? desde, DateTime agora) =>
    desde != null && agora.difference(desde) < tetoVendaEmAndamento;

/// Sem toque por este tempo no meio de um pedido, aparece o aviso com a contagem.
const limiteDeInatividade = Duration(minutes: 1);

/// A contagem do aviso: zerou sem toque, o pedido é descartado e o totem volta ao início.
const contagemDoAviso = Duration(seconds: 20);

/// Telas do PEDIDO, em que a inatividade mostra o aviso "Você ainda está aí?" com a contagem
/// antes de descartar o que o cliente montou. Fora delas (descanso, pareamento, painel do
/// totem, confirmação) o retorno segue direto, como antes — não há pedido a perder, e a
/// confirmação já volta sozinha.
bool rotaComAvisoDeInatividade(String rota) =>
    const {'/catalogo', '/carrinho', '/peca-tambem', '/identificacao', '/pagamento'}
        .contains(rota) ||
    rota.startsWith('/produto/');

/// Idle inteligente (F4): sem toque por [limite] no meio de um pedido → aviso com a contagem
/// de [aviso] ("Você ainda está aí?"); um toque em qualquer lugar continua o pedido; a
/// contagem zerou → volta ao descanso e limpa carrinho/checkout (o próximo cliente começa do
/// zero). NUNCA durante uma venda. Pedido do dono (09/12/2026): 1 min sem toque abre a
/// contagem de 20 s.
class InatividadeGuard extends ConsumerStatefulWidget {
  const InatividadeGuard({
    super.key,
    required this.child,
    required this.aoExpirar,
    this.limite = limiteDeInatividade,
    this.aviso = contagemDoAviso,
    this.deveAvisar,
    this.agora = DateTime.now,
  });
  final Widget child;

  /// O que fazer ao expirar (no app: ir para /descanso).
  final VoidCallback aoExpirar;
  final Duration limite;

  /// Duração da contagem do aviso.
  final Duration aviso;

  /// A tela de agora pede o aviso antes de expirar? Nulo = nunca avisa (expira direto).
  final bool Function()? deveAvisar;
  final DateTime Function() agora;

  @override
  ConsumerState<InatividadeGuard> createState() => _InatividadeGuardState();
}

class _InatividadeGuardState extends ConsumerState<InatividadeGuard> {
  Timer? _t;
  Timer? _contagem;

  /// Segundos que faltam na contagem do aviso; `null` = sem aviso na tela.
  int? _restante;

  @override
  void initState() {
    super.initState();
    _reset();
  }

  @override
  void dispose() {
    _t?.cancel();
    _contagem?.cancel();
    super.dispose();
  }

  void _reset() {
    _t?.cancel();
    _pararAviso();
    _t = Timer(widget.limite, _expirou);
  }

  void _pararAviso() {
    _contagem?.cancel();
    _contagem = null;
    if (_restante != null && mounted) setState(() => _restante = null);
  }

  bool get _vendaEmAndamento => haVendaEmAndamento(
      ref.read(vendaEmAndamentoDesdeProvider), widget.agora());

  void _expirou() {
    if (_vendaEmAndamento) {
      _reset(); // venda em andamento: volta a contar do zero
      return;
    }
    if (widget.deveAvisar?.call() ?? false) {
      _iniciarAviso();
      return;
    }
    _encerrar();
  }

  void _iniciarAviso() {
    _contagem?.cancel();
    setState(() => _restante = widget.aviso.inSeconds);
    _contagem = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      // Uma venda começou durante o aviso (não deveria: o cliente não tocou): não descarta.
      if (_vendaEmAndamento) {
        _reset();
        return;
      }
      final falta = (_restante ?? 0) - 1;
      if (falta <= 0) {
        _contagem?.cancel();
        _contagem = null;
        setState(() => _restante = null);
        _encerrar();
        return;
      }
      setState(() => _restante = falta);
    });
  }

  void _encerrar() {
    // Ir para /descanso é seguro em qualquer rota (o redirect trata /parear;
    // /descanso→/descanso é no-op). Limpa o pedido em andamento.
    ref.read(cartProvider.notifier).limpar();
    ref.read(checkoutProvider.notifier).limpar();
    widget.aoExpirar();
  }

  @override
  Widget build(BuildContext context) {
    // Começou ou terminou uma venda: a contagem recomeça do zero. Sem isto, o prazo que já
    // vinha correndo durante a venda podia vencer 1 s depois dela — e a confirmação, com a
    // senha do cliente, sumia da tela antes de ele ler.
    ref.listen(vendaEmAndamentoDesdeProvider, (_, __) => _reset());
    final restante = _restante;
    return Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: (_) {
        ref.read(usoDoTotemProvider).tocou();
        _reset();
      },
      child: Stack(children: [
        widget.child,
        if (restante != null)
          Positioned.fill(
            child: AvisoDeInatividade(
              segundos: restante,
              total: widget.aviso.inSeconds,
            ),
          ),
      ]),
    );
  }
}

/// O aviso "Você ainda está aí?" por cima da tela do pedido, com a contagem. Toma o toque
/// inteiro (o toque que continua o pedido não aperta o botão que está embaixo); quem tira o
/// aviso é o `Listener` do guarda, que vê o toque antes. Neutro, igual em todos os modelos.
class AvisoDeInatividade extends StatelessWidget {
  const AvisoDeInatividade({
    super.key,
    required this.segundos,
    required this.total,
  });

  final int segundos;
  final int total;

  @override
  Widget build(BuildContext context) {
    // Desenhado na medida do totem em pé (1080 de largura) e REDUZIDO para caber em qualquer
    // tela (o 800×600 deitado, o celular do teste): nunca estoura, nunca corta.
    final destaque = Theme.of(context).colorScheme.primary;
    const branco = Color(0xFFFFFFFF);
    return GestureDetector(
      key: const ValueKey('aviso-inatividade'),
      behavior: HitTestBehavior.opaque,
      onTap: () {},
      child: Material(
        color: const Color(0xCC000000),
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: Container(
                width: 860,
                padding: const EdgeInsets.fromLTRB(56, 64, 56, 56),
                decoration: BoxDecoration(
                  color: const Color(0xFF15171C),
                  borderRadius: BorderRadius.circular(40),
                ),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  const Text('Você ainda está aí?',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                          fontSize: 64, fontWeight: FontWeight.w800, color: branco, height: 1.1)),
                  const SizedBox(height: 48),
                  SizedBox(
                    width: 260,
                    height: 260,
                    child: Stack(alignment: Alignment.center, children: [
                      SizedBox.expand(
                        child: CircularProgressIndicator(
                          value: total <= 0 ? 0 : segundos / total,
                          strokeWidth: 16,
                          color: destaque,
                          backgroundColor: const Color(0x33FFFFFF),
                        ),
                      ),
                      Text('$segundos',
                          key: const ValueKey('aviso-inatividade-segundos'),
                          style: const TextStyle(
                              fontSize: 120, fontWeight: FontWeight.w900, color: branco)),
                    ]),
                  ),
                  const SizedBox(height: 48),
                  const Text('Toque na tela para continuar o pedido',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                          fontSize: 40, fontWeight: FontWeight.w700, color: branco, height: 1.25)),
                  const SizedBox(height: 16),
                  const Text('Sem toque, o pedido é cancelado e o totem volta para o início.',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 30, color: Color(0xB3FFFFFF), height: 1.3)),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
