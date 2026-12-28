import 'dart:typed_data';
import 'package:gogem_escpos/escpos.dart';
import '../core/util/moeda.dart';
import '../domain/order/order_models.dart';

/// Loja, número do pedido e hora — o começo dos papéis do totem.
EscPosBuilder _cabecalho(PedidoLocal pedido, String loja) => EscPosBuilder()
  ..texto(loja, negrito: true, tamanho: 2, centro: true)
  ..texto('PEDIDO ${pedido.uuid.substring(0, 8).toUpperCase()}', centro: true)
  ..texto(pedido.criadoEm.toString().substring(0, 16), centro: true)
  ..linha();

/// Cupom NÃO-FISCAL do pedido (via do cliente + senha de retirada).
///
/// [provisoria]: a loja não respondeu a tempo e [senha] é a do totem — o balcão vai chamar outro
/// número. O papel diz isso e manda o cliente mostrá-lo, senão ele espera por um número que
/// ninguém chama.
///
/// Em DINHEIRO e sem a resposta da loja, o pedido só existe neste papel: ninguém o vê na tela do
/// caixa, e o cliente ficaria parado diante de quem não sabe dele. O papel fala então com o
/// CAIXA — procurar, lançar os itens e, se o pedido chegar depois pela fila, cancelar o que
/// chegou (senão são dois).
Uint8List montarCupom(PedidoLocal pedido, String senha,
    {String loja = 'GoGeM', bool provisoria = false}) {
  final b = _cabecalho(pedido, loja);
  for (final i in pedido.itens) {
    b.itemValor('${i.quantidade}x ${i.produto.nome}',
        formatCentavos(i.totalCentavos));
    for (final (o, vezes) in escolhasJuntas(i.todasOpcoes)) {
      b.texto('   + ${nomeComVezes(o, vezes)}'
          '${o.precoCentavosDelta != 0 ? ' (${formatCentavos(o.precoCentavosDelta * vezes)})' : ''}');
    }
    if (i.observacao.isNotEmpty) b.texto('   obs: ${i.observacao}');
  }
  b
    ..linha()
    ..itemValor('TOTAL', formatCentavos(pedido.totalCentavos))
    ..texto('pagamento: ${pedido.forma.name}')
    ..texto('consumo: ${pedido.consumo == 'viagem' ? 'para viagem' : 'comer aqui'}');
  // Dinheiro: pago no caixa — destaque na via do cliente. O texto diz a CONSEQUÊNCIA
  // ("para ser produzido"), não só a instrução: sem pagar, a cozinha não recebe o
  // pedido, e o cliente precisa entender isso olhando o cupom.
  // Em DUAS linhas, cada uma inteira no papel: numa só, em letra dupla, a frase (33 letras)
  // não cabia nas 21 colunas e saía "PAGUE NO CAIXA PARA S / ER PRODUZIDO".
  if (pedido.forma == FormaPagamento.dinheiro) {
    b
      ..linha()
      ..tarja('PAGUE NO CAIXA', tamanho: 3)
      ..tarja('PARA SER PRODUZIDO', tamanho: 2);
  }
  b
    ..linha()
    ..texto(provisoria ? 'SENHA PROVISÓRIA' : 'SENHA', centro: true)
    ..texto(senha, negrito: true, tamanho: 3, centro: true);
  if (provisoria && pedido.forma == FormaPagamento.dinheiro) {
    final nome = pedido.cliente?.trim() ?? '';
    b
      ..tarja('SEM CONEXÃO', tamanho: 3)
      ..tarja('O CAIXA PRECISA', tamanho: 2)
      ..tarja('LANÇAR ESTE PEDIDO', tamanho: 2);
    if (nome.isNotEmpty) b.paragrafo('nome: $nome');
    b
      ..paragrafo('Caixa: procure este pedido em Retirada. Se não estiver lá, lance os itens acima.')
      ..paragrafo('Se ele aparecer na tela depois, cancele o que apareceu: é este mesmo.')
      ..linha();
  } else if (provisoria) {
    b
      ..tarja('MOSTRE ESTE PAPEL', tamanho: 2)
      ..tarja('NO BALCÃO', tamanho: 2);
  }
  b
    ..texto('*** NAO E DOCUMENTO FISCAL ***', centro: true)
    ..corte();
  return b.build();
}

/// O papel de quem pagou e ficou sem o pedido (a venda foi recusada ou desfeita): quanto pagou, o
/// que acontece com o dinheiro e o número para o atendente achar. A tela some em segundos; sem
/// isto o cliente ia embora sem nada que provasse o pagamento.
Uint8List montarAvisoNaoConcluida(PedidoLocal pedido, String textoDoDinheiro,
        {String loja = 'GoGeM'}) =>
    (_cabecalho(pedido, loja)
          ..tarja('PEDIDO NÃO CONCLUÍDO', tamanho: 2)
          ..linha()
          ..itemValor('VALOR PAGO', formatCentavos(pedido.totalCentavos))
          ..texto('pagamento: ${pedido.forma.name}')
          ..linha()
          ..paragrafo(textoDoDinheiro)
          ..paragrafo('Guarde este papel: ele mostra o número do pedido ao atendente.')
          ..texto('*** NAO E DOCUMENTO FISCAL ***', centro: true)
          ..corte())
        .build();

/// K6 — DANFE NFC-e. O texto vem PRONTO do Regem (o emitente): ele tem os dados do
/// emitente, os tributos e a URL de consulta, e e onde as tarjas exigidas pela norma
/// sao decididas. O totem so desenha o que recebeu — um segundo montador de DANFE
/// aqui seria uma segunda versao do documento para corrigir a cada mudanca de norma.
///
/// Unico marcador: `@QR:<dados>` vira o QR Code DESENHADO (modelo 2, modulo 6,
/// correcao M — os >= 25 mm que o Manual do DANFE NFC-e exige). A mesma convencao que
/// o servidor da loja ja usa, para a nota sair igual no totem e na impressora do caixa.
///
/// A via do cliente sai SEM rotulo nenhum: e como o Regem a monta na impressora do
/// caixa, e a mesma nota nao pode sair com cara diferente em cada aparelho.
///
/// [viaEstabelecimento] monta a SEGUNDA via da contingencia off-line, do jeito exato do
/// Regem (`fiscal.service.ts`): o mesmo conteudo + separador + "VIA DO ESTABELECIMENTO"
/// no fim. Ela e OPCIONAL e desligada por padrao (mig 287): o MOC 7.0 Anexo IV §4 aceita
/// a guarda ELETRONICA do XML no lugar do papel, e restaurante nao arquiva cupom. Quem
/// imprime as duas vias sempre gasta papel que ninguem guarda e dobra a fila justamente
/// quando a loja esta sem internet.
Uint8List montarDanfe(String conteudo, {bool viaEstabelecimento = false}) {
  final b = EscPosBuilder();
  final texto = viaEstabelecimento
      ? '$conteudo\n--------------------------------\nVIA DO ESTABELECIMENTO'
      : conteudo;
  for (final linha in texto.split('\n')) {
    if (linha.startsWith('@QR:')) {
      b.qr(linha.substring(4));
    } else {
      b.texto(linha);
    }
  }
  b.corte();
  return b.build();
}
