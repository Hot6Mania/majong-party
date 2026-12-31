# Authoritative Online MCR Server Docker Image (x86_64 & OCI ARM64 Ampere compatible)
# Build context MUST be the repository root so `server/` can directly import `src/mcr/`!
FROM node:24-slim

WORKDIR /app

# Copy shared pure-TS MCR engine, online protocol/tier metadata, and heuristic bot
COPY src/mcr ./src/mcr
COPY src/online ./src/online
COPY src/session/types.ts ./src/session/types.ts
COPY src/ai/engines/heuristicBot.ts ./src/ai/engines/heuristicBot.ts
COPY src/ai/features/action235.ts ./src/ai/features/action235.ts

# Copy server source
COPY server/package.json ./server/package.json
COPY server/tsconfig.json ./server/tsconfig.json
COPY server/src ./server/src

RUN mkdir -p /app/data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8780 \
    DB_PATH=/app/data/online.sqlite

EXPOSE 8780

HEALTHCHECK --interval=20s --timeout=5s --retries=3 --start-period=8s \
  CMD node -e "fetch('http://127.0.0.1:8780/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--experimental-transform-types", "/app/server/src/index.ts"]
