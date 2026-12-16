FROM node:22-alpine

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@9.15.0 --activate

COPY package.json pnpm-workspace.yaml ./
COPY apps/host/package.json ./apps/host/package.json

RUN pnpm install --no-frozen-lockfile --filter @ghostlink/host

COPY apps/host ./apps/host

EXPOSE 4317

CMD ["pnpm", "--filter", "@ghostlink/host", "dev"]
