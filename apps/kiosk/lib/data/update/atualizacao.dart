import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' show ClientException;

import '../../core/kiosk/inatividade_guard.dart';
import '../../core/kiosk/uso_do_totem.dart';
import '../../core/pareamento/device_token.dart';
import '../../core/telemetria/heartbeat.dart';
import '../../core/telemetria/telemetria_reporter.dart';
import '../api/gogem_api.dart';
import 'updater.dart';

/// Em que pé está a atualização do app neste totem.
enum SituacaoDaAtualizacao {
  emDia,

  /// Há versão nova, ainda não baixada.
  disponivel,
  baixando,

  /// Baixada e conferida: espera a hora de entrar.
  pronta,
  instalando,
  falhou,
}

class Atualizacao {
  const Atualizacao({
    this.modo,
    this.situacao = SituacaoDaAtualizacao.emDia,
    this.nova,
    this.detalhe,
  });

  /// `null` = ainda não perguntou ao Android.
  final ModoInstalacao? modo;
  final SituacaoDaAtualizacao situacao;

  /// A versão que falta neste totem.
  final KioskRelease? nova;

  /// Por que não entrou, ou o que ela espera.
  final String? detalhe;

  bool get instalando => situacao == SituacaoDaAtualizacao.instalando;

  /// Vai no sinal de vida (`POST /dispositivos/heartbeat`): é por aqui que a Distribuição vê quem já
  /// recebeu a versão, e que o servidor dá a vez a um totem por loja. O formato é conferido dos dois
  /// lados pelo mesmo arquivo: `apps/api/test/fixtures/sinal-do-totem.json`.
  Map<String, dynamic>? paraOSinal(
      {required Duration ligadoHa, bool pedeVez = false}) {
    final m = modo;
    if (m == null) return null;
    final motivo = detalhe;
    return {
      'modo': switch (m) {
        ModoInstalacao.silencioso => 'silencioso',
        ModoInstalacao.confirmacao => 'confirmacao',
        ModoInstalacao.semPermissao => 'sem_permissao',
        ModoInstalacao.play => 'play',
        ModoInstalacao.indisponivel => 'indisponivel',
      },
      'situacao': switch (situacao) {
        SituacaoDaAtualizacao.emDia => 'em_dia',
        SituacaoDaAtualizacao.disponivel => 'disponivel',
        SituacaoDaAtualizacao.baixando => 'baixando',
        SituacaoDaAtualizacao.pronta => 'pronta',
        SituacaoDaAtualizacao.instalando => 'instalando',
        SituacaoDaAtualizacao.falhou => 'falhou',
      },
      'ligadoHaSeg': ligadoHa.inSeconds,
      if (nova != null) 'versionCode': nova!.versionCode,
      if (motivo != null)
        'detalhe': motivo.length > 200 ? motivo.substring(0, 200) : motivo,
      if (pedeVez) 'pedeVez': true,
    };
  }
}

/// Os prazos da atualização. Os `fromEnvironment` só mudam na prova do emulador
/// (totem-atualiza-sozinho.yml), que não pode esperar 10 minutos por passo.
class TemposDaAtualizacao {
  const TemposDaAtualizacao({
    this.passo = const Duration(
        seconds: int.fromEnvironment('GOGEM_ATUALIZA_PASSO_SEG',
            defaultValue: 60)),
    this.consulta = const Duration(
        seconds: int.fromEnvironment('GOGEM_ATUALIZA_CONSULTA_SEG',
            defaultValue: 30 * 60)),
    this.parado = const Duration(
        seconds: int.fromEnvironment('GOGEM_ATUALIZA_PARADO_SEG',
            defaultValue: 10 * 60)),
    this.paradoNaObrigatoria = const Duration(minutes: 1),
    this.depoisDeFalhar = const Duration(
        seconds: int.fromEnvironment('GOGEM_ATUALIZA_FALHA_SEG',
            defaultValue: 30 * 60)),
    this.aoLigar = const Duration(minutes: 15),
    this.repetirPergunta = const Duration(hours: 3),
  });

  /// De quanto em quanto tempo se olha se já dá para baixar ou instalar.
  final Duration passo;

