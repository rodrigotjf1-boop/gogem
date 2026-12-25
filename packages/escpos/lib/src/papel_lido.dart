/// Uma linha do papel como a impressora a desenha.
class LinhaDoPapel {
  const LinhaDoPapel(this.texto, {this.tamanho = 1, this.inverso = false});
  final String texto;

  /// 1 = letra normal, 2 = dupla, 3 = tripla.
  final int tamanho;

  /// Letra branca no fundo preto.
  final bool inverso;

  /// Quantas colunas a linha ocupa. No papel de 80 mm cabem 42: o que passa disso a impressora
  /// quebra onde estiver, no meio da palavra.
  int get colunas => texto.length * tamanho;

  @override
  String toString() => '${inverso ? '[preto] ' : ''}${tamanho}x "$texto"';
}

const _deCp850 = {
  0xA0: 'á', 0x85: 'à', 0x83: 'â', 0xC6: 'ã', 0x82: 'é', 0x88: 'ê', 0xA1: 'í', //
  0xA2: 'ó', 0x93: 'ô', 0xE4: 'õ', 0xA3: 'ú', 0x87: 'ç',
  0xB5: 'Á', 0xB7: 'À', 0xB6: 'Â', 0xC7: 'Ã', 0x90: 'É', 0xD2: 'Ê', 0xD6: 'Í',
  0xE0: 'Ó', 0xE2: 'Ô', 0xE5: 'Õ', 0xE9: 'Ú', 0x80: 'Ç', 0xA7: 'º', 0xA6: 'ª',
};

/// Lê os bytes mandados à impressora e devolve o papel, linha a linha (bancada e testes).
///
/// Procurar a frase nos bytes não vê a linha quebrada: "PAGUE NO CAIXA PARA SER PRODUZIDO" estava
/// inteira neles e saía "PAGUE NO CAIXA PARA S / ER PRODUZIDO" no papel.
List<LinhaDoPapel> lerPapel(List<int> bytes) {
  final papel = <LinhaDoPapel>[];
  final texto = StringBuffer();
  var tamanho = 1, inverso = false;
  var tamanhoDaLinha = 1, inversoDaLinha = false;
  var i = 0;
  int em(int n) => i + n < bytes.length ? bytes[i + n] : 0;
  while (i < bytes.length) {
    switch (bytes[i]) {
      case 0x10: // DLE EOT n — pergunta de estado, não sai no papel
        i += 3;
      case 0x1B: // ESC @ (2 bytes); ESC t/a/E n (3)
        i += em(1) == 0x40 ? 2 : 3;
      case 0x1D:
        switch (em(1)) {
          case 0x21: // GS ! n — tamanho da letra
            tamanho = (em(2) & 0x0F) + 1;
            i += 3;
          case 0x42: // GS B n — branco no preto
            inverso = em(2) == 1;
            i += 3;
          case 0x56: // GS V 66 n — corte
            i += 4;
          case 0x28: // GS ( k — QR Code
            i += 5 + em(3) + em(4) * 256;
          default:
            i += 3;
        }
      case 0x0A:
        papel.add(LinhaDoPapel(texto.toString(),
            tamanho: tamanhoDaLinha, inverso: inversoDaLinha));
        texto.clear();
        tamanhoDaLinha = 1;
        inversoDaLinha = false;
        i++;
      default:
        if (texto.isEmpty) {
          tamanhoDaLinha = tamanho;
          inversoDaLinha = inverso;
        }
        texto.write(_deCp850[bytes[i]] ?? String.fromCharCode(bytes[i]));
        i++;
    }
  }
  return papel;
}
