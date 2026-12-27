# 📌 Trasyi hub＋Webのコンテナイメージ（秘密情報は焼き込まない）
FROM oven/bun:1.4.4 AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/hub/package.json packages/hub/
COPY apps/web/package.json apps/web/
RUN bun install --frozen-lockfile
COPY packages/contracts packages/contracts
COPY packages/hub packages/hub
COPY apps/web apps/web
RUN cd apps/web && bun run build

# 📌 実行イメージ（hubとWeb配信物のみ）
FROM oven/bun:1.4.4-slim
ENV TZ=Asia/Tokyo \
    TRASYI_HOST=0.0.0.0 \
    TRASYI_PORT=8787 \
    TRASYI_DB=/var/lib/trasyi/trasyi.sqlite \
    TRASYI_WEB_DIST=/app/apps/web/dist
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages/contracts ./packages/contracts
COPY --from=build /app/packages/hub ./packages/hub
COPY --from=build /app/apps/web/dist ./apps/web/dist
RUN chmod -R a+rX /app
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD bun -e "const r=await fetch('http://127.0.0.1:8787/healthz');process.exit(r.ok?0:1)"
CMD ["bun", "packages/hub/src/main.ts"]
