#!/usr/bin/env bash
# Faz do GoGeM o DONO DO APARELHO num totem da loja: daí em diante o totem recebe as versões novas
# sozinho, sem ninguém tocar em "Instalar", e a tela fica presa no app sem saída.
#
#   bash tool/totem-dono-do-aparelho.sh <ip ou serial> <app-release.apk>
#
# Uma vez por totem, num computador da rede da loja, com o totem SEM cliente. Pode repetir. Não
# apaga nada: o pareamento, as vendas e a permissão da impressora continuam.
#
#   ADB      o adb, se não estiver no PATH (ex.: /c/Android/Sdk/platform-tools/adb.exe)
#   MODELO   o modelo esperado, para não mexer no aparelho errado (padrão: WW_Tinker_Board; "*" = qualquer)
#
# Para desfazer: painel do totem > DEVOLVER O APARELHO. O Android não desinstala nem limpa um app
# que é dono do aparelho, e só o próprio app consegue devolver.
set -uo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash: não trocar "/..." por caminho do Windows

PACOTE=br.com.dms.gogem_kiosk
DONO=br.com.dms.gogem_kiosk/.DonoDoAparelho
ADB="${ADB:-adb}"
MODELO="${MODELO:-WW_Tinker_Board}"

parar() {
  echo "PAROU: $1" >&2
  exit 1
}

if [ $# -ne 2 ]; then
  echo "uso: bash tool/totem-dono-do-aparelho.sh <ip ou serial> <app-release.apk>" >&2
  exit 2
fi
S="$1"
APK="$2"

no() { "$ADB" -s "$S" shell "$@" < /dev/null 2>&1 | tr -d '\r'; }

trava() { no dumpsys activity activities | grep -o 'mLockTaskModeState=[A-Z]*' | head -1 | cut -d= -f2; }

versao() { no dumpsys package "$PACOTE" | grep -o 'versionCode=[0-9]*' | head -1 | cut -d= -f2; }

dono_atual() { no dumpsys device_policy | grep -A4 'Device Owner:' | grep -o 'package=[A-Za-z0-9_.]*' | head -1 | cut -d= -f2; }

# Conta em vez de `grep -q`, que sai no primeiro achado: quem ainda escreve no cano é interrompido e,
# com pipefail, o que foi achado vira "não achei" de vez em quando (ERR-088).
tem() { [ "$(grep -ac -- "$1")" != 0 ]; }

# Fechar o app com a tela fixada deixa a trava presa, e nada mais abre (erro 101). O primeiro
# pedido às vezes responde que não há trava e não solta (ERR-042).
soltar() {
  local i
  for i in 1 2 3 4; do
    no am task lock stop > /dev/null
    [ "$(trava)" = NONE ] && return 0
    sleep 1
  done
  return 1
}

[ -f "$APK" ] || parar "não achei o arquivo $APK."
if command -v cygpath > /dev/null; then APK="$(cygpath -m "$APK")"; fi
# O APK de teste e o da Google Play não têm o dono do aparelho (preparar-android.sh).
unzip -p "$APK" AndroidManifest.xml | tr -d '\000' | tem DonoDoAparelho ||
  parar "este APK não é o do totem da loja (falta o dono do aparelho). Use o build-apk.yml, perfil producao, versão 0.6.14 ou mais nova."

if [[ "$S" =~ ^[0-9]+(\.[0-9]+){3}(:[0-9]+)?$ ]]; then
  [[ "$S" == *:* ]] || S="$S:5555"
  "$ADB" connect "$S" > /dev/null
fi
[ "$("$ADB" -s "$S" get-state 2> /dev/null | tr -d '\r')" = device ] ||
  parar "o aparelho $S não respondeu ao adb."

modelo="$(no getprop ro.product.model)"
[ "$MODELO" = '*' ] || [ "$modelo" = "$MODELO" ] ||
  parar "o aparelho $S é um \"$modelo\", e não o totem ($MODELO)."
echo "aparelho: $modelo, Android $(no getprop ro.build.version.release), GoGeM $(versao)"

dono="$(dono_atual)"
if [ -n "$dono" ] && [ "$dono" != "$PACOTE" ]; then
  parar "o aparelho já tem outro dono: $dono."
fi
if [ -z "$dono" ]; then
  # O que o Android exige para aceitar um dono com o aparelho já em uso.
  no pm list features | tem android.software.device_admin ||
    parar "este Android não aceita um dono do aparelho (falta o recurso device_admin)."
  [ "$(no pm list users | grep -c 'UserInfo{')" = 1 ] ||
    parar "o aparelho tem mais de um usuário do Android: deixe só o principal."
  contas="$(no dumpsys account | grep -o 'Accounts: [0-9]*' | head -1 | cut -d' ' -f2)"
  [ "$contas" = 0 ] ||
    parar "o aparelho tem ${contas:-?} conta(s) cadastrada(s): remova em Configurações > Contas e rode de novo."
fi

echo "instalando $(basename "$APK")"
soltar || true
"$ADB" -s "$S" install -r "$APK" < /dev/null || parar "o Android recusou o arquivo (motivo acima)."
no cmd package set-home-activity "$PACOTE/.MainActivity" > /dev/null
no appops set "$PACOTE" REQUEST_INSTALL_PACKAGES allow > /dev/null

if [ -z "$dono" ]; then
  resposta="$(no dpm set-device-owner "$DONO")"
  [ "$(dono_atual)" = "$PACOTE" ] || parar "o Android não aceitou o dono do aparelho: $resposta"
  # Já aberto, o app não sabe que virou dono: reabre para prender a tela em silêncio.
  soltar || true
  no am force-stop "$PACOTE" > /dev/null
fi

# No aparelho que ainda não foi desligado desde a instalação, o menu de fábrica segue aberto por
# baixo. Se o GoGeM cair, é ele que aparece, e com a tela presa nem o botão Início sai dali (ERR-087).
telas_iniciais="$(no cmd package query-activities --brief \
  -a android.intent.action.MAIN -c android.intent.category.HOME | grep -o '[A-Za-z0-9_.]*/' | tr -d /)"
for p in $telas_iniciais; do
  [ "$p" = "$PACOTE" ] || no am force-stop "$p" > /dev/null
done
no am start -a android.intent.action.MAIN -c android.intent.category.HOME > /dev/null

echo "esperando o totem abrir"
for _ in $(seq 1 30); do
  [ "$(trava)" = LOCKED ] && break
  sleep 2
done
echo "GoGeM $(versao) · dono do aparelho: $(dono_atual) · trava da tela: $(trava)"
[ "$(dono_atual)" = "$PACOTE" ] || parar "o GoGeM não ficou como dono do aparelho."
if [ "$(trava)" = LOCKED ]; then
  echo "PRONTO: este totem passa a atualizar sozinho."
else
  # A tela só prende no totem pareado com uma loja.
  echo "PRONTO, com um aviso: a tela ainda não está presa. Confira se o totem está pareado e aberto."
fi
