import 'dart:typed_data';
import 'commands.dart';

/// Builder de cupom ESC/POS (não-fiscal). Texto em CP850 (acentos PT-BR).
class EscPosBuilder {
  final BytesBuilder _b = BytesBuilder();

  EscPosBuilder() {
    _b.add(Cmd.init);
    _b.add(Cmd.cp850);
  }

  static const _mapa = {
    'á':0xA0,'à':0x85,'â':0x83,'ã':0xC6,'é':0x82,'ê':0x88,'í':0xA1,
    'ó':0xA2,'ô':0x93,'õ':0xE4,'ú':0xA3,'ç':0x87,
    'Á':0xB5,'À':0xB7,'Â':0xB6,'Ã':0xC7,'É':0x90,'Ê':0xD2,'Í':0xD6,
    'Ó':0xE0,'Ô':0xE2,'Õ':0xE5,'Ú':0xE9,'Ç':0x80,'º':0xA7,'ª':0xA6,
  };

  Uint8List _cp850(String s) {
    final out = <int>[];
    for (final ch in s.split('')) {
      final c = ch.codeUnitAt(0);
      if (c < 0x80) {
        out.add(c);
      } else {
        out.add(_mapa[ch] ?? 0x3F); // '?' para o que não mapear
      }
    }
    return Uint8List.fromList(out);
  }

  /// [inverso] imprime em letra branca no fundo preto — o destaque mais forte que a
  /// impressora térmica tem. Para a tarja ocupar o papel inteiro, ver [tarja].
  EscPosBuilder texto(String s,
      {bool negrito = false, int tamanho = 1, bool centro = false, bool inverso = false}) {
    _b.add(centro ? Cmd.alignCenter : Cmd.alignLeft);
    if (negrito) _b.add(Cmd.boldOn);
    if (tamanho > 1) _b.add(Cmd.size(tamanho, tamanho));
    if (inverso) _b.add(Cmd.inversoOn);
    _b.add(_cp850(s));
    // Desliga ANTES do avanço: o resto do papel continua branco mesmo se a linha seguinte
    // não disser nada sobre o destaque.
    if (inverso) _b.add(Cmd.inversoOff);
    _b.add(Uint8List.fromList([0x0A]));
    if (tamanho > 1) _b.add(Cmd.size(1, 1));
    if (negrito) _b.add(Cmd.boldOff);
    return this;
  }

  /// Tarja preta de um lado ao outro do papel, com o texto em branco no meio.
  ///
  /// O texto TEM de caber na linha: em letra dupla cabem 21 letras, em tripla 14 — o que
  /// passa disso a impressora quebra no meio da palavra ("PARA S / ER PRODUZIDO"). Por isso
  /// quem não cabe em [tamanho] desce de tamanho sozinho, até caber.
  EscPosBuilder tarja(String s, {int tamanho = 2, int cols = 42}) {
    var t = tamanho;
    while (t > 1 && s.length > cols ~/ t) {
      t--;
    }
    final largura = cols ~/ t;
    final sobra = largura - s.length;
    final esquerda = sobra > 0 ? sobra ~/ 2 : 0;
    final direita = sobra > 0 ? sobra - esquerda : 0;
    return texto('${' ' * esquerda}$s${' ' * direita}',
        negrito: true, tamanho: t, centro: true, inverso: true);
  }

  /// Texto corrido, quebrado ENTRE as palavras. A impressora sozinha quebra na coluna 42, no
  /// meio da palavra que estiver lá.
  EscPosBuilder paragrafo(String s, {bool centro = false, int cols = 42}) {
    var linhaAtual = '';
    for (final palavra in s.split(RegExp(r'\s+')).where((p) => p.isNotEmpty)) {
      final junto = linhaAtual.isEmpty ? palavra : '$linhaAtual $palavra';
      if (junto.length > cols && linhaAtual.isNotEmpty) {
        texto(linhaAtual, centro: centro);
        linhaAtual = palavra;
      } else {
        linhaAtual = junto;
      }
    }
    return linhaAtual.isEmpty ? this : texto(linhaAtual, centro: centro);
  }

  EscPosBuilder linha([String ch = '-', int cols = 42]) => texto(ch * cols);

  /// item alinhado: nome à esquerda, valor à direita (largura padrão 42 col).
  EscPosBuilder itemValor(String nome, String valor, {int cols = 42}) {
    final espaco = cols - nome.length - valor.length;
    return texto(espaco > 0 ? '$nome${' ' * espaco}$valor' : '$nome $valor');
  }

  /// QR Code DESENHADO, centralizado (GS ( k, modelo 2, correcao M).
  ///
  /// Os dados vao em ASCII puro, NAO em CP850: o conteudo e uma URL (a da consulta da
  /// NFC-e). Passar pelo mapa de acentos trocaria qualquer byte >= 0x80 por '?' e o QR
  /// apontaria para um endereco que nao existe - um erro que so aparece quando alguem
  /// tenta consultar a nota, longe do caixa.
  EscPosBuilder qr(String dados, {int modulo = 6}) {
    final d = <int>[];
    for (final c in dados.codeUnits) {
      if (c < 0x80) d.add(c);
    }
    if (d.isEmpty) return this;
    _b.add(Cmd.alignCenter);
    _b.add(Cmd.qrModelo);
    _b.add(Cmd.qrTamanho(modulo));
    _b.add(Cmd.qrCorrecaoM);
    _b.add(Cmd.qrDados(d));
    _b.add(Cmd.qrImprimir);
    _b.add(Uint8List.fromList([0x0A]));
    _b.add(Cmd.alignLeft);
    return this;
  }

  EscPosBuilder corte() {
    _b.add(Cmd.feed3);
    _b.add(Cmd.cut);
    return this;
  }

  Uint8List build() => _b.toBytes();
}
