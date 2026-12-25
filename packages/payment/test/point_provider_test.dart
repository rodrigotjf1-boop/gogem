import 'package:gogem_payment/payment.dart';
import 'package:test/test.dart';

/// Gateway Point fake: devolve uma sequência de status ('throw' = erro de rede)
/// e registra se `cancelar` foi chamado (para provar o cancelamento remoto).
/// `aoCancelar` é o que o servidor responde ao cancelamento.
class _FakePointGateway implements PointGateway {
  _FakePointGateway(
    this._statuses, {
    this.criarThrows = false,
    this.recusa,
    this.onStatus,
    this.aoCancelar = 'cancelled',
  });
  final List<String> _statuses;
  final bool criarThrows;
  final PaymentException? recusa;
  final void Function()? onStatus;
  final String aoCancelar;
  int _i = 0;
  bool cancelou = false;

  @override
  Future<PointCharge> criar(PaymentRequest req) async {
    if (recusa != null) throw recusa!;
    if (criarThrows) throw Exception('point down');
    return PointCharge(
      id: 'pt1',
      status: 'pending',
      amountCents: req.amountCents,
      tipo: 'credit',
    );
  }

  @override
  Future<PointCharge> status(String chargeId) async {
    onStatus?.call();
    final s = _i < _statuses.length ? _statuses[_i++] : 'pending';
    if (s == 'throw') throw Exception('net');
    return PointCharge(id: chargeId, status: s, amountCents: 100);
  }

  @override
  Future<PointCharge> cancelar(String chargeId) async {
    cancelou = true;
    if (aoCancelar == 'throw') throw Exception('net');
    return PointCharge(id: chargeId, status: aoCancelar, amountCents: 100);
  }
}

/// Relógio que anda 60 s a cada leitura: o tempo de exibição acaba em poucas voltas.
DateTime Function() _relogioRapido() {
  var t = DateTime(2026, 1, 1);
  return () {
    final atual = t;
    t = t.add(const Duration(seconds: 60));
    return atual;
  };
}

PointProvider _esgotando(_FakePointGateway gw) => PointProvider(
      gw,
      pollInterval: Duration.zero,
      displayTimeout: const Duration(seconds: 60),
      clock: _relogioRapido(),
    );

PaymentRequest _req() => const PaymentRequest(
      orderId: 'order-7',
      amountCents: 8360,
      method: PaymentMethod.credito,
    );

