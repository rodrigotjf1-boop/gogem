/// Erros do contrato de pagamento.
library;

/// Falha ao operar a integradora/pinpad. `código` é opcional (do provider).
class PaymentException implements Exception {
  const PaymentException(this.message, {this.code});
  final String message;
  final String? code;

  @override
  String toString() => 'PaymentException(${code ?? '-'}): $message';
}

/// Falha de COMUNICAÇÃO com o TEF/pinpad (serviço local fora, cabo arrancado,
/// sem resposta). A UI trata como "tente novamente / chame o atendente" — nunca
/// como venda concluída.
class PaymentCommunicationException extends PaymentException {
  // ignore: use_super_parameters  (não dá p/ super-param junto com super(code:))
  const PaymentCommunicationException([
    String message = 'falha de comunicação com o TEF',
  ]) : super(message, code: 'COMM');
}

/// Nada foi cobrado, e quem recusou disse POR QUÊ (a maquininha está com outra cobrança aberta, não
/// respondeu…). [message] já vem escrita para o cliente: a tela mostra como está, em vez do
/// "tente de novo" que não resolveria.
class PaymentRefusedException extends PaymentException {
  const PaymentRefusedException(super.message, {super.code});
}

/// A maquininha ainda mostra outra cobrança, e só ela a tira da tela. Ninguém cobrou nada: dá para
/// repetir até ela ficar livre.
class MaquininhaOcupadaException extends PaymentRefusedException {
  const MaquininhaOcupadaException(super.message, {super.code});
}
