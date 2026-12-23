# The REST API and the dashboard in one image.
#
#   docker build -t eventschema .
#
# docker-compose.yml shows how to run it with PostgreSQL and Redis.

FROM node:26-bookworm-slim AS build
WORKDIR /src
ENV CI=true
RUN npm install --global pnpm@10.28.0
# Dependencies only change with the lockfile, so they get a layer of their own.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile \
  && pnpm build \
  && pnpm deploy --legacy --prod --filter @eventschema/api /out

FROM node:26-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DASHBOARD_DIR=/app/dashboard
WORKDIR /app
COPY --from=build /out ./
COPY --from=build /src/apps/dashboard/dist ./dashboard
COPY LICENSE ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Node.js receives signals directly, and finishes running requests before it stops.
CMD ["node", "dist/main.js"]
