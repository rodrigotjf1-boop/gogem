import 'dart:async';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:sqflite/sqflite.dart';
import '../../core/config/app_config.dart';
import '../../core/config/cliente_https.dart';
import '../../core/config/host_servidor.dart';
import '../../core/tempo/relogio_servidor.dart';
import '../../core/pareamento/device_token.dart';
import '../api/gogem_api.dart';
import '../../domain/fiscal/fiscal_loja.dart';
import '../db/kiosk_database.dart';
import 'aparencia.dart';
import 'catalog_models.dart';
import 'catalog_repository.dart';

enum SyncStatus { ocioso, sincronizando, atualizado, offline, erro }

class SyncState {
  const SyncState({
    this.status = SyncStatus.ocioso,
    this.versao,
    this.ultimaSync,
    this.mensagem,
    this.disponibilidade = 0,
  });
  final SyncStatus status;
  final int? versao;
  final DateTime? ultimaSync;
  final String? mensagem;

  /// Sobe a cada mudança da disponibilidade ao vivo: o cardápio da tela recarrega na
  /// pausa/despausa, sem esperar versão nova (e sem recarregar a cada sync à toa).
  final int disponibilidade;

  SyncState copyWith(
          {SyncStatus? status,
          int? versao,
          DateTime? ultimaSync,
          String? mensagem,
          int? disponibilidade}) =>
      SyncState(
        status: status ?? this.status,
        versao: versao ?? this.versao,
        ultimaSync: ultimaSync ?? this.ultimaSync,
        mensagem: mensagem,
        disponibilidade: disponibilidade ?? this.disponibilidade,
      );
}

// ---------- providers de infraestrutura (overridáveis em teste) ----------
final databaseProvider = FutureProvider<Database>((ref) => KioskDatabase.open());

final catalogRepositoryProvider = FutureProvider<CatalogRepository>((ref) async {
  final db = await ref.watch(databaseProvider.future);
  return CatalogRepository(db);
});

final gogemApiProvider = Provider<GogemApi>((ref) {
  final cfg = ref.watch(appConfigProvider);
  // Prefere o token de dispositivo (pareado) sobre o JWT de dev.
  final deviceToken = ref.watch(deviceTokenProvider).token;
  // K2 — quando o destino é o servidor da loja, o cliente precisa confiar na autoridade
  // dele (certificado próprio, gerado na instalação). Sem isso o handshake falha.
  final destino = ref.watch(hostServidorProvider);
  return GogemApi(
    baseUrl: cfg.apiUrl,
    bearer: cfg.devJwt,
    deviceToken: deviceToken,
    client: clienteParaServidor(
      destino.caPem,
      // K3 — cada resposta acerta a hora do totem (cabeçalho `Date`).
      aoResponder: (date) => ref.read(relogioServidorProvider.notifier).sincronizar(date),
    ),
  );
});

/// Cardápio corrente — o retrato publicado com a disponibilidade aplicada (pausas ao vivo,
/// opções indisponíveis). Recarrega quando a versão OU a disponibilidade mudam.
final menuProvider = FutureProvider<MenuSnapshot?>((ref) async {
  ref.watch(catalogSyncProvider.select((s) => s.versao)); // dependência de recarga
  ref.watch(catalogSyncProvider.select((s) => s.disponibilidade));
  final repo = await ref.watch(catalogRepositoryProvider.future);
  final snap = await repo.carregarCorrente();
  if (snap == null) return null;
  return snap.aplicarDisponibilidade(
      Disponibilidade.fromJson(await repo.carregarDisponibilidade()));
});

/// Aparência do totem (por loja). Recarrega a cada sync (a aparência é LIVE,
/// muda mesmo sem catálogo novo). Padrão GoGeM até o 1º sync / offline sem dado.
final aparenciaProvider = FutureProvider<Aparencia>((ref) async {
  ref.watch(catalogSyncProvider.select((s) => s.ultimaSync)); // recarga por sync
  final repo = await ref.watch(catalogRepositoryProvider.future);
  final j = await repo.carregarAparencia();
  return j == null ? Aparencia.padrao : Aparencia.fromJson(j);
});

/// Fiscal da loja (limite de identificação do CPF). Recarrega a cada sync, como a
/// aparência. Sem dado (nuvem, servidor antigo, primeiro boot) = sem exigência.
final fiscalProvider = FutureProvider<FiscalLoja>((ref) async {
  ref.watch(catalogSyncProvider.select((s) => s.ultimaSync)); // recarga por sync
  final repo = await ref.watch(catalogRepositoryProvider.future);
  return FiscalLoja.fromJson(await repo.carregarFiscal());
});

/// Orquestra o sync: checagem barata por `desde=<versao>`, offline-first
/// (falha de rede NUNCA apaga o snapshot local) e agendador com backoff.
class CatalogSyncNotifier extends Notifier<SyncState> {
  Timer? _timer;
  int _falhasSeguidas = 0;
  static const _intervaloBase = Duration(seconds: 60);

  /// Enquanto nenhuma deu certo desde que o app abriu: ao ligar, a rede do totem pode subir
  /// depois dele, e o cardápio na tela ainda é o de quando ele foi desligado.
  static const _intervaloAoLigar = Duration(seconds: 5);

