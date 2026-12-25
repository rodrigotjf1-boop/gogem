import 'package:gogem_escpos/escpos.dart';
import 'package:test/test.dart';

void main() {
  test('builder: init, cp850, acentos, corte', () {
    final b = EscPosBuilder()
        .texto('PÃO COM AÇÚCAR', negrito: true, tamanho: 2, centro: true)
        .itemValor('1x Refri', 'R\$ 7,00')
        .corte()
        .build();
    // começa com ESC @ e ESC t 2
    expect(b.sublist(0, 2), [0x1B, 0x40]);
    expect(b.sublist(2, 5), [0x1B, 0x74, 0x02]);
    // Ã (0xC7) e Ç (0x80) mapeados em CP850, nada de '?' para eles
    expect(b, contains(0xC7));
    expect(b, contains(0x80));
    // termina com feed + corte GS V
    expect(b.sublist(b.length - 4), [0x1D, 0x56, 0x42, 0x10]);
  });

  test('itemValor alinha à direita em 42 colunas', () {
    // NÃO filtrar por faixa de bytes: parâmetros de comandos ESC/POS
    // (ESC @, ESC t, ESC a) são >= 0x20 e contaminariam a "linha".
    final b = EscPosBuilder().itemValor('X', 'Y').build();
    final linhaEsperada = 'X${' ' * 40}Y'; // 1 + 40 espaços + 1 = 42 colunas
    expect(String.fromCharCodes(b), contains('$linhaEsperada\n'));
    // nome+valor maiores que a largura: degrada para separador simples
    final b2 = EscPosBuilder().itemValor('A' * 30, 'B' * 20).build();
    expect(String.fromCharCodes(b2), contains('${'A' * 30} ${'B' * 20}'));
  });

  group('tarja (branco no preto)', () {
    test('liga antes do texto e desliga ANTES de avançar o papel', () {
      final b = EscPosBuilder().tarja('PAGUE').texto('depois').build();
      int acha(List<int> trecho) => List.generate(b.length - trecho.length + 1, (i) => i)
          .indexWhere((i) => List.generate(trecho.length, (j) => b[i + j] == trecho[j]).every((v) => v));
      final liga = acha(Cmd.inversoOn), desliga = acha(Cmd.inversoOff);
      expect(liga, greaterThan(0));
      expect(desliga, greaterThan(liga));
      expect(b[desliga + 3], 0x0A);
      // A linha seguinte sai normal: sem isto o resto do cupom viria inteiro em preto.
      final papel = lerPapel(b);
      expect(papel.map((l) => l.inverso), [true, false]);
    });

    test('vai de um lado ao outro do papel, com o texto no meio', () {
      for (final (texto, tamanho) in [
        ('PAGUE NO CAIXA', 3),
        ('PARA SER PRODUZIDO', 2),
        ('A', 1),
      ]) {
        final l = lerPapel(EscPosBuilder().tarja(texto, tamanho: tamanho).build()).single;
        expect(l.tamanho, tamanho, reason: texto);
        expect(l.colunas, 42, reason: texto);
        expect(l.texto.trim(), texto);
        final esquerda = l.texto.length - l.texto.trimLeft().length;
        final direita = l.texto.length - l.texto.trimRight().length;
        expect((esquerda - direita).abs(), lessThanOrEqualTo(1), reason: texto);
      }
    });

    test('o que não cabe na letra pedida desce de letra, em vez de quebrar a palavra', () {
      LinhaDoPapel tarja(String s, int t) =>
          lerPapel(EscPosBuilder().tarja(s, tamanho: t).build()).single;
      expect(tarja('PARA SER PRODUZIDO', 3).tamanho, 2); // 18 letras: 14 cabem em tripla
      final inteira = tarja('PAGUE NO CAIXA PARA SER PRODUZIDO', 3); // 33 letras
      expect(inteira.tamanho, 1);
      expect(inteira.colunas, lessThanOrEqualTo(42));
    });
  });

  group('paragrafo', () {
    test('quebra ENTRE as palavras e não perde nenhuma', () {
      const frase = 'O estorno do seu pagamento está sendo processado. Se preferir, '
          'fale com um atendente.';
      final papel = lerPapel(EscPosBuilder().paragrafo(frase).build());
      expect(papel.length, greaterThan(1));
      for (final l in papel) {
        expect(l.colunas, lessThanOrEqualTo(42), reason: '$l');
      }
      expect(papel.map((l) => l.texto).join(' '), frase);
    });

    test('linha cheia até a última coluna, palavra maior que o papel e texto vazio', () {
      final cheia = '${'a' * 20} ${'b' * 21}'; // 42 colunas exatas
      expect(lerPapel(EscPosBuilder().paragrafo('$cheia c').build()).map((l) => l.texto),
          [cheia, 'c']);
      expect(lerPapel(EscPosBuilder().paragrafo('oi ${'x' * 60} fim').build()).map((l) => l.texto),
          ['oi', 'x' * 60, 'fim']);
      expect(lerPapel(EscPosBuilder().paragrafo('   ').build()), isEmpty);
    });
  });

  test('lerPapel vê a linha que a impressora quebraria', () {
    // O cupom de antes: a frase inteira nos bytes, e fora do papel em letra dupla.
    final l = lerPapel(EscPosBuilder()
            .texto('PAGUE NO CAIXA PARA SER PRODUZIDO', negrito: true, tamanho: 2, centro: true)
            .build())
        .single;
    expect(l.colunas, 66);
  });
}
