import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Há quanto tempo o app está aberto e há quanto tempo ninguém toca na tela.
///
/// Conta num relógio que só anda para a frente: o do aparelho pode ser acertado pela rede no meio
/// do dia, e a conta daria "parado há 10 horas" com um cliente na frente.
class UsoDoTotem {
  UsoDoTotem([Duration Function()? agora]) : _agora = agora ?? _relogio {
    _abriu = _agora();
  }

  static final _cronometro = Stopwatch()..start();
  static Duration _relogio() => _cronometro.elapsed;

  final Duration Function() _agora;
  late final Duration _abriu;
  Duration? _ultimoToque;

  void tocou() => _ultimoToque = _agora();

  Duration get abertoHa => _agora() - _abriu;

  /// `null` = ninguém tocou desde que o app abriu.
  Duration? get semToqueHa {
    final u = _ultimoToque;
    return u == null ? null : _agora() - u;
  }
}

final usoDoTotemProvider = Provider<UsoDoTotem>((ref) => UsoDoTotem());