  @override
  SyncState build() {
    ref.onDispose(() {
      _timer?.cancel();
      _timer = null;
    });
    return const SyncState();
  }

  /// Chamar uma vez, ao abrir o app. Sincroniza assim que o totem tem identificação (a
  /// guardada, ou a de um pareamento agora) e, daí em diante, de minuto em minuto.
  void iniciarAgendador() {
    ref.listen(identificadoProvider, (_, identificado) {
      if (!identificado) return;
      _falhasSeguidas = 0;
      _agendar(Duration.zero);
    }, fireImmediately: true);
  }

  void _agendar(Duration atraso) {
    _timer?.cancel();
    _timer = Timer(atraso, () async {
      if (!ref.read(identificadoProvider)) return; // recomeça no pareamento
      try {
        await sincronizar();
      } finally {
        if (_timer != null) _agendar(_ateAProxima());
      }
    });
  }

  /// Com falha, espera cada vez mais: 2, 4, 8, até 10 minutos; ao ligar, 10, 20, 40, até 80
  /// segundos.
  Duration _ateAProxima() {
    if (_falhasSeguidas == 0) return _intervaloBase;
    final base = state.ultimaSync == null ? _intervaloAoLigar : _intervaloBase;
    final segundos = base.inSeconds * (1 << _falhasSeguidas.clamp(0, 4));
    return Duration(seconds: segundos.clamp(0, 600));
  }

  Future<void> sincronizar() async {
    state = state.copyWith(status: SyncStatus.sincronizando);
    // O token com que ESTA chamada sai (o cliente é montado com ele). Só ele pode ser
    // dado como revogado por um 401 — ver o `catch` abaixo (ERR-047).
    String? tokenDaChamada;
    try {
      final repo = await ref.read(catalogRepositoryProvider.future);
      final atual = await repo.versaoCorrente();
      tokenDaChamada = ref.read(deviceTokenProvider).token;
      final api = ref.read(gogemApiProvider);
      final res = await api.getCatalogoPublicado(desde: atual);
      switch (res) {
        case MenuJaAtualizado(
            :final aparenciaJson,
            :final fiscalJson,
            :final disponibilidadeJson,
            :final painelJson
          ):
          // Aparência, fiscal, disponibilidade e senha do painel são LIVE: persistem mesmo
          // sem catálogo novo.
          await repo.salvarAparencia(aparenciaJson);
          await repo.salvarFiscal(fiscalJson);
          await repo.salvarPainel(painelJson);
          final mudou = await repo.salvarDisponibilidade(disponibilidadeJson);
          _falhasSeguidas = 0;
          state = state.copyWith(
              status: SyncStatus.atualizado,
              versao: atual,
              ultimaSync: DateTime.now(),
              disponibilidade: mudou ? state.disponibilidade + 1 : null);
        case MenuAtualizado(
            :final body,
            :final snapshot,
            :final aparenciaJson,
            :final fiscalJson,
            :final disponibilidadeJson,
            :final painelJson
          ):
          await repo.salvarSnapshot(body);
          await repo.salvarAparencia(aparenciaJson);
          await repo.salvarFiscal(fiscalJson);
          await repo.salvarPainel(painelJson);
          final mudou = await repo.salvarDisponibilidade(disponibilidadeJson);
          _falhasSeguidas = 0;
          state = state.copyWith(
              status: SyncStatus.atualizado,
              versao: snapshot.versao,
              ultimaSync: DateTime.now(),
              disponibilidade: mudou ? state.disponibilidade + 1 : null);
      }
    } on GogemApiException catch (e) {
      _falhasSeguidas++;
      // 401 com token de dispositivo = revogado/invalidado no servidor. Não
      // adianta insistir com um token morto: apaga e volta ao pareamento (o
      // router reage). Sem isto o totem revogado ficava preso no cache.
      //
      // ERR-047: só vale quando a chamada SAIU com o token que está valendo agora.
      // Na abertura, a primeira sync dispara junto com a leitura do token no banco e
      // pode sair SEM ele; a nuvem responde "token ausente", e quando a resposta volta
      // o token já carregou — apagá-lo desfazia o pareamento a cada reinício
      // (atualização, queda de energia). Idem para um token trocado no meio da chamada.
      final tokenAgora = ref.read(deviceTokenProvider).token;
      if (e.status == 401 &&
          tokenDaChamada != null &&
          tokenDaChamada.isNotEmpty &&
          tokenDaChamada == tokenAgora) {
        await ref.read(deviceTokenProvider.notifier).desparear();
        state = state.copyWith(
            status: SyncStatus.erro,
            mensagem: 'dispositivo revogado — refazer pareamento');
        return;
      }
      state = state.copyWith(status: SyncStatus.erro, mensagem: 'API ${e.status}');
    } catch (_) {
      // Sem rede: segue com o snapshot local (offline-first).
      _falhasSeguidas++;
      state = state.copyWith(status: SyncStatus.offline, mensagem: 'sem conexão');
    }
  }
}

final catalogSyncProvider =
    NotifierProvider<CatalogSyncNotifier, SyncState>(CatalogSyncNotifier.new);
