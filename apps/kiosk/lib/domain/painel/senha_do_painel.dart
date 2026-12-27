import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';

/// A senha do painel que a loja definiu (painel web, Auto atendimentos). O totem recebe
/// só o resumo dela, na sincronização, e confere aqui o que foi digitado — com ou sem
/// internet.
class SenhaDoPainel {
  const SenhaDoPainel._(this._sal, this._iteracoes, this._resumo);
  final List<int> _sal;
  final int _iteracoes;
  final List<int> _resumo;

  /// A senha da loja tem sempre 6 números: o teclado confere no 6º toque.
  static const digitos = 6;

  /// Nulo quando não dá para usar. O teto das iterações é para uma resposta errada não
  /// congelar a tela na hora de conferir.
  static SenhaDoPainel? deJson(Object? j) {
    if (j is! Map) return null;
    final sal = _bytes(j['sal']);
    final resumo = _bytes(j['resumo']);
    final iteracoes = j['iteracoes'];
    if (sal == null || sal.isEmpty || resumo?.length != 32) return null;
    if (iteracoes is! int || iteracoes < 1 || iteracoes > 50000) return null;
    return SenhaDoPainel._(sal, iteracoes, resumo!);
  }

  static List<int>? _bytes(Object? v) {
    if (v is! String) return null;
    try {
      return base64.decode(v);
    } on FormatException {
      return null;
    }
  }

  /// PBKDF2-HMAC-SHA256 (RFC 8018) de um bloco só: o resumo tem os 32 bytes do SHA-256.
  bool confere(String digitada) {
    final hmac = Hmac(sha256, utf8.encode(digitada));
    var volta = hmac.convert([..._sal, 0, 0, 0, 1]).bytes;
    final conta = [...volta];
    for (var i = 1; i < _iteracoes; i++) {
      volta = hmac.convert(volta).bytes;
      for (var b = 0; b < conta.length; b++) {
        conta[b] ^= volta[b];
      }
    }
    return listEquals(conta, _resumo);
  }
}
