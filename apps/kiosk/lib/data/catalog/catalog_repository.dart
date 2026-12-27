import 'dart:convert';
import 'package:sqflite/sqflite.dart';
import '../../domain/painel/senha_do_painel.dart';
import 'catalog_models.dart';

/// Persistência do catálogo. Mantém as 3 últimas versões (auditoria/rollback
/// local) e o ponteiro `versao_corrente` no kv.
class CatalogRepository {
  CatalogRepository(this._db);
  final Database _db;

  Future<int?> versaoCorrente() async {
    final r = await _db.query('kv', where: 'chave = ?', whereArgs: ['versao_corrente']);
    if (r.isEmpty) return null;
    return int.tryParse(r.first['valor'] as String);
  }

  /// Aparência do totem (por loja) — persistida no kv p/ aplicar offline no boot.
  Future<void> salvarAparencia(Object? aparencia) async {
    if (aparencia == null) return;
    await _db.insert(
      'kv',
      {'chave': 'aparencia', 'valor': jsonEncode(aparencia)},
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<Object?> carregarAparencia() async {
    final r = await _db.query('kv', where: 'chave = ?', whereArgs: ['aparencia']);
    if (r.isEmpty) return null;
    return jsonDecode(r.first['valor'] as String);
  }

  /// Fiscal da loja (limite de identificação) — persistido no kv como a aparência: o
  /// totem que reinicia sem rede continua exigindo o CPF acima do limite. Resposta sem o
  /// campo (nuvem, servidor antigo) mantém o último conhecido.
  Future<void> salvarFiscal(Object? fiscal) async {
    if (fiscal == null) return;
    await _db.insert(
      'kv',
      {'chave': 'fiscal', 'valor': jsonEncode(fiscal)},
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  Future<Object?> carregarFiscal() async {
    final r = await _db.query('kv', where: 'chave = ?', whereArgs: ['fiscal']);
    if (r.isEmpty) return null;
    return jsonDecode(r.first['valor'] as String);
  }

  /// A senha do painel da loja (só o resumo), para a porta conferir sem rede. `senha` nula =
  /// a loja não tem a dela. Resposta sem o campo (servidor da loja, API antiga) ou que não
  /// dá para usar mantém a última: o totem nunca volta sozinho para a senha de fábrica.
  Future<void> salvarPainel(Object? painel) async {
    if (painel is! Map || !painel.containsKey('senha')) return;
    final senha = painel['senha'];
    if (senha == null) {
      await _db.delete('kv', where: 'chave = ?', whereArgs: ['senha_do_painel']);
    } else if (SenhaDoPainel.deJson(senha) != null) {
      await _db.insert(
        'kv',
        {'chave': 'senha_do_painel', 'valor': jsonEncode(senha)},
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
    }
  }

  /// Nulo = a loja não definiu a dela. Guardada e ilegível é erro, não "sem senha": senão a
  /// de fábrica voltaria a abrir.
  Future<SenhaDoPainel?> carregarSenhaDoPainel() async {
    final r = await _db
        .query('kv', where: 'chave = ?', whereArgs: ['senha_do_painel']);
    if (r.isEmpty) return null;
    return SenhaDoPainel.deJson(jsonDecode(r.first['valor'] as String)) ??
        (throw const FormatException('senha do painel ilegível'));
  }

  /// Disponibilidade ao vivo (o que está pausado no painel) — LIVE como a aparência.
  /// Diferente dela, a AUSÊNCIA também vale: resposta sem o campo (servidor da loja, API
  /// antiga) apaga a guardada — senão uma pausa antiga da nuvem ficaria para sempre.
  /// Devolve `true` quando mudou (o cardápio da tela precisa recarregar).
  Future<bool> salvarDisponibilidade(Object? disponibilidade) async {
    final novo = _canonica(disponibilidade);
    final r = await _db
        .query('kv', where: 'chave = ?', whereArgs: ['disponibilidade']);
    final atual = r.isEmpty ? null : r.first['valor'] as String?;
    if (atual == novo) return false;
    if (novo == null) {
      await _db.delete('kv', where: 'chave = ?', whereArgs: ['disponibilidade']);
    } else {
      await _db.insert('kv', {'chave': 'disponibilidade', 'valor': novo},
          conflictAlgorithm: ConflictAlgorithm.replace);
    }
    return true;
  }

  /// JSON com as listas ORDENADAS: a API não garante a ordem, e comparar o texto cru
  /// recarregaria o cardápio da tela a cada sync sem nada ter mudado.
  static String? _canonica(Object? d) {
    if (d is! Map) return null;
    return jsonEncode({
      for (final k in (d.keys.map((k) => '$k').toList()..sort()))
        k: d[k] is List ? ([for (final x in d[k] as List) '$x']..sort()) : d[k],
    });
  }

  Future<Object?> carregarDisponibilidade() async {
    final r = await _db
        .query('kv', where: 'chave = ?', whereArgs: ['disponibilidade']);
    if (r.isEmpty) return null;
    return jsonDecode(r.first['valor'] as String);
  }

  Future<void> salvarSnapshot(Map<String, dynamic> corpo) async {
    final versao = (corpo['versao'] as num).toInt();
    await _db.transaction((tx) async {
      await tx.insert(
        'menu_snapshot',
        {
          'versao': versao,
          'corpo_json': jsonEncode(corpo),
          'salvo_em': DateTime.now().toIso8601String(),
        },
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
      await tx.insert('kv', {'chave': 'versao_corrente', 'valor': '$versao'},
          conflictAlgorithm: ConflictAlgorithm.replace);
      // retenção: mantém as 3 mais recentes
      await tx.delete('menu_snapshot',
          where:
              'versao NOT IN (SELECT versao FROM menu_snapshot ORDER BY versao DESC LIMIT 3)');
    });
  }

  Future<MenuSnapshot?> carregarCorrente() async {
    final v = await versaoCorrente();
    if (v == null) return null;
    final r = await _db
        .query('menu_snapshot', where: 'versao = ?', whereArgs: [v], limit: 1);
    if (r.isEmpty) return null;
    final corpo = jsonDecode(r.first['corpo_json'] as String) as Map;
    return MenuSnapshot.fromPublicadoJson(corpo);
  }
}
