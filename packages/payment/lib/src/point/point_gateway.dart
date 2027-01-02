import '../models.dart';
import 'point_models.dart';

/// Ponte para o backend do GoGeM (que fala com o Point do MP). Mantém o pacote
/// puro: o app injeta a impl HTTP (POST /pagamentos/point, GET :id, cancelar); os
/// testes injetam um fake. NENHUMA credencial passa por aqui.
abstract interface class PointGateway {
  /// Cria a cobrança na maquininha (a Point acende pedindo o cartão).
  Future<PointCharge> criar(PaymentRequest req);

  /// Consulta o status atual da cobrança.
  Future<PointCharge> status(String chargeId);

  /// Cancela a cobrança. A resposta diz o que valeu: `approved` = o cliente pagou antes. Se a
  /// maquininha já mostra o valor, só ela mesma cancela (regra do Mercado Pago): com [espera], a
  /// resposta vem com `naMaquininha` e a cobrança segue valendo; sem, o totem larga dela.
  Future<PointCharge> cancelar(String chargeId, {bool espera = false});
}
