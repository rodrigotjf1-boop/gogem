import 'package:gogem_payment/payment.dart';
import 'package:test/test.dart';

/// Gateway PIX fake: devolve uma sequência de status ('throw' = erro de rede). `aoCancelar` é a
/// resposta do cancelamento, e `cancelados` diz quais cobranças foram canceladas de verdade.
class _FakePixGateway implements PixGateway {
  _FakePixGateway(
    this._statuses, {
    this.criarThrows = false,
    this.recusa,
    this.onStatus,
    this.onCancelar,
    this.aoCancelar = 'cancelled',
  });
  final List<String> _statuses;
  final bool criarThrows;
  final PaymentException? recusa;
  final void Function()? onStatus;
  final Future<void> Function()? onCancelar;
  final String aoCancelar;
  final List<String> cancelados = [];
  int _i = 0;

  @override
  Future<PixCharge> cancelar(String chargeId) async {
    cancelados.add(chargeId);
    await onCancelar?.call();
    if (aoCancelar == 'throw') throw Exception('net');
    return PixCharge(id: chargeId, status: aoCancelar, amountCents: 100);
  }

  @override
  Future<PixCharge> criar(PaymentRequest req) async {
    if (recusa != null) throw recusa!;
    if (criarThrows) throw Exception('psp down');
    return PixCharge(
      id: 'chg1',
      status: 'pending',
      amountCents: req.amountCents,
      copiaECola: '00020126BR.GOV.BCB.PIX...6304ABCD',
    );
  }

  @override
  Future<PixCharge> status(String chargeId) async {
    onStatus?.call();
    final s = _i < _statuses.length ? _statuses[_i++] : 'pending';
    if (s == 'throw') throw Exception('net');
    return PixCharge(id: chargeId, status: s, amountCents: 100);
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

PaymentRequest _req() => const PaymentRequest(
      orderId: 'order-9',
      amountCents: 8360,
      method: PaymentMethod.pix,
    );

void main() {
  group('PixProvider', () {
    test('emite o QR e aprova após alguns polls', () async {
      final gw = _FakePixGateway(['pending', 'pending', 'approved']);
      final p = PixProvider(gw, pollInterval: Duration.zero);
      final eventos = <PaymentEvent>[];
      final sub = p.events.listen(eventos.add);

      final r = await p.start(_req());
      await Future<void>.delayed(Duration.zero);

      expect(r.status, PaymentStatus.approved);
      expect(r.providerTxnId, 'chg1');
      expect(eventos.whereType<PixChallenge>(), isNotEmpty);
      final desafio = eventos.whereType<PixChallenge>().first;
      expect(desafio.copiaECola, contains('BR.GOV.BCB.PIX'));
      await sub.cancel();
      p.dispose();
    });

    test('erro de rede no polling NÃO derruba: tenta de novo e aprova', () async {
      final gw = _FakePixGateway(['throw', 'throw', 'approved']);
      final p = PixProvider(gw, pollInterval: Duration.zero);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.approved);
      p.dispose();
    });

    test('expirado no PSP => timeout', () async {
      final gw = _FakePixGateway(['pending', 'expired']);
      final p = PixProvider(gw, pollInterval: Duration.zero);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.timeout);
      p.dispose();
    });

    test('timeout de exibição => timeout, e o QR deixa de valer', () async {
      final gw = _FakePixGateway(const []); // sempre pending
      final p = PixProvider(
        gw,
        pollInterval: Duration.zero,
        displayTimeout: const Duration(seconds: 180),
        clock: _relogioRapido(),
      );
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.timeout);
      // Sem isto o cliente ainda pagava o QR com o totem já noutro pedido.
      expect(gw.cancelados, ['chg1']);
      p.dispose();
    });

    test('pagou no último segundo: a resposta do cancelamento conclui a venda',
        () async {
      final gw = _FakePixGateway(const [], aoCancelar: 'approved');
      final p = PixProvider(
        gw,
        pollInterval: Duration.zero,
        displayTimeout: const Duration(seconds: 60),
        clock: _relogioRapido(),
      );
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.approved);
      expect(r.providerTxnId, 'chg1');
      p.dispose();
    });

    test('avisa a tela ANTES de esperar o servidor: o QR não fica pagável à vista',
        () async {
      final etapas = <String>[];
      var avisadoAoCancelar = false;
      final gw = _FakePixGateway(const [], onCancelar: () async {
        await Future<void>.delayed(Duration.zero); // o aviso chega à tela
        avisadoAoCancelar = etapas.contains(PaymentStage.cancelando);
      });
      final p = PixProvider(
        gw,
        pollInterval: Duration.zero,
        displayTimeout: const Duration(seconds: 60),
        clock: _relogioRapido(),
      );
      final sub = p.events.listen((e) {
        if (e is PaymentStage) etapas.add(e.stage);
      });
      await p.start(_req());
      expect(avisadoAoCancelar, isTrue);
      await sub.cancel();
      p.dispose();
    });

    test('cancelamento sem resposta: vale a desistência', () async {
      final gw = _FakePixGateway(const [], aoCancelar: 'throw');
      final p = PixProvider(
        gw,
        pollInterval: Duration.zero,
        displayTimeout: const Duration(seconds: 60),
        clock: _relogioRapido(),
      );
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.timeout);
      expect(r.message, 'Tempo do PIX esgotado');
      p.dispose();
    });

    test('o servidor já devolveu o valor (refunded) => cancelled', () async {
      final gw = _FakePixGateway(['pending', 'refunded']);
      final p = PixProvider(gw, pollInterval: Duration.zero);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.cancelled);
      p.dispose();
    });

    test('recusa com o motivo chega inteira a quem chamou', () async {
      final gw = _FakePixGateway(const [],
          recusa: const PaymentRefusedException('PIX indisponível agora.'));
      final p = PixProvider(gw, pollInterval: Duration.zero);
      await expectLater(
        () => p.start(_req()),
        throwsA(isA<PaymentRefusedException>()
            .having((e) => e.message, 'message', 'PIX indisponível agora.')),
      );
      p.dispose();
    });

    test('falha ao gerar o PIX => PaymentCommunicationException', () async {
      final gw = _FakePixGateway(const [], criarThrows: true);
      final p = PixProvider(gw, pollInterval: Duration.zero);
      expect(() => p.start(_req()),
          throwsA(isA<PaymentCommunicationException>()));
      p.dispose();
    });

    test('cancelar() no meio do polling => cancelled', () async {
      late PixProvider p;
      final gw = _FakePixGateway(['pending', 'pending'],
          onStatus: () => p.cancelar());
      p = PixProvider(gw, pollInterval: Duration.zero);
      final r = await p.start(_req());
      expect(r.status, PaymentStatus.cancelled);
      expect(r.message, 'Pagamento cancelado');
      expect(gw.cancelados, ['chg1']);
      p.dispose();
    });
  });
}
