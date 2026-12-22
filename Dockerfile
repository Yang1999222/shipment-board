# 物流进度看板：一个容器跑 API + 前端（SERVE_DIST）。
#   docker compose up -d          # 见 compose.yaml
# 数据在 /app/data（PGlite），自动备份在 /app/backups/auto，都应挂卷。

# ---- build: typecheck + vite build ----
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# ---- runtime: production deps only ----
FROM node:24-bookworm-slim
# 设置 →「关于与诊断」shows this build: docker build --build-arg BUILD_COMMIT=$(git rev-parse --short HEAD) .
ARG BUILD_COMMIT=""
ARG BUILD_DATE=""
ENV BUILD_COMMIT=$BUILD_COMMIT \
    BUILD_DATE=$BUILD_DATE
ENV NODE_ENV=production \
    SERVE_DIST=1 \
    API_HOST=0.0.0.0 \
    API_PORT=43125 \
    PGLITE_DATA_DIR=/app/data/pglite \
    BACKUP_DIR=/app/backups/auto
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# The server imports shared domain code from src/ and shared/, and track providers from scripts/.
COPY server ./server
COPY src ./src
COPY shared ./shared
COPY scripts ./scripts
COPY --from=build /app/dist ./dist
RUN mkdir -p /app/data /app/backups && chown -R node:node /app/data /app/backups
USER node
VOLUME ["/app/data", "/app/backups"]
EXPOSE 43125
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:43125/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--experimental-transform-types", "--no-warnings", "server/index.ts"]
