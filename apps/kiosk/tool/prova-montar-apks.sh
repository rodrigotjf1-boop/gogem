#!/usr/bin/env bash
# Monta os APKs da prova no emulador (tool/prova-no-emulador.mjs), depois do `flutter create`.
#
#   bash tool/prova-montar-apks.sh <pasta de saída>
#
# O mesmo app e o mesmo Android do APK da loja; só mudam o endereço da API (o servidor da prova), o
# PIN do painel e os prazos, que na loja são de minutos. Assinados com a chave de depuração do
# executor: nenhum deles instala por cima do app de um totem.
set -euo pipefail

cd "$(dirname "$0")/.."

mkdir -p "${1:?uso: bash tool/prova-montar-apks.sh <pasta de saída>}"
SAIDA="$(cd "$1" && pwd)"

montar() { # <nome do arquivo> <código da versão>
  flutter build apk --release \
    --target-platform android-x64 \
    --build-number "$2" \
    --dart-define=GOGEM_API_URL=http://10.0.2.2:8787/api/v1 \
    --dart-define=GOGEM_PRINTER=usb \
    --dart-define=GOGEM_PAYMENT_PROVIDER=mppoint \
    --dart-define=GOGEM_KIOSK_LOCK=true \
    --dart-define=GOGEM_ADMIN_PIN=1234 \
    --dart-define=GOGEM_ATUALIZA_PASSO_SEG=5 \
    --dart-define=GOGEM_ATUALIZA_CONSULTA_SEG=5 \
    --dart-define=GOGEM_ATUALIZA_PARADO_SEG=20 \
    --dart-define=GOGEM_ATUALIZA_FALHA_SEG=15
  cp build/app/outputs/flutter-apk/app-release.apk "$SAIDA/$1.apk"
}

bash tool/preparar-android.sh totem
for versao in 45 46 47 48; do
  montar "totem-$versao" "$versao"
done

# O de teste, que um totem da loja tem de recusar: o manifesto volta ao versionado.
git checkout -- android/app/src/main/AndroidManifest.xml
rm android/app/src/main/res/xml/dono_do_aparelho.xml
bash tool/preparar-android.sh teste
montar teste-50 50

# A 48 assinada por outra pessoa.
CHAVE="$(mktemp -d)/outra.jks"
SENHA="$(head -c 16 /dev/urandom | base64)"
keytool -genkeypair -keystore "$CHAVE" -storepass "$SENHA" -alias outra \
  -keyalg RSA -keysize 2048 -validity 1 -dname CN=outra
FERRAMENTAS="$ANDROID_HOME/build-tools/$(ls "$ANDROID_HOME/build-tools" | sort -V | tail -n 1)"
"$FERRAMENTAS/apksigner" sign --ks "$CHAVE" --ks-pass "pass:$SENHA" \
  --out "$SAIDA/outra-chave-48.apk" "$SAIDA/totem-48.apk"

ls -l "$SAIDA"
