// MainActivity do totem — a ÚNICA fonte (ERR-050).
//
// Este arquivo é COPIADO por tool/preparar-android.sh (usado pelos workflows build-apk.yml,
// build-play-aab.yml e totem-atualiza-sozinho.yml) para o projeto Android gerado por
// `flutter create`. Havia uma segunda MainActivity versionada em android/, com o atualizador e
// o TEF, que o build sobrescrevia: o APK saía sem esses canais. Canal novo entra AQUI; o teste
// `test/canais_nativos_test.dart` e o portão dos workflows reprovam o que faltar.
//
// Canais:
//  - `gogem/kiosk` — a tela presa no app: entrar() = startLockTask, sair() = stopLockTask,
//    manutencao() = solta e abre as Configurações do Android, devolver() = deixa de ser dono do
//    aparelho. Sem ser dono, o Android mostra o aviso de "tela fixada" (barreira leve); como
//    dono (kiosk_dono_do_aparelho.kt), prende em silêncio e sem saída.
//  - `gogem/usb_printer` — impressora TM-T88 (registrado pelo UsbPrinterPlugin).
//  - `gogem/updater` — atualização do APK (PackageInstaller). O dono do aparelho instala
//    sem perguntar; nos demais o Android pede a confirmação na tela.
//  - `gogem/tef` — TEF Elgin via IDH (Intent `com.elgin.e1.digitalhub.TEF` +
//    startActivityForResult; a resposta volta no onActivityResult como `retorno`).
package br.com.dms.gogem_kiosk

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.provider.Settings
import android.util.Log
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.util.UUID

class MainActivity : FlutterActivity() {
    private val canalKiosk = "gogem/kiosk"
    private val canalUpdater = "gogem/updater"
    private val canalTef = "gogem/tef"
    private val tefRequest = 1234
    private val instalacaoRequest = 1235
    private val tefAction = "com.elgin.e1.digitalhub.TEF"

    /** A confirmação do Android some sozinha: o totem nunca fica preso nela. */
    private val prazoDaConfirmacaoMs = 120_000L

    /** Entregue ao Android, o app é fechado em segundos; isto só solta a trava se não for. */
    private val prazoDoResultadoMs = 180_000L

    /** Até 0,8 é a cópia do arquivo, de antes da pergunta. Acima disso, o Android já está instalando. */
    private val andamentoDoSim = 0.85f

    /** Result pendente da transação TEF (completada no onActivityResult). */
    private var tefResult: MethodChannel.Result? = null

    private val principal = Handler(Looper.getMainLooper())

    /** O totem quer a tela presa (pareado com uma loja). */
    private var querPrender = false
    private var emManutencao = false

    /** Resposta pendente da instalação: só sai quando ela acaba SEM trocar o app. */
    private var instalacaoResult: MethodChannel.Result? = null
    @Volatile private var sessaoInstalacao: Int? = null
    @Volatile private var soltaParaInstalar = false
    private var receptorLigado = false

    /** Só existe com a pergunta "Instalar?" na tela. */
    private var linhaDoAndamento: HandlerThread? = null

    /**
     * Depois do toque em Instalar o Android não espera por ninguém para fechar o app. O andamento da
     * instalação avisa antes disso; a resposta da pergunta (onActivityResult) só vem quando a tela
     * dela acaba de fechar, e às vezes tarde: o app era fechado com a tela presa (ERR-087).
     * Roda numa linha própria: a principal pode estar ocupada justo nessa hora.
     */
    private val andamentoDaInstalacao = object : PackageInstaller.SessionCallback() {
        override fun onCreated(sessionId: Int) {}
        override fun onBadgingChanged(sessionId: Int) {}
        override fun onActiveChanged(sessionId: Int, active: Boolean) {}
        override fun onFinished(sessionId: Int, success: Boolean) {}
        override fun onProgressChanged(sessionId: Int, progress: Float) {
            if (soltaParaInstalar || sessionId != sessaoInstalacao || progress < andamentoDoSim) return
            soltarParaInstalar("pelo andamento")
        }
    }

    private val venceConfirmacao = Runnable {
        Log.i("GoGeM", "atualização: ninguém confirmou, a tela volta para a venda")
        finishActivity(instalacaoRequest)
        encerrarInstalacao(abandonar = true, desfecho = "expirou")
    }
    private val venceResultado = Runnable {
        encerrarInstalacao(abandonar = false, erro = "o Android não respondeu")
    }

