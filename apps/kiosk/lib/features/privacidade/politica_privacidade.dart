/// A política de privacidade que o totem mostra (Google Play: a política tem de estar no
/// campo do Play Console E dentro do app — ERR-058). É o resumo da página pública
/// [kUrlPoliticaPrivacidade]; mudou o que o app coleta ou com quem compartilha, mudam as
/// duas juntas e a declaração "Segurança dos dados" do Play Console
/// (`docs/play-store-listing.md`). O teste `privacidade_test.dart` confere os assuntos.
library;

/// A página pública da política — a mesma do campo "Política de Privacidade" do Play Console.
const kUrlPoliticaPrivacidade = 'https://gogem.com.br/privacidade/';

/// O contato do encarregado (DPO) e dos pedidos do titular.
const kEmailPrivacidade = 'distribuicao@gogem.com.br';

/// Um bloco da política: o título e os parágrafos.
class SecaoPolitica {
  const SecaoPolitica(this.titulo, this.paragrafos);
  final String titulo;
  final List<String> paragrafos;
}

const secoesPolitica = <SecaoPolitica>[
  SecaoPolitica('Quem trata os dados', [
    'O GoGeM é o aplicativo de autoatendimento usado neste totem. O estabelecimento onde '
        'você faz o pedido é o controlador dos dados do pedido; o GoGeM opera a solução de '
        'autoatendimento. Os dados completos da empresa estão na política publicada no site.',
  ]),
  SecaoPolitica('O que o totem coleta', [
    'Nome (opcional): para chamar você na retirada do pedido.',
    'CPF (opcional): só quando você pede o CPF na nota fiscal. Em compras acima do limite '
        'de identificação do estado, a nota fiscal exige o CPF.',
    'Itens e valor do pedido: para preparar o pedido e emitir o comprovante.',
    'Pagamento: cartão e Pix são processados pela Mercado Pago na maquininha. O totem não '
        'lê nem guarda número de cartão, senha ou código de segurança.',
    'Dados técnicos do totem: versão do aplicativo, situação da impressora e do papel e '
        'registros de erro, para manter o equipamento funcionando. Esses dados são do '
        'aparelho, não identificam você e não se ligam ao seu pedido.',
    'O aplicativo não usa câmera, microfone, localização, contatos ou arquivos, não usa o '
        'ID de publicidade e não exibe anúncios.',
  ]),
  SecaoPolitica('Com quem compartilhamos', [
    'Com o estabelecimento onde o pedido foi feito (preparo e atendimento), com a Mercado '
        'Pago (pagamento) e com a autoridade fiscal quando a nota fiscal exige. Não vendemos '
        'dados pessoais nem os usamos para publicidade.',
  ]),
  SecaoPolitica('Segurança e prazo de guarda', [
    'Os dados viajam cifrados (HTTPS). Os dados do pedido ficam pelo prazo do atendimento e '
        'das obrigações fiscais; depois são eliminados ou anonimizados.',
  ]),
  SecaoPolitica('Seus direitos e a exclusão dos dados', [
    'Pela Lei Geral de Proteção de Dados (Lei 13.709/2018), você pode pedir confirmação, '
        'acesso, correção, anonimização, portabilidade ou exclusão dos seus dados.',
    'Para pedir a exclusão, escreva para $kEmailPrivacidade com o assunto "Exclusão de '
        'dados", a loja, a data e o número da senha do pedido. Excluímos o nome e o CPF '
        'ligados ao pedido; o que a lei fiscal obriga a guardar fica só pelo prazo legal.',
  ]),
  SecaoPolitica('Contato', [
    'Dúvidas e pedidos: $kEmailPrivacidade. A política completa e atualizada está em '
        '$kUrlPoliticaPrivacidade.',
  ]),
];
