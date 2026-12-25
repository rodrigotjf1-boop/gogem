import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:gogem_kiosk/data/api/gogem_api.dart';
import 'package:gogem_kiosk/domain/payment/payment_provider.dart';
import 'package:gogem_payment/payment.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

/// Cabeçalho case-insensitive (o http normaliza a caixa ao enviar).
String? _h(Map<String, String> headers, String nome) {
  for (final e in headers.entries) {
    if (e.key.toLowerCase() == nome.toLowerCase()) return e.value;
  }
  return null;
}

http.Response _json(Object body, [int status = 200]) => http.Response(
    jsonEncode(body), status,
    headers: {'content-type': 'application/json; charset=utf-8'});

void main() {
  test('pareado: envia X-Device-Token e NÃO o Bearer', () async {
    Map<String, String>? headers;
    final api = GogemApi(
      baseUrl: 'http://t/api/v1',
      bearer: 'jwt-dev',
      deviceToken: 'devtok',
      client: MockClient((req) async {
        headers = req.headers;
        return _json({'atualizado': false});
      }),
    );
    await api.getCatalogoPublicado(desde: 1);
    expect(_h(headers!, 'X-Device-Token'), 'devtok');
    expect(_h(headers!, 'Authorization'), isNull);
  });

  test('sem pareamento: cai no Bearer JWT de dev', () async {
    Map<String, String>? headers;
    final api = GogemApi(
      baseUrl: 'http://t/api/v1',
      bearer: 'jwt-dev',
      client: MockClient((req) async {
        headers = req.headers;
        return _json({'atualizado': false});
      }),
    );
    await api.getCatalogoPublicado(desde: 1);
    expect(_h(headers!, 'Authorization'), 'Bearer jwt-dev');
    expect(_h(headers!, 'X-Device-Token'), isNull);
  });

  test('parear troca o código de 6 dígitos por token + destino', () async {
    final api = GogemApi(
      baseUrl: 'http://t/api/v1',
      bearer: '',
      client: MockClient((req) async {
        expect(req.url.path, endsWith('/publico/dispositivos/parear'));
        expect(jsonDecode(req.body)['codigo'], '123456');
        return _json({
          'token': 'abc123def',
          'nome': 'Totem entrada',
          'apiBase': 'https://192.168.0.50:3002/api/v1',
        });
      }),
    );
    final r = await api.parear('123456');
    expect(r.token, 'abc123def');
    expect(r.apiBase, 'https://192.168.0.50:3002/api/v1');
  });

  // Loja SEM servidor local: a nuvem não manda destino e o totem segue no host do
  // build. É o comportamento de hoje, e ele não pode quebrar com o campo novo.
  test('parear sem apiBase mantém o totem na nuvem', () async {
    for (final corpo in [
      {'token': 'tok', 'nome': 'Totem'},
      {'token': 'tok', 'nome': 'Totem', 'apiBase': null},
      {'token': 'tok', 'nome': 'Totem', 'apiBase': '   '},
    ]) {
      final api = GogemApi(
        baseUrl: 'http://t/api/v1',
        bearer: '',
        client: MockClient((_) async => _json(corpo)),
      );
      final r = await api.parear('123456');
      expect(r.token, 'tok');
      expect(r.apiBase, isNull);
    }
  });

  test('parear com código inválido lança GogemApiException', () async {
    final api = GogemApi(
      baseUrl: 'http://t/api/v1',
      bearer: '',
      client: MockClient((_) async => _json({'message': 'inválido'}, 400)),
    );
    expect(() => api.parear('000000'), throwsA(isA<GogemApiException>()));
  });

  group('a senha que a loja deu', () {
    test('sai com a letra da série, venha ela pronta (nuvem) ou à parte (servidor)', () {
      expect(senhaDaResposta({'senha': 'T-5'}), 'T-5');
      expect(senhaDaResposta({'senha': 5, 'senhaPrefixo': 'T'}), 'T-5');
      expect(senhaDaResposta({'senha': 'T-5', 'senhaPrefixo': 'T'}), 'T-5');
      expect(senhaDaResposta({'senha': 107}), '107'); // loja de versão antiga
      expect(senhaDaResposta({'senha': 5, 'senhaPrefixo': null}), '5');
    });

    test('sem senha na resposta não inventa uma', () {
      for (final r in <Map<String, dynamic>>[
        {},
        {'senha': null},
        {'senha': ''},
        {'senha': null, 'senhaPrefixo': 'T'},
      ]) {
        expect(senhaDaResposta(r), isNull, reason: '$r');
      }
    });

    test('numeroDaSenha: só o número, para os campos numéricos da API', () {
      expect(numeroDaSenha('T-5'), 5);
      expect(numeroDaSenha('007'), 7);
      expect(numeroDaSenha(null), isNull);
      expect(numeroDaSenha('T-'), isNull);
    });
  });

  group('antes de cobrar e ao desistir', () {
    GogemApi api(Future<http.Response> Function(http.Request) servidor) => GogemApi(
        baseUrl: 'http://t/api/v1',
        bearer: '',
        deviceToken: 'tok',
        client: MockClient(servidor));

    test('conferirVenda: manda os itens e o total, e lê a resposta', () async {
      http.Request? pedido;
      final r = await api((req) async {
        pedido = req;
        return _json({'confere': false, 'motivo': ' mudou ', 'tentarDeNovo': true});
      }).conferirVenda(itens: [
        {'codigoPdv': '301', 'quantidade': 1}
      ], totalCentavos: 700);
      expect(pedido!.url.path, '/api/v1/vendas/conferir');
      expect(jsonDecode(pedido!.body), {
        'itens': [
          {'codigoPdv': '301', 'quantidade': 1}
        ],
        'totalCentavos': 700,
      });
      expect((r.confere, r.motivo, r.tentarDeNovo), (false, 'mudou', true));
    });

    test('conferirVenda: o que não se entende LANÇA — nunca vira "não pode vender"', () async {
      for (final resposta in [
        http.Response('{}', 200),
        http.Response('[]', 200),
        http.Response(jsonEncode({'confere': 'sim'}), 200),
        http.Response('nada', 404),
        http.Response('erro', 503),
      ]) {
        await expectLater(
            api((_) async => resposta).conferirVenda(itens: [], totalCentavos: 1),
            throwsA(isA<GogemApiException>()),
            reason: '${resposta.statusCode} ${resposta.body}');
      }
    });

    test('pixCancelar e pointCancelar devolvem o que valeu; o erro do servidor lança', () async {
      final pedidos = <http.Request>[];
      final ok = api((req) async {
        pedidos.add(req);
        return _json({'chargeId': 'c1', 'id': 'c1', 'status': 'approved', 'amountCents': 700});
      });
      expect((await ok.pixCancelar('c1')).status, 'approved');
      expect((await ok.pointCancelar('c1')).status, 'approved');
      expect(pedidos.map((p) => p.url.path), [
        '/api/v1/pagamentos/pix/c1/cancelar',
        '/api/v1/pagamentos/point/c1/cancelar',
      ]);
      // Diz ao servidor que este app conclui a venda paga no último segundo — o antigo não
      // ouvia a resposta, e para ele o servidor devolve o dinheiro.
      expect(jsonDecode(pedidos[1].body), {'aceitaAprovado': true});

      final fora = api((_) async => http.Response('fora', 502));
      await expectLater(fora.pixCancelar('c1'), throwsA(isA<GogemApiException>()));
      await expectLater(fora.pointCancelar('c1'), throwsA(isA<GogemApiException>()));
    });

    test('maquininha: o que o servidor escreveu para o cliente chega à tela; o resto não', () async {
      Future<Object?> erroAoCobrar(http.Response r) async {
        try {
          await HttpPointGateway(api((_) async => r)).criar(const PaymentRequest(
              orderId: 'u1', amountCents: 700, method: PaymentMethod.credito));
          return null;
        } catch (e) {
          return e;
        }
      }

      const texto = 'A maquininha está com outra cobrança aberta.';
      for (final s in [409, 502, 503]) {
        final e = await erroAoCobrar(_json({'message': texto}, s));
        expect(e, isA<PaymentRefusedException>(), reason: '$s');
        expect((e! as PaymentRefusedException).message, texto);
      }
      // Página de erro da hospedagem, ou aviso técnico: não é texto para o cliente.
      expect(await erroAoCobrar(http.Response('<html>bad gateway</html>', 502)),
          isA<GogemApiException>());
      expect(await erroAoCobrar(_json({'message': 'orderId must be a UUID'}, 400)),
          isA<GogemApiException>());
    });
  });

  group('resultado fiscal (Regem #574)', () {
    test('estornarPagamento: POST /pagamentos/estorno e devolve o `estorno`',
        () async {
      http.Request? pedido;
      final api = GogemApi(
        baseUrl: 'http://t/api/v1',
        bearer: '',
        deviceToken: 'tok',
        client: MockClient((req) async {
          pedido = req;
          return _json({
            'pedidoId': 'p1',
            'estorno': {'feito': true, 'meio': 'pix', 'valorCentavos': 700}
          });
        }),
      );
      final e = await api.estornarPagamento(
          orderId: 'u1', motivo: 'NFC-e não emitida', etapa: 'rejeitada', senha: 42);
      expect(pedido!.url.path, '/api/v1/pagamentos/estorno');
      expect(jsonDecode(pedido!.body),
          {'orderId': 'u1', 'motivo': 'NFC-e não emitida', 'etapa': 'rejeitada', 'senha': 42});
      expect(e['feito'], isTrue);
    });

    test('texto comprido sai cortado no limite do servidor (acima dele é 400 e se perde tudo)',
        () async {
      final corpos = <String, Map<String, dynamic>>{};
      final api = GogemApi(
        baseUrl: 'http://t/api/v1',
        bearer: '',
        deviceToken: 'tok',
        client: MockClient((req) async {
          corpos[req.url.path] = jsonDecode(req.body) as Map<String, dynamic>;
          return _json({'ok': true}, 201);
        }),
      );
      final comprido = 'x' * 5300;
      await api.reportarFalha({'idempotencyKey': 'u1'}, motivo: comprido);
      await api.estornarPagamento(orderId: 'u1', motivo: comprido);
      await api.reportarErro(mensagem: comprido, detalhe: comprido);
      expect(corpos['/api/v1/telemetria/evento']!['mensagem'], hasLength(500));
      expect(corpos['/api/v1/telemetria/evento']!['detalhe'], hasLength(4000));
      expect(corpos['/api/v1/vendas/falha']!['motivo'], hasLength(500));
      expect(corpos['/api/v1/vendas/falha']!['idempotencyKey'], 'u1');
      expect(corpos['/api/v1/pagamentos/estorno']!['motivo'], hasLength(500));
      // O curto vai inteiro.
      await api.reportarFalha({'idempotencyKey': 'u1'}, motivo: 'sem rede');
      expect(corpos['/api/v1/vendas/falha']!['motivo'], 'sem rede');
    });

    test('estornarPagamento: erro do servidor LANÇA (quem chama decide se fica pendente)',
        () async {
      final api = GogemApi(
        baseUrl: 'http://t/api/v1',
        bearer: '',
        deviceToken: 'tok',
        client: MockClient((_) async => http.Response('bad gateway', 502)),
      );
      expect(api.estornarPagamento(orderId: 'u1', motivo: 'x'),
          throwsA(isA<GogemApiException>().having((e) => e.status, 'status', 502)));
    });

    test('falhaImpressao: POST /vendas/:id/falha-impressao com o motivo', () async {
      http.Request? pedido;
      final api = GogemApi(
        baseUrl: 'http://t/api/v1',
        bearer: '',
        deviceToken: 'tok',
        client: MockClient((req) async {
          pedido = req;
          return _json({'ok': true, 'notaCancelada': true, 'cancelamentoPendente': false}, 201);
        }),
      );
      final r = await api.falhaImpressao('ped-1', 'sem papel');
      expect(pedido!.url.path, '/api/v1/vendas/ped-1/falha-impressao');
      expect(jsonDecode(pedido!.body), {'motivo': 'sem papel'});
      expect(r['ok'], isTrue);
    });

    test('GogemApiException.motivo limpa a mensagem do Nest', () {
      expect(
          GogemApiException(422, jsonEncode({'message': 'O sistema da loja recusou a venda: X9'}))
              .motivo,
          'O sistema da loja recusou a venda: X9');
      expect(GogemApiException(400, jsonEncode({'message': ['a', 'b']})).motivo, 'a; b');
      expect(GogemApiException(502, 'bad gateway').motivo, 'bad gateway');
    });

    test('recusa definitiva = 400/422; o resto se reenvia', () {
      expect(recusaDefinitiva(400), isTrue);
      expect(recusaDefinitiva(422), isTrue);
      for (final s in [401, 403, 404, 408, 409, 429, 500, 502, 503]) {
        expect(recusaDefinitiva(s), isFalse, reason: '$s');
      }
    });
  });
}
