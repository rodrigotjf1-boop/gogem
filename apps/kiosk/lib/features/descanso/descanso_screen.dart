import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/hardware/hardware_profile.dart';
import '../../printing/printer_providers.dart';
import '../../core/theme/gogem_theme.dart';
import '../../data/catalog/aparencia.dart';
import '../../data/catalog/catalog_sync.dart';
import '../../data/update/updater.dart';
import '../../widgets/gogem_robot.dart';
import '../../data/catalog/catalog_models.dart';
import '../../domain/order/cart.dart';
import '../gogen/gogen_standby.dart';
import '../templates/comum/catalogo_dados.dart';
import '../templates/comum/midia_do_carrossel.dart';
import '../templates/kiosk_template.dart';
import '../templates/movimento.dart';

/// Throttle do auto-update: checa no máximo 1x a cada 3h (a tela de descanso
/// monta várias vezes ao dia; não queremos bater na API a cada retorno ao idle).
DateTime _ultimoCheckUpdate = DateTime.fromMillisecondsSinceEpoch(0);

/// Tela de descanso (atrator). Aparência POR LOJA (Fase 6): logo/nome, chamada,
/// preço-isca e — se configurado — carrossel de mídias da loja; senão, o robô
/// GoGeM. Respeita `animacoes` (off/reduzido) e o perfil de hardware.
/// 5 toques no canto superior esquerdo abrem o portão administrativo.
class DescansoScreen extends ConsumerStatefulWidget {
  const DescansoScreen({super.key});
  @override
  ConsumerState<DescansoScreen> createState() => _DescansoScreenState();
}