    private val receptorInstalacao = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val sessao = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1)
            if (sessao != sessaoInstalacao) return
            val status = intent.getIntExtra(
                PackageInstaller.EXTRA_STATUS,
                PackageInstaller.STATUS_FAILURE,
            )
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                @Suppress("DEPRECATION")
                val confirmar = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                if (confirmar == null) {
                    encerrarInstalacao(abandonar = true, erro = "o Android não abriu a confirmação")
                } else {
                    abrirConfirmacao(confirmar)
                }
                return
            }
            val detalhe = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
            Log.i("GoGeM", "atualização: status=$status $detalhe")
            when (status) {
                PackageInstaller.STATUS_SUCCESS ->
                    encerrarInstalacao(abandonar = false, desfecho = "instalada")
                PackageInstaller.STATUS_FAILURE_ABORTED ->
                    encerrarInstalacao(abandonar = false, desfecho = "cancelada")
                else ->
                    encerrarInstalacao(abandonar = false, erro = "o Android recusou ($status): $detalhe")
            }
        }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val messenger = flutterEngine.dartExecutor.binaryMessenger

        // Impressora USB (canal gogem/usb_printer + ASB).
        UsbPrinterPlugin(applicationContext).registrar(flutterEngine)

        MethodChannel(messenger, canalKiosk).setMethodCallHandler { call, result ->
            when (call.method) {
                "entrar" -> {
                    querPrender = true
                    PoliticaDoTotem.aplicar(this)
                    prender()
                    result.success(null)
                }
                "sair" -> {
                    querPrender = false
                    soltar()
                    result.success(null)
                }
                "manutencao" -> result.success(abrirManutencao())
                "devolver" -> {
                    querPrender = false
                    soltar()
                    result.success(PoliticaDoTotem.devolver(this))
                }
                else -> result.notImplemented()
            }
        }

        MethodChannel(messenger, canalUpdater).setMethodCallHandler { call, result ->
            when (call.method) {
                "modoInstalacao" -> result.success(modoInstalacao())
                "installApk" -> {
                    val path = call.argument<String>("path")
                    val versao = call.argument<Number>("versionCode")?.toLong()
                    if (path.isNullOrEmpty() || versao == null) {
                        result.error("ARG", "faltou o arquivo ou a versão", null)
                    } else {
                        instalarApk(path, versao, result)
                    }
                }
                else -> result.notImplemented()
            }
        }

        MethodChannel(messenger, canalTef).setMethodCallHandler { call, result ->
            when (call.method) {
                "disponivel" -> result.success(idhDisponivel())
                "executar" -> executarTef(call.arguments, result)
                else -> result.notImplemented()
            }
        }
    }

    /** Dispara uma função do IDH ElginTef; a resposta volta no onActivityResult. */
    private fun executarTef(args: Any?, result: MethodChannel.Result) {
        if (tefResult != null) {
            result.error("BUSY", "Transação TEF em andamento", null)
            return
        }
        @Suppress("UNCHECKED_CAST")
        val extras = (args as? Map<String, Any?>) ?: emptyMap()
        try {
            val i = Intent(tefAction)
            for ((k, v) in extras) i.putExtra(k, "$v")
            tefResult = result
            startActivityForResult(i, tefRequest)
        } catch (e: Exception) {
            tefResult = null
            result.error("TEF", e.message ?: "falha ao iniciar o TEF", null)
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == instalacaoRequest) {
            // O instalador devolve "cancelado" mesmo quando a pessoa aceita, e a
            // instalação segue. Por isso NÃO se abandona a sessão aqui: quem diz o
            // que aconteceu é o receptor.
            principal.removeCallbacks(venceConfirmacao)
            if (sessaoInstalacao != null) {
                soltarParaInstalar("pela resposta da pergunta")
                principal.postDelayed(venceResultado, prazoDoResultadoMs)
            }
            return
        }
        if (requestCode != tefRequest) return
        val pendente = tefResult
        tefResult = null
        val retorno = data?.getStringExtra("retorno")
        // Sem retorno (ex.: RESULT_CANCELED) → sinaliza cancelamento p/ o Dart.
        pendente?.success(
            if (!retorno.isNullOrEmpty()) retorno
            else "{\"mensagem\":\"Operação cancelada\"}",
        )
    }

    /**
     * O dono do aparelho prende em silêncio, então pode repetir a cada volta à tela. Sem o papel,
     * o Android pergunta "fixar tela?" a cada vez: só na volta da manutenção, com a pessoa ali.
     */
    override fun onResume() {
        super.onResume()
        if (!querPrender || instalacaoResult != null) return
        if (emManutencao || PoliticaDoTotem.ehDono(this)) {
            emManutencao = false
            prender()
        }
    }

    override fun onDestroy() {
        principal.removeCallbacks(venceConfirmacao)
        principal.removeCallbacks(venceResultado)
        pararDeOuvirOAndamento()
        soltarReceptor()
        super.onDestroy()
    }

    private fun prender() {
        try {
            startLockTask()
        } catch (e: Exception) {
            Log.w("GoGeM", "não prendeu a tela: ${e.message}")
        }
    }

    private fun soltar() {
        try {
            stopLockTask()
        } catch (e: Exception) {
        }
    }

    /**
     * Sai do totem para mexer no aparelho (rede, som, impressora). Com o GoGeM de tela inicial,
     * fechar o app só o abriria de novo: em vez disso, abre as Configurações do Android, e o
     * botão Início volta para o totem (que prende a tela de novo). `false` = o app não é a tela
     * inicial, ou o aparelho não tem as Configurações: quem chamou fecha o app, como antes.
     */
    private fun abrirManutencao(): Boolean {
        soltar()
        if (!PoliticaDoTotem.ehTelaInicial(this)) return false
        return try {
            startActivity(
                Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            emManutencao = true
            true
        } catch (e: Exception) {
            false
        }
    }

    /** IDH ElginTef instalado e capaz de atender o Intent? */
    private fun idhDisponivel(): Boolean = try {
        Intent(tefAction).resolveActivity(packageManager) != null
    } catch (e: Exception) {
        false
    }

    /** Como este aparelho instala uma versão nova (o Dart decide quando). */
    private fun modoInstalacao(): String {
        if (PoliticaDoTotem.ehDono(this)) return "silencioso"
        val liberado = Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
            packageManager.canRequestPackageInstalls()
        return if (liberado) "confirmacao" else "sem_permissao"
    }

    /**
     * O arquivo é mesmo a versão publicada do totem? Sem ninguém olhando a tela, esta é a última
     * conferência antes de trocar o app — e o Android não deixa voltar para uma versão menor.
     *  - o código da versão digitado errado ao publicar deixaria o totem baixando e instalando a
     *    mesma coisa sem parar;
     *  - o APK de teste aprova o cartão sozinho: num totem da loja, venderia sem cobrar.
     */
    private fun motivoParaNaoInstalar(path: String, versao: Long): String? {
        val novo = packageManager.getPackageArchiveInfo(path, PackageManager.GET_RECEIVERS)
            ?: return "o arquivo não é um aplicativo"
        if (novo.packageName != packageName) return "o arquivo é de outro app (${novo.packageName})"
        val codigo = codigoDe(novo)
        if (codigo != versao) return "o arquivo é a versão $codigo, e a publicada é a $versao"
        val instalado = packageManager.getPackageInfo(packageName, PackageManager.GET_RECEIVERS)
        if (codigo <= codigoDe(instalado)) return "a versão $codigo não é mais nova que a instalada"
        if (temODono(instalado) && !temODono(novo)) return "o arquivo não é o app do totem da loja"
        return null
    }

    private fun codigoDe(p: PackageInfo): Long =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            p.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            p.versionCode.toLong()
        }

    private fun temODono(p: PackageInfo): Boolean =
        p.receivers?.any { it.name == PoliticaDoTotem.CLASSE_DO_DONO } == true

    private fun instalarApk(path: String, versao: Long, result: MethodChannel.Result) {
        if (instalacaoResult != null) {
            result.error("BUSY", "Instalação em andamento", null)
            return
        }
        instalacaoResult = result
        // Conferir e copiar 45 MB na thread principal congelaria a tela do totem.
        Thread {
            var sessao: Int? = null
            try {
                val recusa = motivoParaNaoInstalar(path, versao)
                if (recusa != null) throw IllegalStateException(recusa)
                val installer = packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(
                    PackageInstaller.SessionParams.MODE_FULL_INSTALL,
                )
                params.setAppPackageName(packageName)
                val nova = installer.createSession(params)
                sessao = nova
                val apk = File(path)
                installer.openSession(nova).use { session ->
                    apk.inputStream().use { input ->
                        session.openWrite("gogem.apk", 0, apk.length()).use { output ->
                            input.copyTo(output)
                            session.fsync(output)
                        }
                    }
                }
                principal.post { entregarAoAndroid(nova) }
            } catch (e: Exception) {
                principal.post {
                    sessaoInstalacao = sessao
                    encerrarInstalacao(abandonar = true, erro = e.message ?: "falha ao preparar")
                }
            }
        }.start()
    }

    /** A partir daqui o Android pode fechar o app a qualquer momento. */
    private fun entregarAoAndroid(sessao: Int) {
        sessaoInstalacao = sessao
        try {
            // Ação sorteada por instalação: em Android < 13 o receptor registrado em
            // código é visível a outros apps, e ele abre o Intent que recebe.
            val acao = "$packageName.INSTALACAO.${UUID.randomUUID()}"
            ligarReceptor(acao)
            var flags = PendingIntent.FLAG_UPDATE_CURRENT
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                flags = flags or PendingIntent.FLAG_MUTABLE
            }
            val pendente = PendingIntent.getBroadcast(
                this,
                sessao,
                Intent(acao).setPackage(packageName),
                flags,
            )
            // Quem confirma na tela ainda vai tocar em Instalar: aí a tela solta depois do toque.
            if (PoliticaDoTotem.ehDono(this)) soltarParaInstalar("antes de entregar")
            principal.postDelayed(venceResultado, prazoDoResultadoMs)
            packageManager.packageInstaller.openSession(sessao).use {
                it.commit(pendente.intentSender)
            }
        } catch (e: Exception) {
            encerrarInstalacao(abandonar = true, erro = e.message ?: "falha ao instalar")
        }
    }

    /**
     * O Android fecha o app para trocar os arquivos. Com a tela presa nessa hora, a trava ficaria
     * sem dono e nada mais abriria (erro 101, ERR-042): solta antes; se não instalar, prende.
     */
    private fun soltarParaInstalar(quando: String) {
        soltaParaInstalar = true
        soltar()
        Log.i("GoGeM", "atualização: a tela foi solta $quando")
    }

    private fun ouvirOAndamento() {
        if (linhaDoAndamento != null) return
        val linha = HandlerThread("gogem-atualizacao")
        linhaDoAndamento = linha
        try {
            linha.start()
            packageManager.packageInstaller
                .registerSessionCallback(andamentoDaInstalacao, Handler(linha.looper))
        } catch (e: Exception) {
            Log.w("GoGeM", "atualização: sem o andamento, a tela solta pela resposta: ${e.message}")
        }
    }

    private fun pararDeOuvirOAndamento() {
        val linha = linhaDoAndamento ?: return
        linhaDoAndamento = null
        try {
            packageManager.packageInstaller.unregisterSessionCallback(andamentoDaInstalacao)
        } catch (e: Exception) {
        }
        linha.quitSafely()
    }

    /**
     * Abre a confirmação na MESMA tarefa (sem NEW_TASK): com a tela fixada, abrir
     * outra tarefa seria recusado pelo Android.
     */
    private fun abrirConfirmacao(confirmar: Intent) {
        principal.removeCallbacks(venceResultado)
        ouvirOAndamento()
        try {
            startActivityForResult(confirmar, instalacaoRequest)
            principal.postDelayed(venceConfirmacao, prazoDaConfirmacaoMs)
        } catch (e: Exception) {
            Log.w("GoGeM", "atualização: não abriu a confirmação: ${e.message}")
            encerrarInstalacao(abandonar = true, erro = "o Android não abriu a confirmação")
        }
    }

    private fun encerrarInstalacao(
        abandonar: Boolean,
        desfecho: String? = null,
        erro: String? = null,
    ) {
        val result = instalacaoResult ?: return
        instalacaoResult = null
        val sessao = sessaoInstalacao
        sessaoInstalacao = null
        principal.removeCallbacks(venceConfirmacao)
        principal.removeCallbacks(venceResultado)
        pararDeOuvirOAndamento()
        soltarReceptor()
        if (abandonar && sessao != null) {
            try {
                packageManager.packageInstaller.abandonSession(sessao)
            } catch (e: Exception) {
            }
        }
        if (soltaParaInstalar) {
            soltaParaInstalar = false
            if (querPrender) prender()
        }
        if (erro != null) result.error("INSTALL", erro, null) else result.success(desfecho)
    }

    private fun ligarReceptor(acao: String) {
        soltarReceptor()
        val filtro = IntentFilter(acao)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(receptorInstalacao, filtro, Context.RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(receptorInstalacao, filtro)
        }
        receptorLigado = true
    }

    private fun soltarReceptor() {
        if (!receptorLigado) return
        receptorLigado = false
        try {
            unregisterReceiver(receptorInstalacao)
        } catch (e: Exception) {
        }
    }
}
