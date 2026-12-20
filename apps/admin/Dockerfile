# Admin (retaguarda) — build estático (Vite) servido por nginx.
# Contexto de build = RAIZ do monorepo (por causa do pnpm workspace).
#   docker build -f apps/admin/Dockerfile --build-arg VITE_API_URL=https://api.gogem.com.br/api/v1 .
#
# ATENÇÃO: o Vite bakeia VITE_API_URL em BUILD-TIME. Para trocar a URL da API,
# rebuild a imagem com o novo --build-arg.
#
# Node na versão EXATA (boletim do Node de 07/12/2026; a linha 20 está fora de
# suporte — ERR-037). Mesma versão no CI e no .nvmrc. O nginx do final não roda Node.

FROM node:24.24.0-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
# pnpm EXATO, o mesmo do CI e da API (ver o Dockerfile da API).
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /repo
# Repo inteiro ANTES do install (o .dockerignore da RAIZ exclui node_modules/
# dist/.git/apps/kiosk) → o --frozen-lockfile valida contra TODOS os manifests
# do workspace. Robusto quando o monorepo cresce (espelha o Dockerfile da API).
COPY . .
ARG VITE_API_URL=https://api.gogem.com.br/api/v1
ENV VITE_API_URL=$VITE_API_URL
RUN pnpm install --frozen-lockfile --filter @gogem/admin... \
 && pnpm -F @gogem/admin run build

# nginx sem root e numa linha com correção (AG0, A35): a base é a oficial, na linha estável 1.30 (a
# mesma dos sites da DMS), e o ajuste abaixo a faz rodar como o usuário `nginx`, com o pid e os
# temporários em /tmp. A variante "slim" vem sem o curl e os módulos, que aqui ninguém usa. A porta continua
# a 80, para o EasyPanel não mudar: o Docker deixa usuário comum abrir porta baixa dentro do
# contêiner (net.ipv4.ip_unprivileged_port_start=0, desde a 20.10). O imagens.yml prova o usuário,
# a porta 80, a rota do React e a saúde antes do merge.
FROM nginx:1.30-alpine-slim@sha256:2192246648c6f5e77d39051cc572201eca0eb006a4bad0347eeab4768415b682
# A base sai de tempos em tempos, e a correção do Alpine sai antes: o `apk upgrade` traz as peças do sistema em dia.
RUN apk upgrade --no-cache \
 && sed -i -e '/^user /d' -e 's,^pid .*;,pid /tmp/nginx.pid;,' \
  -e '/^http {/a client_body_temp_path /tmp/client_temp; proxy_temp_path /tmp/proxy_temp; fastcgi_temp_path /tmp/fastcgi_temp; uwsgi_temp_path /tmp/uwsgi_temp; scgi_temp_path /tmp/scgi_temp;' /etc/nginx/nginx.conf \
 && grep -q '^pid /tmp/nginx.pid;' /etc/nginx/nginx.conf && grep -q '^client_body_temp_path /tmp/client_temp;' /etc/nginx/nginx.conf
USER nginx
COPY apps/admin/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/admin/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1/ || exit 1
