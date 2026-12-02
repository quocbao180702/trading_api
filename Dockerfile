# syntax=docker/dockerfile:1.7

# =============================================================================
# Stage 1: Base image with pnpm package manager
# =============================================================================
FROM node:24-slim AS base

WORKDIR /app
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN npm install -g pnpm@12.23.0

# =============================================================================
# Stage 2: Full dependencies (dev + prod) for TypeScript/NestJS build
# =============================================================================
FROM base AS deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile

# =============================================================================
# Stage 3: Production-only dependencies (minimal attack surface & image size)
# =============================================================================
FROM base AS prod-deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod

# =============================================================================
# Stage 4: Compile NestJS TypeScript source into dist/
# =============================================================================
FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY package.json pnpm-lock.yaml tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src

RUN pnpm run build

# =============================================================================
# Stage 5: Hardened non-root production runtime
# =============================================================================
FROM node:24-slim AS runner

# tini reaps zombie processes and forwards SIGTERM/SIGINT cleanly to Node.js
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/*

ARG GIT_SHA=unknown

ENV NODE_ENV=production
ENV PORT=3000
ENV OBSERVE_SERVICE_VERSION=${GIT_SHA}

WORKDIR /app

COPY --chown=node:node package.json ./
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --chown=node:node drizzle ./drizzle

# Never run production Node.js processes as root
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
