import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/data/update/updater.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path/path.dart' as p;

/// O download da versão nova, contra um servidor de verdade: o que chega errado não pode ser
/// entregue ao Android, e o disco do totem não pode ir enchendo de APK.
void main() {
  late HttpServer servidor;
  late Directory pasta;
  late Updater updater;
  final apk = List<int>.generate(300000, (i) => i % 251);
  final soma = sha256.convert(apk).toString();
  late int pedidos;
  late int status;

  KioskRelease versao(int codigo, {String? sha}) => KioskRelease(
      versionCode: codigo,
      versionName: '0.6.$codigo',
      apkUrl: 'http://127.0.0.1:${servidor.port}/$codigo.apk',
      sha256: sha ?? soma);

  List<String> noDisco() =>
      pasta.listSync().map((f) => p.basename(f.path)).toList()..sort();

  setUp(() async {
    pedidos = 0;
    status = 200;
    pasta = Directory.systemTemp.createTempSync('gogem-updater');
    servidor = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    servidor.listen((req) async {
      pedidos++;
      req.response.statusCode = status;
      req.response.add(apk);
      await req.response.close();
    });
    updater = Updater(GogemApi(baseUrl: 'http://t', bearer: ''),
        pasta: () async => pasta);
  });

  tearDown(() async {
    await servidor.close(force: true);
    pasta.deleteSync(recursive: true);
  });

  test('baixa, confere a soma e não baixa de novo o que já tem', () async {
    final f = await updater.baixar(versao(46, sha: soma.toUpperCase()));
    expect(await f.readAsBytes(), apk);
    expect(noDisco(), ['gogem-46.apk']);

    await updater.baixar(versao(46));
    expect(pedidos, 1);
  });

  test('o arquivo do disco estragou: baixa outra vez', () async {
    File(p.join(pasta.path, 'gogem-46.apk')).writeAsStringSync('cortado');
    final f = await updater.baixar(versao(46));
    expect(await f.readAsBytes(), apk);
    expect(pedidos, 1);
  });

  test('soma diferente da publicada: recusa e não deixa nada no disco', () async {
    await expectLater(
        updater.baixar(versao(46, sha: 'f' * 64)),
        throwsA(isA<Exception>().having((e) => '$e', 'motivo',
            contains('não confere com o publicado'))));
    expect(noDisco(), isEmpty);
  });

  test('publicada sem a soma: recusa antes de baixar', () async {
    await expectLater(updater.baixar(versao(46, sha: '')), throwsException);
    expect(pedidos, 0);
  });

  test('o arquivo sumiu do servidor: diz o que ele respondeu', () async {
    status = 404;
    await expectLater(
        updater.baixar(versao(46)),
        throwsA(isA<Exception>()
            .having((e) => '$e', 'motivo', contains('respondeu 404'))));
  });

  test('guarda só a versão que vai entrar, e não mexe no que não é dele',
      () async {
    for (final nome in ['gogem-44.apk', 'gogem-45.apk.parcial', 'foto.jpg']) {
      File(p.join(pasta.path, nome)).writeAsStringSync('x');
    }
    await updater.baixar(versao(46));
    expect(noDisco(), ['foto.jpg', 'gogem-46.apk']);
    await updater.apagarBaixados();
    expect(noDisco(), ['foto.jpg']);
  });

  test('só conta como nova a versão maior que a instalada', () async {
    PackageInfo.setMockInitialValues(
        appName: 'GoGeM',
        packageName: 'br.com.dms.gogem_kiosk',
        version: '0.6.14',
        buildNumber: '45',
        buildSignature: '');
    Future<int?> achada(Object? publicada) async => (await Updater(GogemApi(
                baseUrl: 'http://t',
                bearer: '',
                client: MockClient(
                    (_) async => http.Response(jsonEncode(publicada), 200))))
            .checar())
        ?.versionCode;
    Map<String, Object> r(int v) =>
        {'versionCode': v, 'versionName': 'x', 'apkUrl': 'u', 'sha256': soma};
    expect(await achada(r(46)), 46);
    expect(await achada(r(45)), isNull);
    expect(await achada(r(44)), isNull);
    expect(await achada(null), isNull);
  });
}
