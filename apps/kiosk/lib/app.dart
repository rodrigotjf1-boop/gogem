import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'core/kiosk/inatividade_guard.dart';
import 'core/kiosk/kiosk_service.dart';
import 'core/pareamento/device_token.dart';
import 'core/tempo/relogio_servidor.dart';
import 'core/router.dart';
import 'core/telemetria/heartbeat.dart';
import 'core/telemetria/telemetria_reporter.dart';
import 'core/theme/gogem_theme.dart';
import 'data/catalog/aparencia.dart';
import 'data/catalog/catalog_sync.dart';
import 'data/update/atualizacao.dart';
import 'domain/order/venda_sync.dart';
import 'features/templates/kiosk_template.dart';
import 'widgets/atualizando_o_totem.dart';

class GogemKioskApp extends ConsumerStatefulWidget {
  const GogemKioskApp({super.key, this.iniciarSync = true});
  /// Desligável em testes de widget (evita rede/banco reais).
  final bool iniciarSync;
  @override
  ConsumerState<GogemKioskApp> createState() => _GogemKioskAppState();
}

class _GogemKioskAppState extends ConsumerState<GogemKioskApp> {
  @override
  void initState() {
    super.initState();
    if (widget.iniciarSync) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        // Resolve o pareamento (token salvo ou JWT de dev) → destrava o portão
        // do router; sem isso o app fica no descanso (carregando) até parear.
        // K3 — o desvio de relógio guardado volta antes de tudo: um totem que reinicia
        // sem rede continua com a última hora boa, em vez do relógio torto do aparelho.
        ref.read(relogioServidorProvider.notifier).carregar();
        final tokenCarregado = ref.read(deviceTokenProvider.notifier).carregar();
        // Os dois esperam a identificação carregar (`identificadoProvider`).
        ref.read(catalogSyncProvider.notifier).iniciarAgendador();
        ref.read(vendaSyncProvider.notifier).iniciarAgendador();
        // Telemetria: heartbeat periódico (só envia quando pareado).
        ref.read(heartbeatProvider.notifier).iniciar();
        // Reporter de erros → Distribuição. Expõe a instância pros handlers
        // globais (main) que rodam fora do ProviderScope.
        TelemetriaReporter.instance = ref.read(telemetriaReporterProvider);
        // A atualização do app começa depois de o token carregar (a consulta saía
        // sem ele e voltava 401 — ERR-050); ela mesma confere se o totem está pareado.
        tokenCarregado.then((_) {
          if (!mounted) return;
          final pareamento = ref.read(deviceTokenProvider);
          // Modo quiosque (best-effort): fixa a tela só no totem pareado com uma loja —
          // nunca no aparelho da revisão da Google Play (ERR-059). Desligável no build
          // de TESTE (celular): --dart-define=GOGEM_KIOSK_LOCK=false.
          if (deveFixarATela(
              travaLigada: travaDeQuiosqueLigada,
              pareado: pareamento.pareado,
              demonstracao: pareamento.demonstracao)) {
            KioskService.entrar();
          }
          ref.read(atualizacaoProvider.notifier).iniciar(
              noDescanso: () =>
                  router.routerDelegate.currentConfiguration.uri.path ==
                  '/descanso');
        }, onError: (Object e) {
          debugPrint('[atualizacao] sem token: $e');
          // Sem ler o pareamento, fica como sempre foi: o totem da loja não destrava.
          if (travaDeQuiosqueLigada) KioskService.entrar();
        });
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    // Tema DINÂMICO por loja (Fase 6): re-tematiza quando a aparência muda no
    // sync. Padrão GoGeM até carregar / offline sem dado salvo.
    final ap = ref.watch(aparenciaProvider).valueOrNull ?? Aparencia.padrao;
    return MaterialApp.router(
      title: 'GoGeM',
      debugShowCheckedModeBanner: false,
      theme: temaDoApp(ap),
      routerConfig: router,
      // Idle inteligente (F4): sem toque por 1 min no meio de um pedido → aviso
      // "Você ainda está aí?" com a contagem de 20 s; zerou → volta ao descanso e
      // limpa carrinho/checkout (o próximo cliente começa do zero) — nunca durante
      // uma venda. Fora do pedido, volta direto. Desligado em testes de widget
      // (evita timer pendente).
      builder: widget.iniciarSync
          ? (context, child) => InatividadeGuard(
              aoExpirar: () => router.go('/descanso'),
              deveAvisar: () => rotaComAvisoDeInatividade(
                  router.routerDelegate.currentConfiguration.uri.path),
              child: AtualizandoOTotem(
                  child: child ?? const SizedBox.shrink()))
          : null,
    );
  }
}

/// Tema das telas SEM versão do template (admin do totem, pareamento, carregando).
///
/// Com um template novo ativo (docs/templates), essas telas ficam no tema escuro padrão do
/// GoGeM: os templates desenham com as cores próprias, e a paleta recomendada deles pode ser
/// CLARA (Estúdio, Diner 58) — o texto claro das telas do operador ficaria ilegível sobre o
/// fundo claro (docs/templates/03-estudio.md §9). Sem template, vale a aparência da loja.
@visibleForTesting
ThemeData temaDoApp(Aparencia ap) => temaDe(templateDe(ap) == null ? ap : Aparencia.padrao);
