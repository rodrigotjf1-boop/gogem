import 'dart:async';
import 'dart:convert';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:sqflite/sqflite.dart';
import '../../data/catalog/catalog_sync.dart';
import '../../domain/painel/senha_do_painel.dart';

/// A senha da loja, como veio na última sincronização. Nula = a loja não definiu a dela.
final senhaDoPainelProvider = FutureProvider<SenhaDoPainel?>((ref) async {
  ref.watch(catalogSyncProvider.select((s) => s.ultimaSync)); // recarga por sync
  final repo = await ref.watch(catalogRepositoryProvider.future);
  return repo.carregarSenhaDoPainel();
});

/// Os erros da porta no banco do totem: reiniciar o app não zera a conta.
class MemoriaDaPorta {
  MemoriaDaPorta(this._banco);
  final Future<Database> Function() _banco;
  static const _chave = 'porta_do_painel';

  Future<({int erros, bool travada})> ler() async {
    try {
      final db = await _banco();
      final r = await db.query('kv', where: 'chave = ?', whereArgs: [_chave]);
      if (r.isNotEmpty) {
        final j = jsonDecode(r.first['valor'] as String) as Map;
        return (erros: j['erros'] as int, travada: j['travada'] == true);
      }
    } catch (_) {
      // Sem a conta de antes, começa outra: a senha continua sendo pedida.
    }
    return (erros: 0, travada: false);
  }

  Future<void> gravar(int erros, {required bool travada}) async {
    try {
      final db = await _banco();
      await db.insert(
        'kv',
        {
          'chave': _chave,
          'valor': jsonEncode({'erros': erros, 'travada': travada}),
        },
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
    } catch (_) {
      // A conta segue na memória até o app fechar.
    }
  }
}

final memoriaDaPortaProvider = Provider<MemoriaDaPorta>(
    (ref) => MemoriaDaPorta(() => ref.read(databaseProvider.future)));

class Porta {
  const Porta({this.pronta = false, this.erros = 0, this.espera = 0});

  /// Já leu os erros de antes de o app abrir.
  final bool pronta;
  final int erros;

  /// Segundos até aceitar outra tentativa.
  final int espera;
  bool get livre => pronta && espera == 0;
}

/// A cada 5 erros seguidos, a porta do painel trava por 1, 2, 4, 8 e, daí em diante, 15
/// minutos. A espera é contada aqui, e não pela hora do aparelho, que pode estar errada:
/// o totem reiniciado no meio dela começa a mesma espera de novo.
class PortaNotifier extends Notifier<Porta> {
  static const _errosPorTrava = 5;
  static const _minutos = [1, 2, 4, 8, 15];
  Timer? _relogio;

  MemoriaDaPorta get _memoria => ref.read(memoriaDaPortaProvider);

  @override
  Porta build() {
    ref.onDispose(() => _relogio?.cancel());
    unawaited(_carregar());
    return const Porta();
  }

  Future<void> _carregar() async {
    final antes = await _memoria.ler();
    state = Porta(pronta: true, erros: antes.erros);
    if (antes.travada) _travar();
  }

  Future<void> errou() async {
    state = Porta(pronta: true, erros: state.erros + 1);
    final travada = state.erros % _errosPorTrava == 0;
    if (travada) _travar();
    await _memoria.gravar(state.erros, travada: travada);
  }

  Future<void> acertou() async {
    if (state.erros == 0) return;
    state = const Porta(pronta: true);
    await _memoria.gravar(0, travada: false);
  }

  void _travar() {
    final vez = (state.erros ~/ _errosPorTrava).clamp(1, _minutos.length);
    state = Porta(
        pronta: true, erros: state.erros, espera: _minutos[vez - 1] * 60);
    _relogio?.cancel();
    _relogio = Timer.periodic(const Duration(seconds: 1), (relogio) {
      state =
          Porta(pronta: true, erros: state.erros, espera: state.espera - 1);
      if (state.espera > 0) return;
      relogio.cancel();
      unawaited(_memoria.gravar(state.erros, travada: false));
    });
  }
}

final portaDoPainelProvider =
    NotifierProvider<PortaNotifier, Porta>(PortaNotifier.new);
