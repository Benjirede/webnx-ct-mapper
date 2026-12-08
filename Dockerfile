# =========================================================================
# STAGE 1: BUILDER
# =========================================================================
FROM node:22-alpine AS builder
WORKDIR /app

# 1. Install build tools required for better-sqlite3 native compilation
RUN apk add --no-cache python3 make g++

# 2. Copy dependency manifests and install packages
COPY package*.json ./
RUN npm ci

# 3. Copy all source files (including next.config.ts)
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# 4. Limit Next.js build workers to 1 to prevent SQLITE_BUSY locks, then build
RUN node -e 'const fs=require("fs"); let c=fs.readFileSync("next.config.ts","utf8"); fs.writeFileSync("next.config.ts", c.replace("output:", "experimental: { cpus: 1 },\n  output:"));' && npm run build

# =========================================================================
# STAGE 2: RUNTIME CONTAINER ENGINE
# =========================================================================
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

RUN mkdir -p /app/data && chown -R nextjs:nodejs /app/data

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
ENV DATABASE_URL=/app/data/webnx_floor.db

CMD ["node", "server.js"]

