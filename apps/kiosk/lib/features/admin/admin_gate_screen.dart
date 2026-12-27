import 'package:flutter/material.dart';
import 'dart:math';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/theme/gogem_theme.dart';
import '../../domain/painel/senha_do_painel.dart';
import 'porta_do_painel.dart';

/// A porta do painel, com teclado numérico EMBARALHADO (anti-observação), paridade com o
/// padrão do mercado. Vale a senha que a loja definiu em Auto atendimentos; a de fábrica,
/// só enquanto ela não definiu a dela.
class AdminGateScreen extends ConsumerStatefulWidget {
  const AdminGateScreen({super.key});
  @override
  ConsumerState<AdminGateScreen> createState() => _AdminGateScreenState();
}

class _AdminGateScreenState extends ConsumerState<AdminGateScreen> {
  /// A de fábrica: --dart-define=GOGEM_ADMIN_PIN=xxxx
  static const _pinDev =
      String.fromEnvironment('GOGEM_ADMIN_PIN', defaultValue: '4590');
  late List<int> _keys;
  String _typed = '';
  bool _conferindo = false;
  bool _errou = false;

  @override
  void initState() {
    super.initState();
    _shuffle();
  }

  void _shuffle() => _keys = List.generate(10, (i) => i)..shuffle(Random());

  static int _digitos(SenhaDoPainel? daLoja) =>
      daLoja == null ? _pinDev.length : SenhaDoPainel.digitos;

  Future<void> _press(int n, SenhaDoPainel? daLoja) async {
    setState(() {
      _errou = false;
      _typed += '$n';
      _conferindo = _typed.length >= _digitos(daLoja);
    });
    if (!_conferindo) return;
    final porta = ref.read(portaDoPainelProvider.notifier);
    final certa =
        daLoja == null ? _typed == _pinDev : daLoja.confere(_typed);
    if (certa) {
      await porta.acertou();
      if (mounted) context.go('/admin/painel');
      return;
    }
    await porta.errou();
    if (!mounted) return;
    setState(() {
      _typed = '';
      _conferindo = false;
      _errou = true;
      _shuffle();
    });
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final senha = ref.watch(senhaDoPainelProvider);
    final porta = ref.watch(portaDoPainelProvider);
    final daLoja = senha.valueOrNull;
    // Sem saber qual senha vale, o teclado não abre: a de fábrica não serve de reserva.
    final livre = senha.hasValue && porta.livre && !_conferindo;
    final aviso = senha.hasError && !senha.hasValue
        ? 'Não consegui ler a senha. Desligue e ligue o totem.'
        : porta.espera > 0
            ? 'Muitas tentativas. Tente de novo em ${porta.espera ~/ 60}:'
                '${(porta.espera % 60).toString().padLeft(2, '0')}'
            : _errou
                ? 'Senha errada'
                : null;
    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          const SizedBox(height: 12),
          Text('ACESSO RESTRITO', style: t.headlineMedium),
          const SizedBox(height: 8),
          SizedBox(
            height: 64,
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: aviso != null && _typed.isEmpty
                  ? Text(aviso,
                      key: const ValueKey('aviso-da-porta'),
                      style: t.titleLarge!.copyWith(color: GogemColors.cheese))
                  : Text.rich(
                      TextSpan(children: [
                        TextSpan(text: '•' * _typed.length),
                        TextSpan(
                            text: '•' *
                                max(0, _digitos(daLoja) - _typed.length),
                            style: const TextStyle(color: GogemColors.line)),
                      ]),
                      style: t.displayLarge),
            ),
          ),
          const SizedBox(height: 12),
          Expanded(
            child: GridView.count(
              crossAxisCount: 3,
              padding: const EdgeInsets.symmetric(horizontal: 40, vertical: 8),
              mainAxisSpacing: 12,
              crossAxisSpacing: 12,
              // achata p/ as 4 linhas (10 teclas) caberem COM FOLGA em 600px —
              // senão o GridView (lazy) não constrói as teclas da linha cortada
              // e os finders byKey('k$n') falham.
              childAspectRatio: 2.8,
              physics: const NeverScrollableScrollPhysics(),
              children: [
                for (final n in _keys)
                  FilledButton(
                    key: ValueKey('k$n'),
                    style: FilledButton.styleFrom(backgroundColor: GogemColors.panel,
                        foregroundColor: GogemColors.ink),
                    onPressed: livre ? () => _press(n, daLoja) : null,
                    child: Text('$n', style: const TextStyle(fontSize: 30)),
                  ),
                TextButton(
                  key: const ValueKey('k-limpar'),
                  style: TextButton.styleFrom(
                      foregroundColor: GogemColors.inkDim),
                  onPressed: _typed.isEmpty || _conferindo
                      ? null
                      : () => setState(() => _typed = ''),
                  child: const Text('LIMPAR', style: TextStyle(fontSize: 20)),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(12),
            child: TextButton(
              onPressed: () => context.go('/descanso'),
              child: const Text('VOLTAR', style: TextStyle(color: GogemColors.inkDim)),
            ),
          ),
        ]),
      ),
    );
  }
}
