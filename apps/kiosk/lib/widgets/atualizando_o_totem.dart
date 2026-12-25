import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../data/update/atualizacao.dart';

/// Cobre o totem enquanto a versão nova entra: o Android fecha o app em segundos, e um pedido
/// começado nessa hora se perderia. Se não entrar, some sozinho.
class AtualizandoOTotem extends ConsumerWidget {
  const AtualizandoOTotem({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final instalando =
        ref.watch(atualizacaoProvider.select((a) => a.instalando));
    return Stack(children: [
      child,
      if (instalando) const Positioned.fill(child: AvisoDeAtualizacao()),
    ]);
  }
}

class AvisoDeAtualizacao extends StatelessWidget {
  const AvisoDeAtualizacao({super.key});

  @override
  Widget build(BuildContext context) {
    // A mesma medida do aviso de inatividade: desenhado no totem em pé (1080 de largura) e reduzido
    // para caber em qualquer tela.
    const branco = Color(0xFFFFFFFF);
    return GestureDetector(
      key: const ValueKey('aviso-atualizando'),
      behavior: HitTestBehavior.opaque,
      onTap: () {},
      child: Material(
        color: const Color(0xFF15171C),
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: SizedBox(
                width: 860,
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  SizedBox(
                    width: 160,
                    height: 160,
                    child: CircularProgressIndicator(
                      strokeWidth: 12,
                      color: Theme.of(context).colorScheme.primary,
                      backgroundColor: const Color(0x33FFFFFF),
                    ),
                  ),
                  const SizedBox(height: 56),
                  const Text('Atualizando o totem, já volto',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                          fontSize: 64,
                          fontWeight: FontWeight.w800,
                          color: branco,
                          height: 1.15)),
                  const SizedBox(height: 24),
                  const Text('Leva cerca de 1 minuto.',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                          fontSize: 36,
                          color: Color(0xB3FFFFFF),
                          height: 1.3)),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
