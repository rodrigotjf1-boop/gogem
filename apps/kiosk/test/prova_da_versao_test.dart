import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/data/update/prova_da_versao.dart';
import 'package:sqflite/sqflite.dart';

import 'db_helper.dart';

/// Os outros totens da loja só trocam de versão depois de o primeiro vender com ela.
void main() {
  late Database db;
  var n = 0;

  setUp(() async => db = await novaDbMemoria());
  tearDown(() => db.close());

  ProvaDaVersao appAberto() => ProvaDaVersao(() async => db);

  Future<void> pedido(String status) => db.insert('pedidos_locais', {
        'uuid': 'p${n++}',
        'senha': '001',
        'corpo_json': '{}',
        'status': status,
        // O relógio do totem errado não pode mudar a resposta.
        'criado_em': '1970-01-01T00:00:00',
      });

  test('a venda de antes da versão não prova nada', () async {
    await pedido('enviado');
    expect(await appAberto().vendeu(45), isFalse);
  });

  test('a primeira venda aceita prova a versão, e continua provada', () async {
    await pedido('enviado');
    final app = appAberto();
    expect(await app.vendeu(45), isFalse);
    for (final status in [
      'aguardando_pagamento',
      'pendente_envio',
      'cancelado',
      'nao_concluido',
      'estorno_pendente',
    ]) {
      await pedido(status);
      expect(await app.vendeu(45), isFalse, reason: status);
    }
    await pedido('enviado');
    expect(await app.vendeu(45), isTrue);
    expect(await appAberto().vendeu(45), isTrue, reason: 'o totem reiniciou');
  });

  test('cada versão se prova de novo', () async {
    expect(await appAberto().vendeu(45), isFalse);
    await pedido('enviado');
    expect(await appAberto().vendeu(45), isTrue);
    final nova = appAberto();
    expect(await nova.vendeu(46), isFalse);
    await pedido('enviado');
    expect(await nova.vendeu(46), isTrue);
  });
}
