import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/data/catalog/catalog_repository.dart';
import 'package:gogem_kiosk/domain/painel/senha_do_painel.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import 'db_helper.dart';
import 'fixtures.dart';

void main() {
  // O mesmo caso da API (senha-do-painel.spec.ts): o que ela resume, o totem confere.
  test('confere com o resumo que a API faz', () {
    final senha = SenhaDoPainel.deJson(senhaDaLojaFixture)!;
    expect(senha.confere('480617'), isTrue);
    for (final errada in ['480618', '48061', '4806170', '', '000000']) {
      expect(senha.confere(errada), isFalse, reason: errada);
    }
  });

  test('o que não dá para usar é recusado, sem estourar', () {
    for (final ruim in <Object?>[
      null,
      'texto',
      <String, Object?>{},
      {...senhaDaLojaFixture, 'sal': null},
      {...senhaDaLojaFixture, 'sal': ''},
      {...senhaDaLojaFixture, 'sal': '%%%'},
      {...senhaDaLojaFixture, 'resumo': 'AAEC'},
      {...senhaDaLojaFixture, 'iteracoes': 0},
      {...senhaDaLojaFixture, 'iteracoes': '2000'},
      {...senhaDaLojaFixture, 'iteracoes': 900000000},
    ]) {
      expect(SenhaDoPainel.deJson(ruim), isNull, reason: '$ruim');
    }
  });

  group('guardada no totem', () {
    late Database db;
    late CatalogRepository repo;
    setUp(() async {
      db = await novaDbMemoria();
      repo = CatalogRepository(db);
    });
    Future<bool?> abre() async =>
        (await repo.carregarSenhaDoPainel())?.confere('480617');

    test('sem o campo ou ilegível, fica a última; nula, volta a não ter',
        () async {
      expect(await abre(), isNull);
      await repo.salvarPainel({'senha': senhaDaLojaFixture});
      expect(await abre(), isTrue);
      for (final semSenha in <Object?>[
        null, // servidor da loja, API antiga
        <String, Object?>{},
        {'senha': 'texto'},
        {
          'senha': {...senhaDaLojaFixture, 'sal': '%%%'}
        },
      ]) {
        await repo.salvarPainel(semSenha);
        expect(await abre(), isTrue, reason: '$semSenha');
      }
      await repo.salvarPainel({'senha': null});
      expect(await abre(), isNull);
    });

    test('estragada no banco é erro, não "sem senha"', () async {
      await db.insert('kv', {'chave': 'senha_do_painel', 'valor': '{}'});
      await expectLater(repo.carregarSenhaDoPainel(), throwsFormatException);
    });
  });
}
