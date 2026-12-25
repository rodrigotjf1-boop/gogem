#!/usr/bin/env bash
# Prepara o projeto Android do totem, depois do `flutter create`: manifesto, tela inicial, dono do
# aparelho e os canais nativos de tool/ (a pasta android/ não é versionada, só o manifesto).
#
#   bash tool/preparar-android.sh <totem|teste|play>
#
#   totem  o APK da loja (build-apk.yml, perfil producao): abre ao ligar e pode ser o dono do
#          aparelho, que instala versão nova sem pedir toque.
#   teste  o APK para celular: nem tela inicial, nem dono do aparelho.
#   play   o pacote da Google Play: tela inicial, sem a permissão de instalar pacotes.
#
# Um lugar só para os três e para a prova no emulador (totem-atualiza-sozinho.yml): o que se prova
# é o que vai para a loja.
set -euo pipefail

cd "$(dirname "$0")/.."

PERFIL="${1:-}"
case "$PERFIL" in
  totem | teste | play) ;;
  *)
    echo "uso: bash tool/preparar-android.sh <totem|teste|play>" >&2
    exit 2
    ;;
esac

MANIFESTO=android/app/src/main/AndroidManifest.xml
XML=android/app/src/main/res/xml
KOTLIN=android/app/src/main/kotlin/br/com/dms/gogem_kiosk

falhou() {
  echo "::error::$1" >&2
  exit 1
}

[ -f "$MANIFESTO" ] || falhou "Não achei o $MANIFESTO: rode antes o flutter create."

# O `flutter create` só declara a INTERNET nos manifestos de debug/profile, e o filtro do USB é
# por onde o Android libera a Epson ao plugar. Os dois vêm no manifesto versionado: se um deles
# sumir, o totem sairia sem rede ou sem impressora.
grep -q 'android.permission.INTERNET' "$MANIFESTO" || falhou "Manifesto sem a permissão INTERNET."
grep -q 'USB_DEVICE_ATTACHED' "$MANIFESTO" || falhou "Manifesto sem o filtro da impressora USB."

mkdir -p "$XML"
printf '%s\n' '<resources><usb-device vendor-id="1208"/></resources>' > "$XML/device_filter.xml"

# O GoGeM é a TELA INICIAL do totem (HOME): abre sozinho ao ligar e volta depois de um travamento
# (ERR-046; sem isso, quem abria ao ligar era o app antigo). No celular de teste, não: seria trocar
# a tela inicial do aparelho da pessoa.
if [ "$PERFIL" != teste ] && ! grep -q 'android.intent.category.HOME' "$MANIFESTO"; then
  perl -0pi -e 's#(<category android:name="android\.intent\.category\.LAUNCHER"/>)#$1\n                <category android:name="android.intent.category.HOME"/>\n                <category android:name="android.intent.category.DEFAULT"/>#' "$MANIFESTO"
  grep -q 'android.intent.category.HOME' "$MANIFESTO" ||
    falhou "Não achei a categoria LAUNCHER no manifesto: o GoGeM não viraria a tela inicial."
fi

# O dono do aparelho (device owner) e o aviso de que a versão nova entrou: tool/kiosk_dono_do_aparelho.kt.
if [ "$PERFIL" = totem ] && ! grep -q 'DonoDoAparelho' "$MANIFESTO"; then
  cat > "$XML/dono_do_aparelho.xml" << 'FIM'
<?xml version="1.0" encoding="utf-8"?>
<device-admin xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-policies/>
</device-admin>
FIM
  RECEPTORES="$(mktemp)"
  cat > "$RECEPTORES" << 'FIM'
        <receiver
            android:name=".DonoDoAparelho"
            android:exported="true"
            android:permission="android.permission.BIND_DEVICE_ADMIN">
            <meta-data
                android:name="android.app.device_admin"
                android:resource="@xml/dono_do_aparelho"/>
            <intent-filter>
                <action android:name="android.app.action.DEVICE_ADMIN_ENABLED"/>
            </intent-filter>
        </receiver>
        <receiver
            android:name=".AtualizacaoConcluida"
            android:exported="false">
            <intent-filter>
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED"/>
            </intent-filter>
        </receiver>
FIM
  RECEPTORES="$RECEPTORES" perl -0pi -e 'BEGIN { local $/; open(my $f, "<", $ENV{RECEPTORES}) or die $!; $r = <$f>; } s#([ \t]*</application>)#$r$1#' "$MANIFESTO"
  rm -f "$RECEPTORES"
  grep -q 'android:name=".DonoDoAparelho"' "$MANIFESTO" ||
    falhou "Não declarei o dono do aparelho no manifesto: o totem não atualizaria sozinho."
  grep -q 'android:name=".AtualizacaoConcluida"' "$MANIFESTO" ||
    falhou "Não declarei o aviso de versão nova no manifesto."
fi

# A Play proíbe o app de se atualizar por fora dela e só aceita a REQUEST_INSTALL_PACKAGES de quem
# INSTALA outros apps como função principal (ERR-058). Com tools:node="remove", sai também a de
# qualquer plugin na mescla do manifesto.
if [ "$PERFIL" = play ]; then
  grep -q 'xmlns:tools=' "$MANIFESTO" ||
    perl -0pi -e 's#<manifest xmlns:android="http://schemas\.android\.com/apk/res/android"#$& xmlns:tools="http://schemas.android.com/tools"#' "$MANIFESTO"
  perl -0pi -e 's#<uses-permission android:name="android\.permission\.REQUEST_INSTALL_PACKAGES"/>#<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" tools:node="remove"/>#' "$MANIFESTO"
  grep -q 'REQUEST_INSTALL_PACKAGES" tools:node="remove"' "$MANIFESTO" ||
    falhou "Não marquei a REQUEST_INSTALL_PACKAGES para sair do pacote da Play (ERR-058)."
fi

# Canais nativos: a MainActivity de tool/ no lugar da gerada (a única fonte, ERR-050). O caminho é
# o --org br.com.dms + gogem_kiosk, o MESMO pacote do campo: atualiza no lugar.
mkdir -p "$KOTLIN"
cp tool/kiosk_mainactivity.kt "$KOTLIN/MainActivity.kt"
cp tool/kiosk_usbprinter.kt "$KOTLIN/UsbPrinterPlugin.kt"
cp tool/kiosk_dono_do_aparelho.kt "$KOTLIN/DonoDoAparelho.kt"

echo "Android preparado para: $PERFIL"
grep -nE 'uses-permission|category\.(LAUNCHER|HOME|DEFAULT)|USB_DEVICE_ATTACHED|<receiver|\.DonoDoAparelho|\.AtualizacaoConcluida' "$MANIFESTO"
