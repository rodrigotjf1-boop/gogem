import 'package:flutter/material.dart';
import '../../../data/catalog/catalog_models.dart';
import '../../../domain/order/order_models.dart';
import '../escala.dart';
import '../template_tokens.dart';
import 'quantidade.dart';

/// Na etapa que deixa escolher a MESMA opção mais de uma vez, põe o "− 1 +" embaixo do cartão da
/// opção; nas outras etapas é só o cartão. Peça comum de TODOS os modelos (V38): tocar no cartão
/// também soma um, e a conta do que pode é uma só (`aoTocar`/`umaAMenos`).
///
/// Sem ela, o combo de 4 sanduíches com 3 opções não podia ser completado e aparecia "Esgotado"
/// (pergunta do dono, 26/12/2026).
class ComRepeticao extends StatelessWidget {
  const ComRepeticao({
    super.key,
    required this.grupo,
    required this.opcao,
    required this.selecionadas,
    required this.onMais,
    required this.onMenos,
    required this.tokens,
    required this.child,
    this.estica = false,
  });

  final GrupoComplemento grupo;
  final OpcaoComplemento opcao;
  final List<OpcaoComplemento> selecionadas;
  final ValueChanged<OpcaoComplemento> onMais;
  final ValueChanged<OpcaoComplemento> onMenos;
  final TemplateTokens tokens;
  final Widget child;

  /// O cartão ocupa a altura que sobra (linha de cartões de mesma altura): os contadores da
  /// linha ficam alinhados.
  final bool estica;

  @override
  Widget build(BuildContext context) {
    if (!grupo.repete) return child;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (estica) Expanded(child: child) else child,
        SizedBox(height: context.dz(10)),
        Center(
          child: Quantidade(
            chave: 'rep-${opcao.id}',
            n: vezesDaOpcao(selecionadas, opcao),
            onMenos: vezesDaOpcao(selecionadas, opcao) > 0 ? () => onMenos(opcao) : null,
            onMais: opcao.disponivel && cabeMaisUma(grupo, selecionadas) ? () => onMais(opcao) : null,
            tokens: tokens,
          ),
        ),
      ],
    );
  }
}

/// Cartões em linhas de [porLinha], os da linha com a mesma altura: os contadores se alinham (num
/// `Wrap` cada um desceria conforme o tamanho do nome). Cada cartão já vem com a largura dele.
class LinhasDeOpcoes extends StatelessWidget {
  const LinhasDeOpcoes({super.key, required this.cartoes, required this.porLinha, required this.espaco});
  final List<Widget> cartoes;
  final int porLinha;
  final double espaco;

  @override
  Widget build(BuildContext context) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (var l = 0; l < cartoes.length; l += porLinha) ...[
            if (l > 0) SizedBox(height: espaco),
            IntrinsicHeight(
              child: Row(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  for (var i = l; i < l + porLinha && i < cartoes.length; i++) ...[
                    if (i > l) SizedBox(width: espaco),
                    cartoes[i],
                  ],
                ],
              ),
            ),
          ],
        ],
      );
}

/// O mesmo "− 1 +" nas duas telas de medida fixa (a original e a GoGen), no fim da linha da opção.
class ContadorDaOpcao extends StatelessWidget {
  const ContadorDaOpcao({
    super.key,
    required this.grupo,
    required this.opcao,
    required this.selecionadas,
    required this.onMais,
    required this.onMenos,
    required this.destaque,
    required this.noDestaque,
    required this.tinta,
    required this.borda,
  });

  final GrupoComplemento grupo;
  final OpcaoComplemento opcao;
  final List<OpcaoComplemento> selecionadas;
  final ValueChanged<OpcaoComplemento> onMais;
  final ValueChanged<OpcaoComplemento> onMenos;
  final Color destaque;
  final Color noDestaque;
  final Color tinta;
  final Color borda;

  @override
  Widget build(BuildContext context) {
    final n = vezesDaOpcao(selecionadas, opcao);
    return Row(mainAxisSize: MainAxisSize.min, children: [
      _botao('menos', Icons.remove_rounded, null, tinta, n > 0 ? () => onMenos(opcao) : null),
      SizedBox(
        width: 40,
        child: Text('$n',
            key: ValueKey('rep-${opcao.id}-valor'),
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: tinta)),
      ),
      _botao('mais', Icons.add_rounded, destaque, noDestaque,
          opcao.disponivel && cabeMaisUma(grupo, selecionadas) ? () => onMais(opcao) : null),
    ]);
  }

  Widget _botao(String nome, IconData icone, Color? fundo, Color cor, VoidCallback? onTap) => Opacity(
        opacity: onTap == null ? .35 : 1,
        child: Material(
          color: fundo ?? const Color(0x00000000),
          shape: CircleBorder(side: fundo == null ? BorderSide(color: borda, width: 2) : BorderSide.none),
          child: InkWell(
            key: ValueKey('rep-${opcao.id}-$nome'),
            customBorder: const CircleBorder(),
            // Sem ação o botão continua recebendo o toque: senão ele cai na linha, que soma um.
            onTap: onTap ?? () {},
            child: SizedBox(width: 52, height: 52, child: Icon(icone, color: cor, size: 26)),
          ),
        ),
      );
}
