import 'dart:async';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import '../../data/catalog/catalog_sync.dart';
import '../../printing/fila_impressao.dart';
import '../../printing/printer_providers.dart';
import '../pareamento/device_token.dart';

/// Telemetria: envia um heartbeat periódico ao backend com o estado do totem
/// (papel, fila, versão do catálogo/app). Best-effort — falha nunca afeta a
/// operação. Só envia quando PAREADO (usa o X-Device-Token).
class HeartbeatNotifier extends Notifier<int> {
  Timer? _timer;
  static const _intervalo = Duration(seconds: 60);

  /// A versão instalada ("0.6.13+44"): é por ela que o painel mostra quais totens já receberam uma
  /// correção. Só muda com o app reiniciado — uma leitura basta.
  String? _versao;

  @override
  int build() {
    ref.onDispose(() => _timer?.cancel());
    return 0;
  }

  /// Inicia o envio periódico (idempotente).
  void iniciar() {
    if (_timer != null) return;
    _enviar();
    _timer = Timer.periodic(_intervalo, (_) => _enviar());
  }

  Future<String?> _versaoDoApp() async {
    if (_versao != null) return _versao;
    try {
      final info =
          await PackageInfo.fromPlatform().timeout(const Duration(seconds: 2));
      _versao = '${info.version}+${info.buildNumber}';
    } catch (_) {/* sem a versão, o resto do sinal segue */}
    return _versao;
  }

  Future<void> _enviar() async {
    final token = ref.read(deviceTokenProvider).token;
    if (token == null || token.isEmpty) return; // só pareado

    try {
      final saude = ref.read(printerHealthProvider);
      final cat = ref.read(catalogSyncProvider);
      var fila = 0;
      try {
        final f = await ref.read(filaImpressaoProvider.future);
        fila = await f.pendentes();
      } catch (_) {}

      final status = <String, dynamic>{
        'filaImpressao': fila,
        'impressoraOk': saude.prontaParaVenda,
        'papelAcabando': saude.pertoDoFim,
      };
      final versao = await _versaoDoApp();
      if (versao != null) status['appVersao'] = versao;
      if (cat.versao != null) status['versaoCatalogo'] = cat.versao;

      await ref.read(gogemApiProvider).heartbeat(status);
      state = state + 1;
    } catch (_) {
      // telemetria é best-effort; ignora falhas.
    }
  }
}

final heartbeatProvider =
    NotifierProvider<HeartbeatNotifier, int>(HeartbeatNotifier.new);
