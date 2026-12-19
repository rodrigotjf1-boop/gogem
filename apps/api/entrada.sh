#!/bin/sh
# Entrada da imagem da API (AG0, A35): o programa roda como o usuário `node`, nunca como root.
#
# Só esta entrada começa como root, e só para acertar o dono da pasta das mídias (MIDIA_PASTA): o volume
# que já existe foi gravado quando a API rodava como root, e sem isto a foto e a mídia nova dariam
# "permissão negada". Ela só mexe no que ainda não é do `node` (da segunda subida em diante, nada muda) e
# não segue link (`chown -h`): um link na pasta nunca leva o root a mexer em arquivo de fora dela.
# Depois, troca para o `node` com o `setpriv` e entrega o comando (o CMD da imagem ou o do painel).
set -eu

if [ "$(id -u)" = "0" ]; then
  pasta="${MIDIA_PASTA:-}"
  if [ -n "$pasta" ]; then
    mkdir -p "$pasta"
    find "$pasta" ! -user node -exec chown -h node:node {} +
  fi
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi

exec "$@"
