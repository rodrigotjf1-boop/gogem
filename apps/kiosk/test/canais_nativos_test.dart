import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/data/update/updater.dart';

/// ERR-050: o build copia `tool/*.kt` por cima do projeto Android. Canal que o
/// Dart chama e que não está lá falha só no totem, calado.
void main() {
  final kotlin = Directory('tool')
      .listSync()
      .whereType<File>()
      .where((f) => f.path.endsWith('.kt'))
      .map((f) => f.readAsStringSync())
      .join('\n');

  group('canais nativos que o APK leva', () {
    final dart = Directory('lib')
        .listSync(recursive: true)
        .whereType<File>()
        .where((f) => f.path.endsWith('.dart'))
        .map((f) => f.readAsStringSync())
        .join('\n');

    test('todo canal gogem/ do Dart existe no Kotlin copiado pelo build', () {
      final canais = RegExp(r"(?:Method|Event)Channel\('(gogem/[^']+)'\)")
          .allMatches(dart)
          .map((m) => m.group(1)!)
          .toSet();
      expect(canais, containsAll(<String>[
        'gogem/kiosk',
        'gogem/usb_printer',
        'gogem/updater',
        'gogem/tef',
      ]));
      for (final canal in canais) {
        expect(kotlin, contains(canal), reason: 'canal $canal fora do tool/');
      }
    });

    test('os métodos do atualizador, do TEF e do quiosque têm quem responda',
        () {
      for (final metodo in [
        'modoInstalacao',
        'installApk',
        'disponivel',
        'executar',
        'entrar',
        'sair',
        'manutencao',
        'devolver',
      ]) {
        expect(dart, matches("invokeMethod<[^>]+>\\(\\s*'$metodo'"),
            reason: '$metodo: o Dart não chama mais');
        expect(kotlin, contains('"$metodo" ->'), reason: metodo);
      }
    });

    test('a confirmação do Android é tratada', () {
      expect(kotlin, contains('STATUS_PENDING_USER_ACTION'));
      expect(kotlin, contains('Intent.EXTRA_INTENT'));
    });
  });

  // O Android prende o papel de dono do aparelho ao NOME da classe: mudá-lo num lugar só deixaria
  // o totem sem atualizar sozinho, ou a loja sem conseguir configurar o próximo.
  test('o dono do aparelho tem o mesmo nome em todo lugar', () {
    const pacote = 'br.com.dms.gogem_kiosk', classe = 'DonoDoAparelho';
    String texto(String caminho) => File(caminho).readAsStringSync();

    expect(kotlin, contains('class $classe : DeviceAdminReceiver()'));
    expect(kotlin, contains('CLASSE_DO_DONO = "$pacote.$classe"'));
    expect(kotlin, contains('package $pacote'));
    expect(texto('tool/preparar-android.sh'),
        contains('android:name=".$classe"'));
    expect(texto('tool/totem-dono-do-aparelho.sh'),
        contains('$pacote/.$classe'));
    expect(texto('../../.github/workflows/build-apk.yml'),
        contains('$pacote.$classe'));
    expect(texto('../api/src/kiosk-release/apk-manifesto.ts'),
        contains("'$pacote.$classe'"));
  });

  group('o que o Android respondeu', () {
    TestWidgetsFlutterBinding.ensureInitialized();
    const canal = MethodChannel('gogem/updater');
    late final updater = Updater(GogemApi(baseUrl: 'http://t', bearer: ''));
    const r = KioskRelease(
        versionCode: 46, versionName: '0.6.15', apkUrl: 'u', sha256: 's');

    void responde(Future<Object?>? Function(MethodCall) fn) {
      final m = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      m.setMockMethodCallHandler(canal, fn);
      addTearDown(() => m.setMockMethodCallHandler(canal, null));
    }

    test('como este aparelho instala', () async {
      const modos = {
        'silencioso': ModoInstalacao.silencioso,
        'confirmacao': ModoInstalacao.confirmacao,
        'sem_permissao': ModoInstalacao.semPermissao,
        'outro': ModoInstalacao.indisponivel,
        null: ModoInstalacao.indisponivel,
      };
      for (final MapEntry(key: valor, value: modo) in modos.entries) {
        responde((_) async => valor);
        expect(await updater.modoInstalacao(), modo, reason: '$valor');
      }
    });

    test('sem o canal (teste, desktop, build antigo) não instala pelo app',
        () async {
      expect(await updater.modoInstalacao(), ModoInstalacao.indisponivel);
    });

    test('a instalação leva o arquivo e a versão publicada', () async {
      late MethodCall pedido;
      responde((c) async {
        pedido = c;
        return 'cancelada';
      });
      expect(await updater.instalar(r, File('a.apk')),
          DesfechoDaInstalacao.cancelada);
      expect(pedido.method, 'installApk');
      expect(pedido.arguments, {'path': 'a.apk', 'versionCode': 46});

      responde((_) async => 'expirou');
      expect(
          await updater.instalar(r, File('a.apk')), DesfechoDaInstalacao.expirou);
    });
  });
}
