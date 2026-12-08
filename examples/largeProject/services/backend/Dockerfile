# base
FROM node:22-alpine AS base
WORKDIR /app
RUN corepack enable
COPY package*.json pnpm-lock.yaml* pnpm-workspace.yaml* ./
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# development
FROM base AS dev
ARG EXEC_MODE
ARG INFRA_MODE
RUN touch .env
HEALTHCHECK --interval=2s --timeout=2s --start-period=3s --retries=10 \
  CMD ["node", "-e", "const p=Number(process.env.PORT); if(!p) process.exit(1); const s=require('net').connect(p,'127.0.0.1'); s.on('connect',()=>{s.end();process.exit(0)}); s.on('error',()=>process.exit(1));"]
CMD ["pnpm", "dev"]

# unit & integration testing
FROM base AS test
ARG EXEC_MODE
ARG INFRA_MODE
COPY . .
CMD ["pnpm", "test"]

# production build
FROM base AS builder
ARG EXEC_MODE
ARG INFRA_MODE
COPY . .
RUN pnpm build

# production runtime
FROM node:22-alpine AS prod
WORKDIR /app
RUN corepack enable
COPY package*.json pnpm-lock.yaml* pnpm-workspace.yaml* ./

RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --prod --frozen-lockfile

COPY --from=builder /app/dist ./dist

HEALTHCHECK --interval=2s --timeout=2s --start-period=3s --retries=10 \
  CMD ["node", "-e", "const p=Number(process.env.PORT); if(!p) process.exit(1); const s=require('net').connect(p,'127.0.0.1'); s.on('connect',()=>{s.end();process.exit(0)}); s.on('error',()=>process.exit(1));"]

CMD ["node", "dist/index.js"]