  /// De quanto em quanto tempo se pergunta ao servidor se há versão nova.
  final Duration consulta;

  /// Sem toque por este tempo, o totem pode sair do ar por 1 minuto.
  final Duration parado;
  final Duration paradoNaObrigatoria;
  final Duration depoisDeFalhar;

  /// Quem ligou o totem ainda está na frente dele: a pergunta do Android pode aparecer.
  final Duration aoLigar;

  /// A pergunta da versão obrigatória (e a conferência na Google Play) volta neste intervalo.
  final Duration repetirPergunta;
}

final temposDaAtualizacaoProvider =
    Provider<TemposDaAtualizacao>((ref) => const TemposDaAtualizacao());

/// Com o totem na tela de descanso e sem venda em andamento: já é hora de instalar?
///
/// O dono do aparelho instala sozinho: basta não haver ninguém usando. Nos demais, o Android cobre
/// a tela com uma pergunta, que não pode aparecer para o cliente: só para quem acabou de ligar o
/// totem, uma vez. A versão obrigatória é a exceção.
@visibleForTesting
bool horaDeInstalar({
  required ModoInstalacao modo,
  required bool obrigatoria,
  required Duration abertoHa,
  required Duration? semToqueHa,
  required Duration? perguntouHa,
  TemposDaAtualizacao tempos = const TemposDaAtualizacao(),
}) {
  final parado = semToqueHa == null ||
      semToqueHa >= (obrigatoria ? tempos.paradoNaObrigatoria : tempos.parado);
  switch (modo) {
    case ModoInstalacao.silencioso:
      return parado;
    case ModoInstalacao.confirmacao:
      if (obrigatoria) {
        return parado &&
            (perguntouHa == null || perguntouHa >= tempos.repetirPergunta);
      }
      return perguntouHa == null &&
          semToqueHa == null &&
          abertoHa <= tempos.aoLigar;
    case ModoInstalacao.semPermissao:
    case ModoInstalacao.play:
    case ModoInstalacao.indisponivel:
      return false;
  }
}

/// O totem procura a versão nova, baixa e instala sozinho, sem interromper cliente nem venda.
///
/// Um passo por minuto: consulta a cada 30 min, baixa só no descanso e instala quando ninguém usa o
/// totem. No totem que é dono do aparelho, antes de sair do ar ele pede a vez ao servidor (no sinal
/// de vida): um por loja, e os outros esperam o primeiro voltar funcionando.
class AtualizacaoNotifier extends Notifier<Atualizacao> {
  Timer? _timer;
  bool _passando = false;
  Future<void> _anterior = Future.value();
  bool Function() _noDescanso = () => false;

  Duration? _proximaConsulta;
  Duration? _esperaDaFalha;
  Duration? _perguntouEm;
  Duration? _conferiuNaPlayEm;

  /// O que já está no disco, conferido (a soma de 45 MB não se refaz a cada minuto).
  File? _apk;
  String? _somaDoApk;
  bool _arquivosApagados = false;
  final _avisados = <String>{};

  UsoDoTotem get _uso => ref.read(usoDoTotemProvider);
  TemposDaAtualizacao get _tempos => ref.read(temposDaAtualizacaoProvider);
  Updater get _updater => ref.read(updaterProvider);

  @override
  Atualizacao build() {
    ref.onDispose(() => _timer?.cancel());
    return const Atualizacao();
  }

  /// Começa a cuidar da atualização (idempotente). `noDescanso`: o totem está na tela de descanso?
  void iniciar({required bool Function() noDescanso}) {
    if (_timer != null) return;
    _noDescanso = noDescanso;
    unawaited(passo());
    _timer = Timer.periodic(_tempos.passo, (_) => passo());
  }

  /// Nunca lança: a atualização não pode derrubar o totem.
  @visibleForTesting
  Future<void> passo() async {
    if (_passando) return;
    _passando = true;
    try {
      await _umPorVez(_cuidar);
    } catch (e) {
      debugPrint('[atualizacao] $e');
    } finally {
      _passando = false;
    }
  }

  /// O passo do relógio e o botão do painel nunca correm juntos.
  Future<T> _umPorVez<T>(Future<T> Function() fn) {
    final vez = _anterior.then((_) => fn());
    _anterior = vez.then((_) {}, onError: (_) {});
    return vez;
  }