class _DescansoScreenState extends ConsumerState<DescansoScreen>
    with SingleTickerProviderStateMixin {
  late final AnimationController _idle;
  int _adminTaps = 0;
  DateTime _lastTap = DateTime.fromMillisecondsSinceEpoch(0);

  @override
  void initState() {
    super.initState();
    _idle = AnimationController(vsync: this, duration: const Duration(seconds: 4))..repeat();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      ref.read(printerHealthProvider.notifier).iniciar();
      // Auto-update: na tela idle (ninguém pedindo), verifica se há APK novo e
      // instala. Throttle de 3h para não checar a cada retorno ao descanso.
      final agora = DateTime.now();
      if (agora.difference(_ultimoCheckUpdate) > const Duration(hours: 3)) {
        _ultimoCheckUpdate = agora;
        final rotas = GoRouter.maybeOf(context);
        ref.read(updaterProvider).verificarEAtualizar(
            ocioso: () =>
                rotas == null ||
                rotas.routerDelegate.currentConfiguration.uri.path ==
                    '/descanso');
      }
    });
  }

  @override
  void dispose() {
    _idle.dispose();
    super.dispose();
  }

  void _tapAdminCorner() {
    final now = DateTime.now();
    if (now.difference(_lastTap) > const Duration(seconds: 2)) _adminTaps = 0;
    _lastTap = now;
    if (++_adminTaps >= 5) {
      _adminTaps = 0;
      context.go('/admin');
    }
  }

  static bool _noCantoAdmin(Offset p) => p.dx < 96 && p.dy < 96;

  /// Começa o pedido com o consumo escolhido no descanso (templates: Comer aqui / Para levar).
  void _iniciar(String consumo, {required bool bloqueado}) {
    if (bloqueado) return;
    ref.read(checkoutProvider.notifier).setConsumo(consumo);
    context.go('/catalogo');
  }

  @override
  Widget build(BuildContext context) {
    final saude = ref.watch(printerHealthProvider);
    final ap = ref.watch(aparenciaProvider).valueOrNull ?? Aparencia.padrao;
    // "Animações" do painel: `off` desliga (anima=false); `reduzido` tira as partículas e
    // encurta o movimento, como o perfil de hardware fraco.
    final capsHw = ref.watch(hardwareCapsProvider);
    final caps = ap.animacaoReduzida ? capsHw.reduzidas : capsHw;
    final t = Theme.of(context).textTheme;
    final anima = !ap.semAnimacao;
    final mov = Movimento.de(ap, capsHw);
    // PORTÃO 1 — descanso: sem papel/tampa/offline => totem fora de operação.
    final bloqueado = !saude.prontaParaVenda && saude.ultimaChecagem != null;
    final tpl = ap.gogen ? null : templateDe(ap);

    return Scaffold(
      body: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (d) {
          if (_noCantoAdmin(d.localPosition)) {
            _tapAdminCorner();
            return;
          }
          // Com template, quem começa é o toque que SOBE (abaixo): assim os botões
          // "Comer aqui"/"Para levar" do template ganham o toque sem disputa.
          if (tpl == null && !bloqueado) context.go('/catalogo');
        },
        // Template: toque no fundo (fora dos botões) começa "Comer aqui", como hoje.
        onTapUp: tpl == null
            ? null
            : (d) {
                if (_noCantoAdmin(d.localPosition)) return;
                _iniciar('local', bloqueado: bloqueado);
              },
        child: Stack(children: [
          // Template GoGen: atrator próprio (flame + brasas + ticker). Substitui
          // fundo+marca+chamada; os PORTÕES abaixo (near-end/bloqueado) seguem.
          if (ap.gogen)
            Positioned.fill(
              child: GogenStandby(
                nomeLoja: ap.nomeLoja,
                logoUrl: ap.logoUrl,
                chamada: ap.chamada,
                precoIsca: ap.precoIsca,
                anima: anima,
                particulas: caps.enableParticles,
              ),
            )
          else if (tpl != null)
            Positioned.fill(
              child: tpl.descanso(DescansoProps(
                nomeLoja: ap.nomeLoja,
                logoUrl: ap.logoUrl,
                chamada: ap.chamada,
                precoIsca: ap.precoIsca,
                midias: [
                  for (final m in ap.descansoMidias)
                    if (m.url.isNotEmpty) m
                ],
                intervaloSeg: ap.descansoIntervaloSeg,
                destaques: _destaques(),
                mov: mov,
                bloqueado: bloqueado,
                onIniciar: (consumo) => _iniciar(consumo, bloqueado: bloqueado),
              )),
            )
          else ...[
            // Fundo: carrossel da loja OU o robô/branding padrão.
            if (ap.carrossel)
              _Carrossel(
                  midias: ap.descansoMidias,
                  intervalo: ap.descansoIntervaloSeg,
                  anima: anima,
                  tocaVideo: mov.video,
                  brasa: ap.editorial,
                  corKicker: ap.corPrimaria)
            else
              _FundoRobo(idle: _idle, caps: caps, anima: anima),

            // Marca da loja no topo (logo ou nome).
            Positioned(
              top: 28, left: 0, right: 0,
              child: Center(child: _Marca(ap: ap, t: t)),
            ),

            // Chamada + isca + pulso na base.
            Positioned(
              left: 0, right: 0, bottom: 40,
              child: Column(children: [
                if (ap.precoIsca != null) _IscaTag(texto: ap.precoIsca!, cor: ap.corPrimaria),
                const SizedBox(height: 14),
                Text(ap.chamada,
                    textAlign: TextAlign.center,
                    style: t.displayLarge?.copyWith(fontSize: 46)),
                const SizedBox(height: 10),
                Text('rápido · sem fila · do seu jeito',
                    style: t.bodyMedium?.copyWith(fontSize: 20)),
                const SizedBox(height: 34),
                if (anima) const _PulseDot() else const SizedBox(height: 22),
              ]),
            ),

            Positioned(
              bottom: 8, left: 0, right: 0,
              child: Center(
                child: Text('GoGeM · by DMS',
                    style: t.bodyMedium?.copyWith(color: GogemColors.inkDim, fontSize: 12)),
              ),
            ),
          ],

          if (saude.pertoDoFim && !bloqueado)
            Positioned(
              top: 20, right: 20,
              child: Container(
                key: const ValueKey('aviso-nearend'),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(
                  border: Border.all(color: GogemColors.cheese),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: const Text('PAPEL ACABANDO',
                    style: TextStyle(fontFamily: 'Tektur', fontSize: 12, color: GogemColors.cheese)),
              ),
            ),

          if (bloqueado)
            Positioned.fill(
              child: Container(
                key: const ValueKey('fora-operacao'),
                color: Theme.of(context).scaffoldBackgroundColor,
                child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                  const GogemRobot(size: 220, blink: 0.1, paperExtent: 0),
                  const SizedBox(height: 28),
                  Text('TOTEM FORA DE OPERACAO',
                      style: t.headlineMedium?.copyWith(color: GogemColors.heat)),
                  const SizedBox(height: 8),
                  Text('motivo: ${saude.motivo}', style: t.bodyLarge),
                  const SizedBox(height: 4),
                  Text('por favor, dirija-se ao balcao', style: t.bodyMedium),
                ]),
              ),
            ),
        ]),
      ),
    );
  }
}

