import 'package:flutter/material.dart';

/// O link "Política de privacidade" que toda tela que coleta dado do cliente mostra (o
/// pareamento e a "Seus dados" de TODOS os modelos — V20). Cada modelo passa a cor e o
/// tamanho do seu texto; a ação vem do fluxo (`IdentificacaoProps.onPrivacidade`).
class LinkPrivacidade extends StatelessWidget {
  const LinkPrivacidade({
    super.key,
    required this.onTap,
    required this.cor,
    this.tamanho = 18,
  });

  final VoidCallback onTap;
  final Color cor;
  final double tamanho;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: 'Abrir a política de privacidade',
      excludeSemantics: true,
      child: TextButton.icon(
        key: const ValueKey('link-privacidade'),
        onPressed: onTap,
        style: TextButton.styleFrom(
          foregroundColor: cor,
          minimumSize: const Size(48, 48),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        ),
        icon: Icon(Icons.privacy_tip_outlined, size: tamanho + 4, color: cor),
        label: Text(
          'Política de privacidade',
          style: TextStyle(
            fontSize: tamanho,
            color: cor,
            decoration: TextDecoration.underline,
            decorationColor: cor,
          ),
        ),
      ),
    );
  }
}
