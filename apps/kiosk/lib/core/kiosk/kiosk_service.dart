import 'package:flutter/services.dart';

/// Modo quiosque (lock task / fixação de tela do Android).
///
/// `entrar()` fixa o app na tela (o usuário não sai para o Android). Em um
/// device SEM Device Owner, o Android mostra o aviso nativo de "tela fixada"
/// (dá pra sair segurando Voltar+Visão geral) — já é uma barreira. Em um device
/// provisionado como **Device Owner**, a fixação é silenciosa e sem saída
/// (kiosk de verdade). O canal nativo está no MainActivity (Android).
///
/// Tudo é best-effort: em plataformas sem o canal (testes/desktop) as chamadas
/// falham silenciosamente e não quebram o app.

/// Trava de quiosque do build. Produção = true; o APK de TESTE (celular) sai com
/// `--dart-define=GOGEM_KIOSK_LOCK=false`.
const travaDeQuiosqueLigada =
    bool.fromEnvironment('GOGEM_KIOSK_LOCK', defaultValue: true);

/// A tela fica presa no app só no totem PAREADO com uma loja. Sem pareamento a tela é a
/// de configurar o aparelho (é a equipe que está nela), e o aparelho da revisão da Google
/// Play (`demonstracao`) nunca fixa: num celular sem Device Owner o Android prenderia o
/// revisor no app que ele acabou de instalar (ERR-059).
bool deveFixarATela({
  required bool travaLigada,
  required bool pareado,
  required bool demonstracao,
}) =>
    travaLigada && pareado && !demonstracao;

class KioskService {
  static const MethodChannel _canal = MethodChannel('gogem/kiosk');

  /// Entra no modo quiosque (fixa a tela).
  static Future<void> entrar() async {
    try {
      await _canal.invokeMethod<void>('entrar');
    } catch (_) {
      // sem canal nativo (ex.: teste) → ignora.
    }
  }

  /// Libera a tela (o totem deixou de ser de uma loja).
  static Future<void> sair() async {
    try {
      await _canal.invokeMethod<void>('sair');
    } catch (_) {}
  }

  /// Libera a tela e abre as Configurações do Android; o botão Início volta para o totem. No totem
  /// da loja o app é a tela inicial: fechá-lo só o abriria de novo. `false` = o app não é a tela
  /// inicial deste aparelho, e quem chamou fecha o app.
  static Future<bool> manutencao() async {
    try {
      return await _canal.invokeMethod<bool>('manutencao') ?? false;
    } catch (_) {
      return false;
    }
  }

  /// O GoGeM deixa de ser o dono do aparelho (device owner). Sem isto o Android não deixa
  /// desinstalar o app. `true` = devolvido.
  static Future<bool> devolver() async {
    try {
      return await _canal.invokeMethod<bool>('devolver') ?? false;
    } catch (_) {
      return false;
    }
  }
}