extension on _DescansoScreenState {
  /// Produtos em destaque do cardápio (arte padrão do descanso dos templates).
  List<Produto> _destaques() {
    final snap = ref.watch(menuProvider).valueOrNull;
    return snap == null ? const [] : CatalogoDados.de(snap).destaques;
  }
}

/// Marca da loja: logo (se houver) ou o nome em display; nada = vazio discreto.
class _Marca extends StatelessWidget {
  const _Marca({required this.ap, required this.t});
  final Aparencia ap;
  final TextTheme t;
  @override
  Widget build(BuildContext context) {
    if (ap.logoUrl != null) {
      return CachedNetworkImage(
        imageUrl: ap.logoUrl!,
        height: 84,
        fit: BoxFit.contain,
        errorWidget: (_, __, ___) => _nome(),
      );
    }
    return _nome();
  }

  Widget _nome() => Text(
        ap.nomeLoja ?? '',
        style: t.headlineMedium?.copyWith(color: Colors.white, fontSize: 26),
      );
}

class _IscaTag extends StatelessWidget {
  const _IscaTag({required this.texto, required this.cor});
  final String texto;
  final Color cor;
  @override
  Widget build(BuildContext context) {
    final onCor = cor.computeLuminance() > 0.5 ? const Color(0xFF1A1206) : Colors.white;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      decoration: BoxDecoration(color: cor, borderRadius: BorderRadius.circular(999)),
      child: Text(texto,
          style: TextStyle(fontFamily: 'Tektur', fontSize: 14, color: onCor)),
    );
  }
}

/// Fundo com o robô GoGeM (flutuação + piscada), respeitando animação/hardware.
class _FundoRobo extends StatelessWidget {
  const _FundoRobo({required this.idle, required this.caps, required this.anima});
  final AnimationController idle;
  final HardwareCaps caps;
  final bool anima;
  @override
  Widget build(BuildContext context) {
    if (!anima) {
      return const Center(child: GogemRobot(size: 300, blink: 1));
    }
    return Center(
      child: AnimatedBuilder(
        animation: idle,
        builder: (_, __) {
          final v = idle.value;
          final dy = caps.animationScale * -12 * (0.5 - (v - 0.5).abs()) * 2;
          double blink = 1;
          for (final c in [0.55, 0.63]) {
            final d = (v - c).abs();
            if (d < 0.03) blink = (d / 0.03).clamp(0.1, 1.0);
          }
          return Transform.translate(
            offset: Offset(0, dy),
            child: GogemRobot(size: 300, blink: blink),
          );
        },
      ),
    );
  }
}

/// Carrossel de mídias da loja (imagens/gifs/vídeos) com auto-avanço + escurecimento
/// para os textos ficarem legíveis por cima. Foto: o intervalo do painel; vídeo: até o fim (V5).
class _Carrossel extends StatefulWidget {
  const _Carrossel({
    required this.midias,
    required this.intervalo,
    required this.anima,
    required this.tocaVideo,
    required this.brasa,
    required this.corKicker,
  });
  final List<DescansoMidia> midias;
  final int intervalo;
  final bool anima;
  final bool tocaVideo;
  final bool brasa;
  final Color corKicker;
  @override
  State<_Carrossel> createState() => _CarrosselState();
}

