import 'dart:async';

import '../errors.dart';
import '../models.dart';
import '../provider.dart';
import 'point_gateway.dart';
import 'point_models.dart';

/// Provider de cartão na maquininha Point Smart (modo PDV). `start()` cria a
/// cobrança (a Point acende), emite o [PointChallenge] (a tela mostra "pague na
/// maquininha") e faz POLLING até aprovar/cancelar/erro/timeout. Resiliente a
/// rede: erro na consulta NÃO derruba — tenta de novo até o timeout. Em
/// timeout/cancelamento, CANCELA a cobrança remota e ouve a resposta — nunca deixa
/// pedido órfão nem trata como cancelado o que foi pago no último segundo.
///
/// O Mercado Pago não cancela de longe a cobrança que já está na tela da maquininha, e ela barra a
/// do próximo cliente. Por isso o provider só diz "cancelado" quando ela saiu de lá (ou depois de
/// [esperaDoCancelamento]), e a cobrança que encontra a maquininha ocupada espera por ela (ERR-098).
class PointProvider implements PaymentProvider {
  PointProvider(
    this._gateway, {
    this.pollInterval = const Duration(seconds: 2),
    this.displayTimeout = const Duration(seconds: 120),
    this.esperaDaOcupada = const Duration(seconds: 60),
    this.pausaDaOcupada = const Duration(seconds: 4),
    this.esperaDoCancelamento = const Duration(seconds: 90),
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  final PointGateway _gateway;
  final Duration pollInterval;
  final Duration displayTimeout;

  /// Com a maquininha mostrando outra cobrança: por quanto tempo, e de quanto em quanto, se tenta.
  final Duration esperaDaOcupada;
  final Duration pausaDaOcupada;

  /// Quanto se espera a pessoa cancelar na maquininha antes de largar a cobrança.
  final Duration esperaDoCancelamento;
  final DateTime Function() _clock;

  final StreamController<PaymentEvent> _events =
      StreamController<PaymentEvent>.broadcast();
  bool _cancelado = false;

  @override
  Stream<PaymentEvent> get events => _events.stream;

  @override
  ProviderCapabilities get capabilities => const ProviderCapabilities(
        pix: false,
        cancelamento: true,
        reimpressao: false,
        parcelado: true,
      );

  /// Cliente/operador desistiu: encerra o polling e cancela a intent na Point.
  void cancelar() => _cancelado = true;

  @override
  Future<PaymentResult> start(PaymentRequest req) async {
    _cancelado = false;
    final charge = await _criar(req);
    if (charge == null) {
      return _res(req, PaymentStatus.cancelled,
          'Pagamento cancelado. Nada foi cobrado.');
    }
    _emit(PointChallenge(chargeId: charge.id));
    _emit(const PaymentStage('aguardando_maquininha'));

    final inicio = _clock();
    while (true) {
      if (_cancelado) return _abortar(req, charge.id, PaymentStatus.cancelled);
      if (_clock().difference(inicio) >= displayTimeout) {
        return _abortar(req, charge.id, PaymentStatus.timeout);
      }
      await Future<void>.delayed(pollInterval);
      if (_cancelado) return _abortar(req, charge.id, PaymentStatus.cancelled);

      PointCharge atual;
      try {
        atual = await _gateway.status(charge.id);
      } catch (_) {
        continue; // rede caiu: tenta de novo até o timeout
      }
      switch (atual.status) {
        case 'approved':
          return _res(req, PaymentStatus.approved, 'Pagamento aprovado',
              txn: charge.id);
        case 'cancelled':
        case 'refunded': // o servidor já tinha desistido desta cobrança: o valor voltou
          return _res(req, PaymentStatus.cancelled, 'Pagamento cancelado');
        case 'error':
          return _res(req, PaymentStatus.error, 'Pagamento recusado');
        default:
          break; // pending → segue o polling
      }
    }
  }

  /// Aciona a maquininha. Ocupada com outra cobrança, avisa a tela e tenta de novo até ela ficar
  /// livre. Nulo = o cliente desistiu enquanto esperava (nada foi cobrado).
  Future<PointCharge?> _criar(PaymentRequest req) async {
    final inicio = _clock();
    while (true) {
      try {
        return await _gateway.criar(req);
      } on MaquininhaOcupadaException {
        if (_cancelado) return null;
        if (_clock().difference(inicio) >= esperaDaOcupada) rethrow;
        _emit(const PaymentStage(PaymentStage.maquininhaOcupada));
      } on PaymentException {
        rethrow; // já diz por quê
      } catch (_) {
        throw const PaymentCommunicationException(
          'não foi possível acionar a maquininha',
        );
      }
      await Future<void>.delayed(pausaDaOcupada);
      if (_cancelado) return null;
    }
  }

  @override
  Future<void> confirm(String confirmationToken) async {}

  @override
  Future<void> undo(String confirmationToken) async {}

  @override
  Future<PaymentResult> cancelTransaction(String originalRef) async {
    try {
      await _gateway.cancelar(originalRef);
    } catch (_) {
      // sem resposta: a conferência do servidor cobre
    }
    return PaymentResult(
      status: PaymentStatus.cancelled,
      orderId: originalRef,
    );
  }

  @override
  Future<List<String>> reprint() async => const <String>[];

  @override
  Future<void> resolvePendings() async {}

  @override
  Future<void> closeBatch() async {}

  @override
  Future<bool> healthCheck() async => true;

  void dispose() {
    if (!_events.isClosed) _events.close();
  }

  /// Encerra a cobrança. F10: ANTES de cancelar, confirma o status uma última
  /// vez — se o cliente JÁ pagou (approved) enquanto dava timeout/cancelamento,
  /// NÃO cancela: finaliza. O mesmo vale para a RESPOSTA do cancelamento: entre a
  /// consulta e ele, o cliente ainda pode passar o cartão.
  ///
  /// Sem resposta na consulta, cancela mesmo assim: o servidor não derruba o que foi
  /// pago (responde `approved`, ou devolve o valor sozinho). Parar aqui, como antes,
  /// deixava a maquininha pedindo o cartão de um pedido que o totem já largou.
  ///
  /// Com o valor já na tela da maquininha, a cobrança segue valendo enquanto a pessoa cancela lá
  /// ([_esperarAMaquininha]).
  Future<PaymentResult> _abortar(
    PaymentRequest req,
    String chargeId,
    PaymentStatus status,
  ) async {
    _emit(const PaymentStage(PaymentStage.cancelando));
    final aprovado = _res(req, PaymentStatus.approved, 'Pagamento aprovado',
        txn: chargeId);
    final antes = await _resposta(_gateway.status(chargeId));
    if (antes?.aprovado ?? false) return aprovado;
    var fim = await _resposta(_gateway.cancelar(chargeId, espera: true));
    if (fim != null && fim.pendente && fim.naMaquininha) {
      _emit(const PaymentStage(PaymentStage.canceleNaMaquininha));
      fim = await _esperarAMaquininha(chargeId);
      if (fim != null && !fim.aprovado) {
        return _res(req, status, '${_motivo(status)}. Nada foi cobrado.');
      }
      // Ninguém cancelou nela: aqui o totem larga a cobrança, e o servidor devolve o que for pago.
      fim ??= await _resposta(_gateway.cancelar(chargeId));
    }
    if (fim?.aprovado ?? false) return aprovado;
    return _res(
        req,
        status,
        '${_motivo(status)}. '
        'Se a maquininha ainda mostrar o valor, cancele nela também.');
  }

  /// Acompanha a cobrança que ficou na tela da maquininha até ela ter um fim: cancelada lá — ou
  /// paga, que também vale. Nulo = o tempo acabou e o valor continua lá.
  Future<PointCharge?> _esperarAMaquininha(String chargeId) async {
    final inicio = _clock();
    while (_clock().difference(inicio) < esperaDoCancelamento) {
      await Future<void>.delayed(pollInterval);
      final atual = await _resposta(_gateway.status(chargeId));
      if (atual != null && !atual.pendente) return atual;
    }
    return null;
  }

  /// A resposta do servidor, ou nulo quando ela não veio.
  Future<PointCharge?> _resposta(Future<PointCharge> pergunta) async {
    try {
      return await pergunta;
    } catch (_) {
      return null;
    }
  }

  String _motivo(PaymentStatus status) => status == PaymentStatus.timeout
      ? 'Tempo do pagamento esgotado'
      : 'Pagamento cancelado';

  PaymentResult _res(
    PaymentRequest req,
    PaymentStatus status,
    String message, {
    String? txn,
  }) =>
      PaymentResult(
        status: status,
        orderId: req.orderId,
        message: message,
        providerTxnId: txn,
      );

  void _emit(PaymentEvent e) {
    if (!_events.isClosed) _events.add(e);
  }
}