  /// Ninguém no meio de nada: tela de descanso e nenhuma venda em andamento.
  bool get _livre =>
      _noDescanso() &&
      !haVendaEmAndamento(
          ref.read(vendaEmAndamentoDesdeProvider), DateTime.now());

  bool _hora(KioskRelease r, ModoInstalacao modo) =>
      _livre &&
      horaDeInstalar(
        modo: modo,
        obrigatoria: r.obrigatorio,
        abertoHa: _uso.abertoHa,
        semToqueHa: _uso.semToqueHa,
        perguntouHa:
            _perguntouEm == null ? null : _uso.abertoHa - _perguntouEm!,
        tempos: _tempos,
      );

  Future<void> _cuidar() async {
    final pareamento = ref.read(deviceTokenProvider);
    if (!pareamento.pareado) return;
    final modo = await lerModo();
    if (modo == ModoInstalacao.play) return _naPlay();
    // O aparelho da revisão da Google Play não é totem de loja (ERR-059).
    if (pareamento.demonstracao || modo == ModoInstalacao.indisponivel) return;

    await _consultar();
    final nova = state.nova;
    if (nova == null || modo == ModoInstalacao.semPermissao) return;
    final espera = _esperaDaFalha;
    if (espera != null && _uso.abertoHa < espera) return;
    if (!_livre) return;

    final apk = await _baixar(nova);
    if (apk == null || !_hora(nova, modo)) return;
    if (modo == ModoInstalacao.silencioso && !await _minhaVez()) return;
    // Alguém pode ter tocado enquanto o arquivo baixava ou o servidor respondia.
    if (!_hora(nova, modo)) return;
    await _instalar(nova, apk);
  }

  /// O modo muda com o app aberto: o totem pode virar dono do aparelho nessa hora.
  Future<ModoInstalacao> lerModo() async {
    final modo = await _updater.modoInstalacao();
    if (modo != state.modo) {
      state = Atualizacao(
          modo: modo,
          situacao: state.situacao,
          nova: state.nova,
          detalhe: state.detalhe);
    }
    return modo;
  }

  Future<void> _naPlay() async {
    final ultima = _conferiuNaPlayEm;
    if (!_livre ||
        (ultima != null && _uso.abertoHa - ultima < _tempos.repetirPergunta)) {
      return;
    }
    _conferiuNaPlayEm = _uso.abertoHa;
    await _updater.conferirNaPlay();
  }

  /// Sem resposta, volta no passo seguinte: a rede do totem pode subir depois do app.
  Future<void> _consultar() async {
    final proxima = _proximaConsulta;
    if (proxima != null && _uso.abertoHa < proxima) return;
    final nova = await _updater.checar();
    _proximaConsulta = _uso.abertoHa + _tempos.consulta;
    await _definirNova(nova);
  }

  Future<void> _definirNova(KioskRelease? nova) async {
    if (nova == null) {
      _mudar(SituacaoDaAtualizacao.emDia);
      _apk = null;
      _esperaDaFalha = null;
      if (!_arquivosApagados) {
        _arquivosApagados = true;
        await _updater.apagarBaixados();
      }
      return;
    }
    // A mesma versão publicada de novo vem com outra soma: é outro arquivo.
    if (nova.versionCode == state.nova?.versionCode &&
        nova.sha256 == state.nova?.sha256) {
      return;
    }
    _arquivosApagados = false;
    _esperaDaFalha = null;
    _mudar(SituacaoDaAtualizacao.disponivel, nova: nova);
  }

  void _mudar(SituacaoDaAtualizacao situacao,
      {KioskRelease? nova, String? detalhe}) {
    state = Atualizacao(
        modo: state.modo, situacao: situacao, nova: nova, detalhe: detalhe);
  }

  Future<File?> _baixar(KioskRelease r) async {
    final guardado = _apk;
    if (guardado != null &&
        _somaDoApk == r.sha256 &&
        await guardado.exists()) {
      return guardado;
    }
    _mudar(SituacaoDaAtualizacao.baixando, nova: r);
    try {
      final apk = await _updater.baixar(r);
      _apk = apk;
      _somaDoApk = r.sha256;
      _mudar(SituacaoDaAtualizacao.pronta, nova: r);
      return apk;
    } catch (e) {
      _falhou(r, _motivoDe(e));
      return null;
    }
  }

