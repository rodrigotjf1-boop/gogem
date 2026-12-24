# apps/api/Dockerfile — build da API GoGeM no monorepo pnpm.
# Contexto de build = RAIZ do repo. No EasyPanel: "Dockerfile path" = apps/api/Dockerfile.
#
# Base Debian (slim), NÃO Alpine: no Alpine o Prisma não detecta a libssl e o
# schema/migration engine quebra ("Could not parse schema engine response").
# Debian tem OpenSSL 3.0 e o Prisma funciona out-of-the-box (+ openssl explícito).
#
# Node na versão EXATA, na mesma variante (Debian bookworm): tag flutuante deixa o
# construtor reaproveitar camada velha em cache. 24.24.0 = boletim do Node de
# 07/12/2026 (e o de 10/11/2026, 24.22.3: HTTP/2, HTTP e TLS); antes, a 24.22.1 do
# boletim de 21/10/2026. A linha 20 está fora de suporte desde abril/2026 (ERR-037).
# Mesma versão no CI e no .nvmrc.
FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# pnpm EXATO, o mesmo do CI: "pnpm@9" pegaria a última 9.x do dia da construção. A lista
# travada está no formato 9.0 — uma linha mais nova do pnpm a reescreveria.
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app

# Build. Copiamos o repo inteiro ANTES do install (o .dockerignore exclui
# node_modules/dist/.git) para que o --frozen-lockfile valide contra TODOS os
# manifests do workspace — não quebra quando o workspace cresce (ex.: o admin
# entra na main). Troca cache de layer por robustez; aceitável para staging.
FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter @gogem/api... \
 && pnpm -F @gogem/api exec prisma generate \
 && pnpm -F @gogem/api run build
# Só as peças de produção seguem para a imagem final. O `pnpm prune --prod` limpa a raiz do monorepo e deixa as
# ferramentas de montagem dos pacotes; instalar de novo, do que já está baixado, não deixa nenhuma. O cliente do
# Prisma mora em node_modules: é gerado outra vez.
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules \
 && pnpm install --frozen-lockfile --prod --offline --filter @gogem/api... \
 && pnpm -F @gogem/api exec prisma generate

FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS runner
# openssl também no runtime: o `prisma migrate deploy` do CMD roda aqui.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/prisma ./apps/api/prisma
COPY --from=build /app/apps/api/package.json ./apps/api/
# Sem root (AG0, A35): a entrada acerta o dono da pasta das mídias e troca para o usuário `node`
# antes do CMD (ver apps/api/entrada.sh). O `sed` tira o CR de uma cópia feita no Windows; o
# `setpriv --version` falha a construção se a base perder o util-linux.
COPY apps/api/entrada.sh /usr/local/bin/gogem-entrada
RUN sed -i 's/\r$//' /usr/local/bin/gogem-entrada \
 && chmod 0755 /usr/local/bin/gogem-entrada \
 && setpriv --version
ENTRYPOINT ["/usr/local/bin/gogem-entrada"]
WORKDIR /app/apps/api
EXPOSE 3000
# Saúde pela rota que não toca no banco (GET /api/v1/health), na porta do PORT. O prazo inicial
# de 5 min cobre o `migrate deploy` da subida: no EasyPanel, o contêiner que fica "unhealthy" é
# trocado, e uma migration longa cortada no meio voltaria a cada subida.
HEALTHCHECK --interval=30s --timeout=5s --start-period=300s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Aplica migrations pendentes a cada subida, depois inicia.
# `prisma` (CLI) é DEPENDENCY (não devDep) → vem na instalação de produção e está
# disponível aqui em runtime para o `migrate deploy`. O `--no` usa SÓ o da imagem: fora
# de um terminal o npx assume "sim" e, se o pacote faltasse, baixaria a última versão do
# Prisma na hora de subir; com o `--no`, falha. O `--` logo depois do `--no` é obrigatório:
# sem ele, o npx toma o `prisma` como valor do `--no` e as opções com traço que vêm depois
# vão para o npm, não para o Prisma (ERR-063). O `imagens.yml` prova o mesmo comando dentro
# da imagem antes do merge.
CMD npx --no -- prisma migrate deploy && node dist/main.js
