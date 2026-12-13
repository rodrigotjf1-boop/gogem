import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:qr_flutter/qr_flutter.dart';
import '../../core/theme/gogem_theme.dart';
import 'politica_privacidade.dart';

/// A política de privacidade dentro do app (`/privacidade`). Abre do pareamento (antes de
/// parear — o portão do roteador deixa) e da tela "Seus dados" de todos os modelos. O
/// texto é o resumo de [secoesPolitica]; o QR leva à página completa no celular do cliente
/// (o totem não tem navegador). Visual neutro do GoGeM, igual em todos os modelos.
class PrivacidadeScreen extends StatelessWidget {
  const PrivacidadeScreen({super.key});

  void _voltar(BuildContext context) {
    if (context.canPop()) {
      context.pop();
    } else {
      context.go('/descanso');
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Scaffold(
      backgroundColor: GogemColors.bg,
      body: SafeArea(
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 24, 0),
            child: Row(children: [
              IconButton(
                key: const ValueKey('privacidade-voltar'),
                tooltip: 'Voltar',
                onPressed: () => _voltar(context),
                icon: const Icon(Icons.arrow_back, color: GogemColors.ink, size: 32),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text('Política de privacidade',
                    style: t.headlineSmall?.copyWith(color: GogemColors.ink)),
              ),
            ]),
          ),
          Expanded(
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 760),
                child: ListView(
                  key: const ValueKey('privacidade-texto'),
                  padding: const EdgeInsets.fromLTRB(24, 16, 24, 32),
                  children: [
                    for (final s in secoesPolitica) ...[
                      Text(s.titulo,
                          style: t.titleLarge?.copyWith(
                              color: GogemColors.cheese, fontWeight: FontWeight.w700)),
                      const SizedBox(height: 8),
                      for (final p in s.paragrafos)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Text(p,
                              style: const TextStyle(
                                  color: GogemColors.ink, fontSize: 18, height: 1.45)),
                        ),
                      const SizedBox(height: 16),
                    ],
                    Center(
                      child: Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                            color: Colors.white, borderRadius: BorderRadius.circular(12)),
                        child: QrImageView(
                          key: const ValueKey('privacidade-qr'),
                          data: kUrlPoliticaPrivacidade,
                          size: 200,
                          backgroundColor: Colors.white,
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    const Text(
                      'Aponte a câmera do celular para ler a política completa:\n'
                      '$kUrlPoliticaPrivacidade',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: GogemColors.inkDim, fontSize: 16, height: 1.4),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ]),
      ),
    );
  }
}
