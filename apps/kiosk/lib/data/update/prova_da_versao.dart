import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:sqflite/sqflite.dart';

import '../catalog/catalog_sync.dart' show databaseProvider;

/// A versão aberta já concluiu uma venda neste totem?
///
/// É a prova de que ela funciona na loja: cardápio, pagamento e pedido aceito. Vai no sinal de vida, e
/// o servidor só deixa os outros totens da loja trocarem de versão depois dela.
class ProvaDaVersao {
  ProvaDaVersao(this._banco);
  final Future<Database> Function() _banco;

  static const _chave = 'versao_aberta';
  int? _provada;

  Future<bool> vendeu(int versao) async {
    if (_provada == versao) return true;
    final db = await _banco();
    final antes = await _ultimoPedidoDeAntes(db, versao);
    final r = await db.rawQuery(
        "SELECT 1 FROM pedidos_locais WHERE rowid > ? AND status = 'enviado' "
        'LIMIT 1',
        [antes]);
    if (r.isEmpty) return false;
    _provada = versao;
    return true;
  }

  /// Onde a fila de pedidos estava quando esta versão abriu pela primeira vez. Fica no banco porque o
  /// totem é desligado todo dia, e é a posição, não a hora: o relógio do totem pode estar errado.
  Future<int> _ultimoPedidoDeAntes(Database db, int versao) =>
      db.transaction((tx) async {
        final r = await tx.query('kv', where: 'chave = ?', whereArgs: [_chave]);
        if (r.isNotEmpty) {
          final partes = '${r.first['valor']}'.split('|');
          final posicao = int.tryParse(partes.last);
          if (partes.first == '$versao' && posicao != null) return posicao;
        }
        final m = await tx
            .rawQuery('SELECT MAX(rowid) AS ultimo FROM pedidos_locais');
        final ultimo = (m.first['ultimo'] as int?) ?? 0;
        await tx.insert('kv', {'chave': _chave, 'valor': '$versao|$ultimo'},
            conflictAlgorithm: ConflictAlgorithm.replace);
        return ultimo;
      });
}

final provaDaVersaoProvider = Provider<ProvaDaVersao>(
    (ref) => ProvaDaVersao(() => ref.read(databaseProvider.future)));