  /// Sem resposta não instala: sem o servidor, ninguém saberia que o totem não voltou.
  Future<bool> _minhaVez() async {
    final nova = state.nova;
    final resposta = await ref.read(heartbeatProvider.notifier).pedirVez();
    final vez = resposta?.vez ?? false;
    // Também na vez dele: a falha anterior já foi contada e não pode ir no próximo sinal.
    _mudar(SituacaoDaAtualizacao.pronta,
        nova: nova,
        detalhe: vez ? null : resposta?.motivo ?? 'o servidor não respondeu');
    return vez;
  }

  /// Devolve a frase para o painel. Se a versão entrou, o app já foi fechado e isto não volta.
  Future<String> _instalar(KioskRelease r, File apk) async {
    _perguntouEm = _uso.abertoHa;
    _mudar(SituacaoDaAtualizacao.instalando, nova: r);
    try {
      switch (await _updater.instalar(r, apk)) {
        case DesfechoDaInstalacao.instalada:
          _mudar(SituacaoDaAtualizacao.pronta,
              nova: r, detalhe: 'entra quando o app abrir de novo');
          return 'instalada: entra quando o app abrir de novo';
        case DesfechoDaInstalacao.cancelada:
          _mudar(SituacaoDaAtualizacao.pronta,
              nova: r, detalhe: 'cancelada na tela');
          return 'cancelada na tela';
        case DesfechoDaInstalacao.expirou:
          _mudar(SituacaoDaAtualizacao.pronta,
              nova: r, detalhe: 'ninguém tocou em Instalar');
          return 'ninguém tocou em Instalar';
      }
    } catch (e) {
      final motivo = _motivoDe(e);
      _falhou(r, motivo);
      return 'não entrou: $motivo';
    }
  }

  static String _motivoDe(Object e) => switch (e) {
        PlatformException(:final message?) => message,
        SocketException() || ClientException() => 'sem conexão com a internet',
        TimeoutException() => 'a internet não respondeu a tempo',
        _ => '$e'.replaceFirst(RegExp(r'^Exception: '), ''),
      };

  void _falhou(KioskRelease r, String motivo) {
    _esperaDaFalha = _uso.abertoHa + _tempos.depoisDeFalhar;
    _mudar(SituacaoDaAtualizacao.falhou, nova: r, detalhe: motivo);
    debugPrint('[atualizacao] ${r.versionName} não entrou: $motivo');
    // O mesmo motivo se repete a cada tentativa: a Distribuição recebe uma vez.
    if (_avisados.add('${r.sha256} $motivo')) {
      unawaited(ref.read(telemetriaReporterProvider).reportar(
          'A versão ${r.versionName} (${r.versionCode}) não entrou no totem',
          detalhe: motivo));
    }
  }

  /// Botão do painel do totem: alguém está na frente dele e quer agora, sem esperar a vez nem o
  /// totem ficar parado. Devolve a frase para o operador.
  Future<String> atualizarAgora() => _umPorVez(() async {
        final modo = await lerModo();
        switch (modo) {
          case ModoInstalacao.play:
            await _updater.conferirNaPlay();
            return 'conferido na Google Play';
          case ModoInstalacao.semPermissao:
            return 'libere "instalar apps desconhecidos" para o GoGeM';
          case ModoInstalacao.indisponivel:
            return 'este aparelho não atualiza pelo app';
          case ModoInstalacao.silencioso:
          case ModoInstalacao.confirmacao:
            break;
        }
        await _definirNova(await _updater.checar());
        final nova = state.nova;
        if (nova == null) return 'já está na versão mais nova';
        final apk = await _baixar(nova);
        if (apk == null) return 'não baixou: ${state.detalhe}';
        return _instalar(nova, apk);
      });
}

final atualizacaoProvider =
    NotifierProvider<AtualizacaoNotifier, Atualizacao>(AtualizacaoNotifier.new);
