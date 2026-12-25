# syntax=docker/dockerfile:1
# 自建部署用的镜像，步骤见 docs/runbook/server.md
FROM node:22-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
# 为小内存服务器设置：限制 JS 堆，减少 glibc 内存碎片
ENV NODE_OPTIONS=--max-old-space-size=160
ENV MALLOC_ARENA_MAX=2
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/scripts/start-server.mjs ./
USER node
EXPOSE 3000
CMD ["node", "start-server.mjs"]
