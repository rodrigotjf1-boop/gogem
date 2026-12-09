import 'dart:math' as math;
import 'package:flutter/material.dart';
import '../../../data/catalog/catalog_models.dart';
import '../../../domain/order/order_models.dart';
import '../escala.dart';
import '../movimento.dart';
import '../template_tokens.dart';

/// O primeiro grupo (na ordem da tela) que ainda não tem a escolha que pede — é para ele que
/// o "Adicionar" leva o cliente quando falta algo. Nulo = nada falta.
GrupoComplemento? primeiroGrupoEmFalta(
  List<GrupoComplemento> grupos,
  Map<String, List<OpcaoComplemento>> selecoes,
) {
  for (final g in grupos) {
    if (!selecaoValida(g, selecoes[g.id] ?? const [])) return g;
  }
  return null;
}

/// O que falta escolher no grupo, na língua do cliente ("Escolha 1 opção para continuar").
String textoDoQueFalta(GrupoComplemento g, List<OpcaoComplemento> selecionadas) {
  final faltam = minEfetivo(g) - selecionadas.length;
  if (faltam <= 0) return 'Confira a escolha para continuar';
  final unidade = faltam == 1 ? 'opção' : 'opções';
  return selecionadas.isEmpty
      ? 'Escolha $faltam $unidade para continuar'
      : 'Escolha mais $faltam $unidade para continuar';
}

/// Envolve um grupo de complementos na tela do produto. Quando o cliente toca "Adicionar"
/// com este grupo obrigatório sem escolha ([emFalta] e um [pulso] novo), a tela rola até
/// ele, ele treme e ganha o quadro na cor de destaque com o que falta escolher. A marca some
/// sozinha assim que a escolha fica completa. Peça comum de TODOS os modelos (V38): antes o
/// botão só ficava apagado e o cliente não achava o que faltava (pedido do dono, 09/12/2026).
class AncoraDoGrupo extends StatefulWidget {
  const AncoraDoGrupo({
    super.key,
    required this.grupo,
    required this.selecionadas,
    required this.emFalta,
    required this.pulso,
    required this.tokens,
    required this.mov,
    required this.child,
  });

  final GrupoComplemento grupo;
  final List<OpcaoComplemento> selecionadas;

  /// Este é o grupo que o último toque em "Adicionar" apontou.
  final bool emFalta;

  /// Conta os toques em "Adicionar" com algo faltando: cada número novo rola e treme de novo.
  final int pulso;

  final TemplateTokens tokens;
  final Movimento mov;
  final Widget child;

  @override
  State<AncoraDoGrupo> createState() => _AncoraDoGrupoState();
}

class _AncoraDoGrupoState extends State<AncoraDoGrupo> with SingleTickerProviderStateMixin {
  late final AnimationController _tremor;

  bool get _falta => widget.emFalta && !selecaoValida(widget.grupo, widget.selecionadas);

  @override
  void initState() {
    super.initState();
    _tremor = AnimationController(vsync: this, duration: widget.mov.d(520));
    if (_falta) _chamarAtencao();
  }

  @override
  void didUpdateWidget(AncoraDoGrupo antes) {
    super.didUpdateWidget(antes);
    if (_falta && widget.pulso != antes.pulso) _chamarAtencao();
  }

  @override
  void dispose() {
    _tremor.dispose();
    super.dispose();
  }

  /// Depois do quadro desenhado: rola até o grupo (um pouco abaixo do topo) e treme.
  void _chamarAtencao() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      Scrollable.ensureVisible(
        context,
        alignment: 0.05,
        duration: widget.mov.anima ? widget.mov.d(450) : Duration.zero,
        curve: Curves.easeOutCubic,
      );
      if (widget.mov.anima) _tremor.forward(from: 0);
    });
  }

  @override
  Widget build(BuildContext context) {
    final t = widget.tokens;
    final falta = _falta;
    final quadro = AnimatedContainer(
      duration: widget.mov.anima ? widget.mov.d(250) : Duration.zero,
      padding: EdgeInsets.all(falta ? context.dz(18) : 0),
      decoration: BoxDecoration(
        color: falta ? t.hi : null,
        borderRadius: BorderRadius.circular(context.dz(28)),
        border: Border.all(
          color: falta ? t.accent : const Color(0x00000000),
          width: context.dz(4),
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (falta) ...[
            Container(
              key: ValueKey('falta-${widget.grupo.id}'),
              padding: EdgeInsets.symmetric(horizontal: context.dz(22), vertical: context.dz(14)),
              decoration: BoxDecoration(
                color: t.accent,
                borderRadius: BorderRadius.circular(context.dz(18)),
              ),
              child: Row(children: [
                Icon(Icons.priority_high_rounded, size: context.dz(34), color: t.onAccent),
                SizedBox(width: context.dz(12)),
                Expanded(
                  child: Text(
                    textoDoQueFalta(widget.grupo, widget.selecionadas),
                    style: t.texto(context.dz(30), peso: FontWeight.w800, cor: t.onAccent, altura: 1.2),
                  ),
                ),
              ]),
            ),
            SizedBox(height: context.dz(16)),
          ],
          widget.child,
        ],
      ),
    );
    if (!widget.mov.anima) return quadro;
    return AnimatedBuilder(
      animation: _tremor,
      builder: (_, child) {
        final v = _tremor.value;
        final dx = v == 0 || v == 1 ? 0.0 : math.sin(v * math.pi * 6) * context.dz(16) * (1 - v);
        return Transform.translate(offset: Offset(dx, 0), child: child);
      },
      child: quadro,
    );
  }
}
