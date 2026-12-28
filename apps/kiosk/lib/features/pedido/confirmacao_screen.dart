import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/theme/gogem_theme.dart';
import '../../data/catalog/aparencia.dart';
import '../../data/catalog/catalog_sync.dart';
import '../../widgets/gogem_robot.dart';
import '../gogen/gogen_sucesso.dart';
import '../templates/comum/sucesso_comum.dart';
import '../templates/kiosk_template.dart';
import '../templates/providers.dart';

/// Pedido confirmado: o robô "imprime" (paperExtent 0→1, animação única — sem
/// loop, seguro para pumpAndSettle) e a SENHA aparece em fonte gigante.
/// Auto-retorno ao descanso em 40s com CONTADOR VISÍVEL (a senha fica visível
/// mesmo se a impressora falhar). Em `dinheiro`, guia o cliente ao caixa.
class ConfirmacaoScreen extends ConsumerStatefulWidget {
  const ConfirmacaoScreen(
      {super.key,
      required this.senha,
      this.impresso = true,
      this.dinheiro = false,
      this.fiscal = true,
      this.provisoria = false});
  final String senha;
  final bool impresso;

  /// `true` = a loja não respondeu a tempo: [senha] é a do totem, e o balcão vai chamar outra.
  final bool provisoria;

  /// Pagamento em dinheiro: exibe a orientação de pagar no caixa.
  final bool dinheiro;

  /// K6 — `false` quando a loja emitiu NFC-e e o DANFE NÃO saiu no papel. É diferente
  /// de "cupom não impresso": o cupom é lembrete, a nota é documento fiscal, e o cliente
  /// tem direito a ela. O aviso manda ele ao balcão com a senha para receber a via.
  final bool fiscal;
  @override
  ConsumerState<ConfirmacaoScreen> createState() => _ConfirmacaoScreenState();
}

class _ConfirmacaoScreenState extends ConsumerState<ConfirmacaoScreen>
    with SingleTickerProviderStateMixin {
  late final AnimationController _print = AnimationController(
      vsync: this, duration: const Duration(milliseconds: 1400))
    ..forward();

  static const int _totalSeg = 40;
  int _segundos = _totalSeg;
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    // Contador decrescente (40s) até voltar ao descanso — visível na tela.
    _tick = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) {
        t.cancel();
        return;
      }
      setState(() => _segundos = _segundos > 0 ? _segundos - 1 : 0);
      if (_segundos <= 0) {
        t.cancel();
        context.go('/descanso');
      }
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    _print.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final ap = ref.watch(aparenciaProvider).valueOrNull ?? Aparencia.padrao;
    if (ap.gogen) {
      return AnimatedBuilder(
        animation: _print,
        builder: (_, __) => GogenSucessoView(
          senha: widget.senha,
          impresso: widget.impresso,
          entrada: _print.value,
          dinheiro: widget.dinheiro,
          segundos: _segundos,
          fiscal: widget.fiscal,
          provisoria: widget.provisoria,
          onNovoPedido: () => context.go('/descanso'),
        ),
      );
    }
    final tpl = templateDe(ap);
    if (tpl != null) {
      return AnimatedBuilder(
        animation: _print,
        builder: (_, __) => tpl.sucesso(SucessoProps(
          senha: widget.senha,
          impresso: widget.impresso,
          entrada: _print.value,
          dinheiro: widget.dinheiro,
          segundos: _segundos,
          fiscal: widget.fiscal,
          provisoria: widget.provisoria,
          onNovoPedido: () => context.go('/descanso'),
          mov: ref.watch(movimentoProvider),
        )),
      );
    }
    return Scaffold(
      body: SafeArea(
        // Rola se o conteúdo (senha gigante + aviso opcional) exceder telas
        // baixas; centraliza quando cabe. Mantém tudo na árvore (findável).
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight),
              child: Center(
                child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
            AnimatedBuilder(
              animation: _print,
              builder: (_, __) => GogemRobot(size: 260, paperExtent: _print.value),
            ),
            const SizedBox(height: 24),
            Text(
                widget.dinheiro && widget.provisoria
                    ? textoVaAoCaixa.toUpperCase()
                    : 'PEDIDO CONFIRMADO!',
                style: t.headlineMedium),
            const SizedBox(height: 8),
            Text(
                widget.provisoria
                    ? 'mostre este número no balcão'
                    : 'retire pelo número',
                style: t.bodyMedium),
            if (widget.provisoria)
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 10, 24, 0),
                child: Container(
                  key: const ValueKey('aviso-senha-provisoria'),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                  decoration: BoxDecoration(
                    border: Border.all(color: GogemColors.heat),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: const Text(textoSenhaProvisoria,
                      textAlign: TextAlign.center,
                      style: TextStyle(color: GogemColors.heat, fontSize: 16)),
                ),
              ),
            if (widget.dinheiro)
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 14, 24, 0),
                child: Container(
                  key: const ValueKey('aviso-caixa'),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
                  decoration: BoxDecoration(
                    color: GogemColors.cheese.withValues(alpha: 0.12),
                    border: Border.all(color: GogemColors.cheese, width: 2),
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    const Icon(Icons.point_of_sale,
                        color: GogemColors.cheese, size: 40),
                    const SizedBox(height: 8),
                    Text(textoPagueNoCaixa,
                        textAlign: TextAlign.center,
                        style: t.titleLarge?.copyWith(
                            color: GogemColors.ink,
                            fontWeight: FontWeight.bold)),
                    const SizedBox(height: 4),
                    Text('dirija-se ao caixa, informe a senha e efetue o pagamento',
                        textAlign: TextAlign.center,
                        style: t.bodyMedium?.copyWith(
                            color: GogemColors.inkDim)),
                  ]),
                ),
              ),
            if (!widget.impresso)
              Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Container(
                  key: const ValueKey('aviso-sem-cupom'),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                  decoration: BoxDecoration(
                    border: Border.all(color: GogemColors.heat),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: const Text(
                      'cupom nao impresso — ANOTE A SENHA e informe o balcao',
                      style: TextStyle(color: GogemColors.heat, fontSize: 16)),
                ),
              ),
            if (!widget.fiscal)
              Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Container(
                  key: const ValueKey('aviso-sem-nota'),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                  decoration: BoxDecoration(
                    border: Border.all(color: GogemColors.heat),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: const Text(
                      'cupom fiscal nao impresso — retire no balcao com a senha',
                      style: TextStyle(color: GogemColors.heat, fontSize: 16)),
                ),
              ),
            const SizedBox(height: 12),
            FittedBox(
              fit: BoxFit.scaleDown,
              child: Text(widget.senha,
                  key: const ValueKey('senha'),
                  style: t.displayLarge?.copyWith(
                      fontSize: 120, color: GogemColors.cheese, height: 1)),
            ),
            const SizedBox(height: 32),
            TextButton(
              onPressed: () => context.go('/descanso'),
              child: const Text('NOVO PEDIDO',
                  style: TextStyle(color: GogemColors.inkDim, fontSize: 18)),
            ),
            const SizedBox(height: 4),
            Text('voltando ao início em ${_segundos}s',
                key: const ValueKey('contador-standby'),
                style: t.bodyMedium?.copyWith(color: GogemColors.inkDim)),
                    ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
