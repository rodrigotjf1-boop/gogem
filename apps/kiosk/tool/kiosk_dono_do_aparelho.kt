// O totem da loja como DONO DO APARELHO (device owner do Android).
//
// Só com esse papel o Android instala uma versão nova SEM pedir o toque em "Instalar"
// (PackageInstaller.Session.commit: "there will be no user intervention"). Ele é dado uma vez
// por totem, pelo ADB, com o GoGeM já instalado: ver tool/totem-dono-do-aparelho.sh.
//
// ATENÇÃO: o papel fica preso ao NOME da classe. Renomear ou tirar `DonoDoAparelho` de uma
// versão futura faz o totem perder o papel e voltar a pedir o toque. A MainActivity recusa um
// APK sem ela (`motivoParaNaoInstalar`), a publicação no Console também, e o build de produção
// não sai (build-apk.yml).
//
// As duas classes entram no manifesto só do APK da loja (tool/preparar-android.sh totem). No
// pacote da Google Play e no APK de teste elas não são declaradas: lá quem atualiza é a Play ou
// a pessoa.
package br.com.dms.gogem_kiosk

import android.app.admin.DeviceAdminReceiver
import android.app.admin.DevicePolicyManager
import android.app.role.RoleManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log

class DonoDoAparelho : DeviceAdminReceiver()

/**
 * A versão nova acabou de entrar: o Android fechou o app para trocar os arquivos, e quem fica na
 * tela pode ser o menu do aparelho. Traz o totem de volta sem esperar alguém tocar.
 */
class AtualizacaoConcluida : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (!PoliticaDoTotem.ehTelaInicial(context)) return
        Log.i("GoGeM", "atualização: versão nova instalada, abrindo o totem")
        PoliticaDoTotem.aplicar(context)
        PoliticaDoTotem.abrirTelaInicial(context)
    }
}

object PoliticaDoTotem {
    const val CLASSE_DO_DONO = "br.com.dms.gogem_kiosk.DonoDoAparelho"

    /** O pinpad da Elgin (TEF) abre por cima do totem: precisa passar com a tela presa. */
    private const val PINPAD = "com.elgin.e1.digitalhub"

    /** Quem mostra "Permitir que o GoGeM acesse a impressora?" (ver [janelaDaImpressora]). */
    private const val JANELAS_DO_ANDROID = "com.android.systemui"

    @Volatile private var perguntaDaImpressora = false

    private fun dpm(c: Context) =
        c.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager

    private fun dono(c: Context) = ComponentName(c.packageName, CLASSE_DO_DONO)

    fun ehDono(c: Context): Boolean = try {
        dpm(c).isDeviceOwnerApp(c.packageName)
    } catch (e: Exception) {
        false
    }

    /** O GoGeM é a tela inicial deste aparelho? */
    fun ehTelaInicial(c: Context): Boolean {
        if (ehDono(c)) return true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val papeis = c.getSystemService(RoleManager::class.java)
            return papeis?.isRoleHeld(RoleManager.ROLE_HOME) == true
        }
        val inicial = c.packageManager
            .resolveActivity(telaInicial(), PackageManager.MATCH_DEFAULT_ONLY)
        return inicial?.activityInfo?.packageName == c.packageName
    }

    /**
     * Quem pode aparecer com a tela presa, e o GoGeM como tela inicial fixa. Pode repetir: a
     * preferência de tela inicial é refeita, senão o Android empilharia uma por vez.
     */
    fun aplicar(c: Context) {
        if (!ehDono(c)) return
        try {
            liberarNaTelaPresa(c)
            val inicio = IntentFilter(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_HOME)
                addCategory(Intent.CATEGORY_DEFAULT)
            }
            dpm(c).clearPackagePersistentPreferredActivities(dono(c), c.packageName)
            dpm(c).addPersistentPreferredActivity(
                dono(c),
                inicio,
                ComponentName(c, MainActivity::class.java),
            )
        } catch (e: Exception) {
            Log.w("GoGeM", "dono do aparelho: não aplicou as regras: ${e.message}")
        }
    }

    /**
     * A impressora trocada pede a permissão numa janela do Android, que a tela presa barra. Ela
     * passa só enquanto a pergunta está aberta.
     */
    fun janelaDaImpressora(c: Context, aberta: Boolean) {
        perguntaDaImpressora = aberta
        if (!ehDono(c)) return
        try {
            liberarNaTelaPresa(c)
        } catch (e: Exception) {
            Log.w("GoGeM", "dono do aparelho: janela da impressora: ${e.message}")
        }
    }

    private fun liberarNaTelaPresa(c: Context) {
        val passam = mutableListOf(c.packageName, PINPAD)
        if (perguntaDaImpressora) passam.add(JANELAS_DO_ANDROID)
        dpm(c).setLockTaskPackages(dono(c), passam.toTypedArray())
    }

    /**
     * Devolve o aparelho: sem o papel, o GoGeM pode ser desinstalado e o totem volta a pedir o
     * toque para atualizar. O Android não desinstala um app que é dono do aparelho, e só o
     * próprio app consegue devolver.
     */
    fun devolver(c: Context): Boolean {
        if (!ehDono(c)) return true
        try {
            dpm(c).clearPackagePersistentPreferredActivities(dono(c), c.packageName)
            dpm(c).setLockTaskPackages(dono(c), emptyArray())
        } catch (e: Exception) {
            Log.w("GoGeM", "dono do aparelho: não limpou as regras: ${e.message}")
        }
        try {
            @Suppress("DEPRECATION")
            dpm(c).clearDeviceOwnerApp(c.packageName)
        } catch (e: Exception) {
            Log.w("GoGeM", "dono do aparelho: não devolveu: ${e.message}")
        }
        return !ehDono(c)
    }

    /**
     * Pela tela inicial, e não pelo nome da MainActivity: assim o Android entrega o pedido à que
     * já estiver aberta, em vez de abrir uma segunda.
     */
    fun abrirTelaInicial(c: Context) {
        try {
            c.startActivity(telaInicial().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            Log.w("GoGeM", "atualização: não abriu a tela inicial: ${e.message}")
        }
    }

    private fun telaInicial() = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
}