void main() {
  group('PointProvider', () {
    test('emite o desafio e aprova após alguns polls', () async {
      final gw = _FakePointGateway(['pending', 'approved']);
      final p = PointProvider(gw, pollInterval: Duration.zero);
      final eventos = <PaymentEvent>[];
      final sub = p.events.listen(eventos.add);

      final r = await p.start(_req());
      await Future<void>.delayed(Duration.zero);

      expect(r.status, PaymentStatus.approved);
      expect(r.providerTxnId, 'pt1');
      expect(eventos.whereType<PointChallenge>(), isNotEmpty);
      await sub.cancel();
      p.dispose();
    });

    test('erro de rede no polling NÃO derruba: tenta de novo e aprova', () async {
      final gw = _FakePointGateway(['throw', 'throw', 'approved']);
      final p = PointProvider(gw, pollInterval: Duration.zero);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.approved);
      p.dispose();
    });

    test('recusado na maquininha => error', () async {
      final gw = _FakePointGateway(['pending', 'error']);
      final p = PointProvider(gw, pollInterval: Duration.zero);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.error);
      p.dispose();
    });

    test('timeout: aborta e CANCELA a intent remota', () async {
      final gw = _FakePointGateway(const []); // sempre pending
      final p = _esgotando(gw);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.timeout);
      expect(gw.cancelou, isTrue); // não deixou pedido órfão
      // O Mercado Pago não cancela de longe o que a maquininha já mostra: o cliente precisa saber.
      expect(r.message, startsWith('Tempo do pagamento esgotado.'));
      expect(r.message, contains('cancele nela também'));
      p.dispose();
    });

    test('avisa a tela de que está cancelando, e só quando desiste', () async {
      Future<List<String>> etapas(PointProvider p) async {
        final vistas = <String>[];
        final sub = p.events.listen((e) {
          if (e is PaymentStage) vistas.add(e.stage);
        });
        await p.start(_req());
        await Future<void>.delayed(Duration.zero);
        await sub.cancel();
        p.dispose();
        return vistas;
      }

      expect(await etapas(_esgotando(_FakePointGateway(const []))),
          contains(PaymentStage.cancelando));
      expect(
          await etapas(PointProvider(_FakePointGateway(['approved']),
              pollInterval: Duration.zero)),
          isNot(contains(PaymentStage.cancelando)));
    });

    test('F10: timeout mas pagou no fim => approved, NÃO cancela', () async {
      // A re-checagem do _abortar vê 'approved' → finaliza sem cancelar.
      final gw = _FakePointGateway(['approved']);
      final p = _esgotando(gw);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.approved);
      expect(gw.cancelou, isFalse); // dinheiro capturado NÃO vira "cancelado"
      p.dispose();
    });

    test('pagou entre a consulta e o cancelamento => approved', () async {
      // A consulta ainda diz "aguardando"; o cancelamento já responde "pago".
      final gw = _FakePointGateway(const [], aoCancelar: 'approved');
      final p = _esgotando(gw);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.approved);
      expect(r.providerTxnId, 'pt1');
      p.dispose();
    });

    test('consulta sem resposta no timeout: cancela assim mesmo', () async {
      // O servidor não derruba o que foi pago; parar aqui deixava a maquininha pedindo o cartão.
      final gw = _FakePointGateway(['throw']);
      final p = _esgotando(gw);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.timeout);
      expect(gw.cancelou, isTrue);
      p.dispose();
    });

    test('consulta sem resposta, e o cancelamento diz que foi pago => approved',
        () async {
      final gw = _FakePointGateway(['throw'], aoCancelar: 'approved');
      final p = _esgotando(gw);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.approved);
      p.dispose();
    });

    test('nem a consulta nem o cancelamento respondem => vale a desistência',
        () async {
      final gw = _FakePointGateway(['throw'], aoCancelar: 'throw');
      final p = _esgotando(gw);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.timeout);
      p.dispose();
    });

    test('cliente cancelou NA maquininha: não manda cancelar de novo', () async {
      final gw = _FakePointGateway(['pending', 'cancelled']);
      final p = PointProvider(gw, pollInterval: Duration.zero);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.cancelled);
      expect(r.message, 'Pagamento cancelado');
      expect(gw.cancelou, isFalse);
      p.dispose();
    });

    test('o servidor já devolveu o valor (refunded) => cancelled', () async {
      final gw = _FakePointGateway(['pending', 'refunded']);
      final p = PointProvider(gw, pollInterval: Duration.zero);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.cancelled);
      p.dispose();
    });

    test('recusa com o motivo chega inteira a quem chamou', () async {
      const motivo = 'A maquininha está com outra cobrança aberta.';
      final gw = _FakePointGateway(const [],
          recusa: const PaymentRefusedException(motivo));
      final p = PointProvider(gw, pollInterval: Duration.zero);
      await expectLater(
        () => p.start(_req()),
        throwsA(isA<PaymentRefusedException>()
            .having((e) => e.message, 'message', motivo)),
      );
      p.dispose();
    });

    test('cancelar() encerra e cancela a intent remota', () async {
      late PointProvider p;
      final gw = _FakePointGateway(['pending', 'pending'],
          onStatus: () => p.cancelar());
      p = PointProvider(gw, pollInterval: Duration.zero);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.cancelled);
      expect(gw.cancelou, isTrue);
      expect(r.message, startsWith('Pagamento cancelado.'));
      p.dispose();
    });

    test('falha ao acionar a maquininha => PaymentCommunicationException', () async {
      final gw = _FakePointGateway(const [], criarThrows: true);
      final p = PointProvider(gw, pollInterval: Duration.zero);
      expect(() => p.start(_req()),
          throwsA(isA<PaymentCommunicationException>()));
      p.dispose();
    });

    test('capabilities: cancelamento e parcelado, sem pix', () {
      final p = PointProvider(_FakePointGateway(const []));
      expect(p.capabilities.cancelamento, isTrue);
      expect(p.capabilities.parcelado, isTrue);
      expect(p.capabilities.pix, isFalse);
      p.dispose();
    });
  });
}