class _CarrosselState extends State<_Carrossel> with CarrosselComVideo<_Carrossel> {
  int _i = 0;

  @override
  int get totalDeMidias => widget.midias.length;
  @override
  int get intervaloDasFotos => widget.intervalo;
  @override
  DescansoMidia? get midiaDaVez => widget.midias.isEmpty ? null : widget.midias[_i % widget.midias.length];
  @override
  bool get tocaVideoNoCarrossel => widget.tocaVideo;
  @override
  void proximaMidia() => setState(() => _i = (_i + 1) % widget.midias.length);

  @override
  void initState() {
    super.initState();
    agendarVez();
  }

  @override
  void didUpdateWidget(covariant _Carrossel old) {
    super.didUpdateWidget(old);
    if (old.midias.length != widget.midias.length ||
        old.intervalo != widget.intervalo ||
        old.tocaVideo != widget.tocaVideo) {
      agendarVez();
    }
  }

  @override
  void dispose() {
    pararVez();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final midia = widget.midias[_i % widget.midias.length];
    final vez = chamadasDaVez;
    // Preset "brasa": escurece mais embaixo (look editorial/steakhouse).
    final topAlpha = widget.brasa ? 0.35 : 0.25;
    final bottomAlpha = widget.brasa ? 0.9 : 0.75;
    return Positioned.fill(
      child: Stack(fit: StackFit.expand, children: [
        AnimatedSwitcher(
          duration: Duration(milliseconds: widget.anima ? 500 : 0),
          child: MidiaDoCarrossel(
            key: ValueKey('${midia.url}|${midia.video ?? ''}|$_i'),
            midia: midia,
            tocaVideo: widget.tocaVideo,
            repetir: widget.midias.length < 2,
            aoComecar: vez.aoComecar,
            aoTerminar: vez.aoTerminar,
            aoFalhar: vez.aoFalhar,
            capa: CachedNetworkImage(
              imageUrl: midia.url,
              fit: BoxFit.cover,
              errorWidget: (_, __, ___) => const SizedBox.shrink(),
            ),
          ),
        ),
        // Escurece de baixo p/ cima (legibilidade dos textos).
        DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [
                Colors.black.withValues(alpha: topAlpha),
                Colors.black.withValues(alpha: bottomAlpha),
              ],
            ),
          ),
        ),
        // Legenda editorial do slide (F3): chapéu + título + subtítulo.
        if (midia.temLegenda)
          Positioned(
            left: 40,
            right: 40,
            bottom: 200,
            child: Column(
              key: const ValueKey('descanso-legenda'),
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                if (midia.kicker != null)
                  Text(midia.kicker!.toUpperCase(),
                      style: t.titleLarge?.copyWith(
                          color: widget.corKicker,
                          letterSpacing: 3,
                          fontSize: 22)),
                if (midia.titulo != null) ...[
                  const SizedBox(height: 6),
                  Text(midia.titulo!,
                      style: t.displayLarge?.copyWith(
                          color: Colors.white, fontSize: 54, height: 1.0)),
                ],
                if (midia.subtitulo != null) ...[
                  const SizedBox(height: 6),
                  Text(midia.subtitulo!,
                      style: t.bodyLarge
                          ?.copyWith(color: Colors.white70, fontSize: 22)),
                ],
              ],
            ),
          ),
      ]),
    );
  }
}

class _PulseDot extends StatefulWidget {
  const _PulseDot();
  @override
  State<_PulseDot> createState() => _PulseDotState();
}

class _PulseDotState extends State<_PulseDot> with SingleTickerProviderStateMixin {
  late final AnimationController _c =
      AnimationController(vsync: this, duration: const Duration(milliseconds: 1600))..repeat();
  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _c,
        builder: (_, __) => Container(
          width: 22 + 10 * _c.value,
          height: 22 + 10 * _c.value,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: GogemColors.mint.withAlpha((255 * (1 - _c.value * .8)).round()),
          ),
        ),
      );
}
