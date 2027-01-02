import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/theme/gogem_theme.dart';
import '../../core/util/moeda.dart';
import '../../data/catalog/aparencia.dart';
import '../../data/catalog/catalog_sync.dart' show aparenciaProvider;
import '../gogen/gogen_tokens.dart';
import '../templates/escala.dart';
import '../templates/kiosk_template.dart';

/// Uma cobrança está na tela da maquininha, e só ela a tira de lá (o Mercado Pago não cancela de
/// longe). É a mesma tela em todos os modelos; só as cores e a fonte do título mudam.
///
/// Dois momentos: a cobrança é de ANTES, e a deste pedido espera por ela ([onCancelar] deixa
/// desistir da espera); ou é a DESTE pedido, de que a pessoa acabou de desistir — sem botão aqui,
/// porque o que falta é na maquininha.
class MaquininhaComCobranca extends ConsumerWidget {
  const MaquininhaComCobranca({
    super.key,
    required this.totalCentavos,
    required this.deOutroPedido,
    required this.onCancelar,
  });

  final int totalCentavos;
  final bool deOutroPedido;
  final VoidCallback onCancelar;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ap = ref.watch(aparenciaProvider).valueOrNull ?? Aparencia.padrao;
    final tk = templateDe(ap)?.tokens;
    final gogen = ap.gogen;
    final fundo = tk?.bg ?? (gogen ? GogenColors.cream : GogemColors.bg);
    final tinta = tk?.text ?? (gogen ? GogenColors.ink : GogemColors.ink);
    final alerta = tk?.err ?? (gogen ? GogenColors.flame1 : GogemColors.heat);
    final valor = formatCentavos(totalCentavos);

    final titulo = deOutroPedido
        ? 'A maquininha está com outra cobrança'
        : 'Falta cancelar na maquininha';
    final faca = deOutroPedido
        ? 'Cancele na tela da maquininha a cobrança que ficou aberta.'
        : 'Cancele na tela da maquininha a cobrança de $valor.';
    final depois = deOutroPedido
        ? 'A sua, de $valor, entra sozinha em seguida.'
        : 'Mudou de ideia? É só pagar nela: o pedido segue normalmente.';

    TextStyle texto(double px, FontWeight peso) => TextStyle(
        fontFamily: tk?.fonteTexto,
        fontSize: context.dz(px),
        fontWeight: peso,
        height: 1.3,
        color: tinta);

    return Scaffold(
      backgroundColor: fundo,
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, c) => SingleChildScrollView(
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: c.maxHeight),
              child: Padding(
                padding: EdgeInsets.symmetric(
                    horizontal: context.dz(80), vertical: context.dz(60)),
                child: Column(
                  key: ValueKey(deOutroPedido
                      ? 'maquininha-ocupada'
                      : 'cancele-na-maquininha'),
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(Icons.point_of_sale,
                        color: alerta, size: context.dz(170)),
                    SizedBox(height: context.dz(36)),
                    Text(titulo,
                        textAlign: TextAlign.center,
                        style: TextStyle(
                            fontFamily:
                                tk?.fonteDisplay ?? ap.fonteDisplay,
                            fontSize: context.dz(76),
                            fontWeight: tk?.pesoDisplay ?? FontWeight.w700,
                            height: 1.15,
                            color: tinta)),
                    SizedBox(height: context.dz(44)),
                    Container(
                      width: double.infinity,
                      padding: EdgeInsets.symmetric(
                          horizontal: context.dz(40),
                          vertical: context.dz(36)),
                      decoration: BoxDecoration(
                        border:
                            Border.all(color: alerta, width: context.dz(4)),
                        borderRadius: BorderRadius.circular(context.dz(28)),
                      ),
                      child: Text(faca,
                          textAlign: TextAlign.center,
                          style: texto(54, FontWeight.w800)),
                    ),
                    SizedBox(height: context.dz(36)),
                    Text(depois,
                        textAlign: TextAlign.center,
                        style: texto(44, FontWeight.w600)),
                    SizedBox(height: context.dz(56)),
                    SizedBox.square(
                      dimension: context.dz(64),
                      child: CircularProgressIndicator(color: alerta),
                    ),
                    if (deOutroPedido) ...[
                      SizedBox(height: context.dz(56)),
                      OutlinedButton(
                        key: const ValueKey('point-cancelar'),
                        style: OutlinedButton.styleFrom(
                            minimumSize:
                                Size(context.dz(560), context.dz(112)),
                            side: BorderSide(
                                color: tinta.withAlpha(120),
                                width: context.dz(3)),
                            foregroundColor: tinta),
                        onPressed: onCancelar,
                        child: Text('CANCELAR PAGAMENTO',
                            textAlign: TextAlign.center,
                            style: texto(34, FontWeight.w800)),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
