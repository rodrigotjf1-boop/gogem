import 'dart:io';
import 'dart:isolate';

import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../api/gogem_api.dart';
import '../catalog/catalog_sync.dart';
import 'play_updater.dart';

/// Como este aparelho recebe uma versão nova (canal `gogem/updater`).
enum ModoInstalacao {
  /// Dono do aparelho (device owner): instala sem perguntar.
  silencioso,

  /// O Android mostra a confirmação na tela e alguém precisa tocar em Instalar.
  confirmacao,

  /// Falta liberar "instalar apps desconhecidos" para o GoGeM.
  semPermissao,

  /// Instalado pela Google Play: é ela quem atualiza.
  play,

  /// Sem o canal nativo (teste, desktop, build antigo).
  indisponivel,
}

ModoInstalacao modoInstalacaoDe(String? valor) => switch (valor) {
      'silencioso' => ModoInstalacao.silencioso,
      'confirmacao' => ModoInstalacao.confirmacao,
      'sem_permissao' => ModoInstalacao.semPermissao,
      _ => ModoInstalacao.indisponivel,
    };

/// O que o Android respondeu, quando não deu erro.
enum DesfechoDaInstalacao {
  instalada,

  /// A pessoa tocou em Cancelar.
  cancelada,

  /// Ninguém tocou em Instalar.
  expirou,
}

/// COMO atualizar o app do totem: consultar `GET /kiosk/latest`, baixar o APK, conferir a soma e
/// entregar ao Android. QUANDO fazer cada coisa é com o `AtualizacaoNotifier` (atualizacao.dart).
class Updater {
  Updater(this._api, {Future<Directory> Function()? pasta})
      : _pasta = pasta ?? getTemporaryDirectory;
  final GogemApi _api;

  /// Onde o APK baixado espera a hora de entrar (o teste usa a dele).
  final Future<Directory> Function() _pasta;

  static const MethodChannel _canal = MethodChannel('gogem/updater');

  /// Atualizador PRÓPRIO (baixa o APK e instala). Ligado por padrão (instalação direta). Nos builds
  /// distribuídos pela **Google Play** sai com `--dart-define=GOGEM_SELF_UPDATE=false`: quem
  /// atualiza é a Play, e a instalação própria falharia por assinatura diferente (Play App Signing).
  static const bool _selfUpdate =
      bool.fromEnvironment('GOGEM_SELF_UPDATE', defaultValue: true);

  /// versionCode do APK instalado (buildNumber do pubspec: `x.y.z+CODE`).
  Future<int> versaoInstalada() async {
    final info = await PackageInfo.fromPlatform();
    return int.tryParse(info.buildNumber) ?? 0;
  }

  /// Devolve a release se houver uma MAIS NOVA que a instalada; senão null.
  Future<KioskRelease?> checar() async {
    final r = await _api.latestRelease();
    if (r == null) return null;
    return r.versionCode > await versaoInstalada() ? r : null;
  }

  Future<ModoInstalacao> modoInstalacao() async {
    if (!_selfUpdate) return ModoInstalacao.play;
    try {
      return modoInstalacaoDe(
          await _canal.invokeMethod<String>('modoInstalacao'));
    } on PlatformException {
      return ModoInstalacao.indisponivel;
    } on MissingPluginException {
      return ModoInstalacao.indisponivel;
    }
  }

  Future<void> conferirNaPlay() => PlayUpdater.verificarEPrompt();

  /// Baixa direto para o disco (o APK tem 45 MB e o totem tem pouca memória) e reaproveita o que já
  /// foi baixado e conferido. Sem a soma publicada não há o que conferir: recusa.
  Future<File> baixar(KioskRelease r) async {
    final esperado = r.sha256.toLowerCase();
    if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(esperado)) {
      throw Exception('a versão foi publicada sem a soma do arquivo');
    }
    final dir = await _pasta();
    final destino = File(p.join(dir.path, 'gogem-${r.versionCode}.apk'));
    await _apagarBaixados(dir, manter: p.basename(destino.path));
    if (await destino.exists() && await _resumoDe(destino.path) == esperado) {
      return destino;
    }
    final parcial = File('${destino.path}.parcial');
    final cliente = http.Client();
    try {
      final res = await cliente
          .send(http.Request('GET', Uri.parse(r.apkUrl)))
          .timeout(const Duration(seconds: 30));
      if (res.statusCode != 200) {
        throw Exception('o download respondeu ${res.statusCode}');
      }
      await res.stream
          .timeout(const Duration(seconds: 60))
          .pipe(parcial.openWrite());
    } finally {
      cliente.close();
    }
    if (await _resumoDe(parcial.path) != esperado) {
      await parcial.delete();
      throw Exception('o arquivo baixado não confere com o publicado');
    }
    return parcial.rename(destino.path);
  }

  /// Entrega o APK ao Android. Quando dá certo, o app é fechado antes da resposta e volta na versão
  /// nova; ela só chega aqui se não trocou. Lança com o motivo quando o Android (ou a conferência
  /// do arquivo, na MainActivity) recusa.
  Future<DesfechoDaInstalacao> instalar(KioskRelease r, File apk) async {
    final desfecho = await _canal.invokeMethod<String>(
        'installApk', {'path': apk.path, 'versionCode': r.versionCode});
    return switch (desfecho) {
      'cancelada' => DesfechoDaInstalacao.cancelada,
      'expirou' => DesfechoDaInstalacao.expirou,
      _ => DesfechoDaInstalacao.instalada,
    };
  }

  /// Já está na versão publicada: os arquivos baixados não servem mais.
  Future<void> apagarBaixados() async => _apagarBaixados(await _pasta());

  /// Fora da thread da tela: 45 MB travariam a animação do totem.
  static Future<String> _resumoDe(String caminho) => Isolate.run(() async {
        final d = await sha256.bind(File(caminho).openRead()).first;
        return d.toString();
      });

  Future<void> _apagarBaixados(Directory dir, {String? manter}) async {
    await for (final e in dir.list()) {
      final nome = p.basename(e.path);
      if (e is File &&
          nome != manter &&
          RegExp(r'^gogem-\d+\.apk(\.parcial)?$').hasMatch(nome)) {
        await e.delete();
      }
    }
  }
}

final updaterProvider = Provider<Updater>((ref) {
  return Updater(ref.watch(gogemApiProvider));
});
