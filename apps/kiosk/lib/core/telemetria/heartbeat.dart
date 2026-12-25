import 'dart:async';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import '../../data/api/gogem_api.dart';
import '../../data/catalog/catalog_sync.dart';
import '../../data/update/atualizacao.dart';
import '../../data/update/prova_da_versao.dart';
import '../../printing/fila_impressao.dart';
import '../../printing/printer_providers.dart';
import '../kiosk/uso_do_totem.dart';
import '../pareamento/device_token.dart';

/// Resposta do servidor a "posso sair do ar para atualizar agora?".
class VezDeAtualizar {
  const VezDeAtualizar({required this.vez, this.motivo});
  final bool vez;

  /// Por que esperar ("outro totem está atualizando").
  final String? motivo;
}

/// Telemetria: envia um heartbeat periódico ao backend com o estado do totem
/// (papel, fila, versão do catálogo/app, atualização). Best-effort — falha nunca afeta a
/// operação. Só envia quando PAREADO (usa o X-Device-Token).
class HeartbeatNotifier extends Notifier<int> {
  Timer? _timer;
  static const _intervalo = Duration(seconds: 60);

  /// A versão instalada ("0.6.13+44"): é por ela que o painel mostra quais totens já receberam uma
  /// correção. Só muda com o app reiniciado — uma leitura basta.
  String? _versao;

  /// O servidor recusou o sinal por causa da `atualizacao` (é de antes deste campo).
  bool _semAtualizacao = false;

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

  /// Pergunta ao servidor se este totem pode sair do ar para atualizar. `null` = sem resposta.
  Future<VezDeAtualizar?> pedirVez() async {
    final r = (await _enviar(pedeVez: true))?['atualizacao'];
    if (r is! Map) return null;
    return VezDeAtualizar(
        vez: r['vez'] == true, motivo: r['motivo'] as String?);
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

  /// A versão aberta já vendeu aqui? Na dúvida, não: os outros totens da loja esperam.
  Future<bool> _vendeu() async {
    try {
      final codigo = int.parse((await _versaoDoApp())!.split('+').last);
      return await ref.read(provaDaVersaoProvider).vendeu(codigo);
    } catch (_) {
      return false;
    }
  }

  /// Devolve a resposta do servidor; `null` = não saiu.
  Future<Map<String, dynamic>?> _enviar({bool pedeVez = false}) async {
    final token = ref.read(deviceTokenProvider).token;
    if (token == null || token.isEmpty) return null; // só pareado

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
      final atualizacao = _semAtualizacao
          ? null
          : ref.read(atualizacaoProvider).paraOSinal(
              ligadoHa: ref.read(usoDoTotemProvider).abertoHa,
              pedeVez: pedeVez);
      if (atualizacao != null) {
        status['atualizacao'] = {...atualizacao, 'vendeu': await _vendeu()};
      }

      final api = ref.read(gogemApiProvider);
      Map<String, dynamic> resposta;
      try {
        resposta = await api.heartbeat(status);
      } on GogemApiException catch (e) {
        // O servidor recusa o sinal INTEIRO por um campo que não conhece, e o totem apareceria
        // desligado no painel.
        if (e.status != 400 || status.remove('atualizacao') == null) rethrow;
        _semAtualizacao = true;
        resposta = await api.heartbeat(status);
      }
      state = state + 1;
      return resposta;
    } catch (_) {
      // telemetria é best-effort; ignora falhas.
      return null;
    }
  }
}

final heartbeatProvider =
    NotifierProvider<HeartbeatNotifier, int>(HeartbeatNotifier.new);
