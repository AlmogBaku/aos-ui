# syntax=docker/dockerfile:1

FROM oven/bun:1.4.3-debian AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

FROM dependencies AS builder
COPY . .
RUN bun run build

FROM dependencies AS tools-mcp
COPY --chown=bun:bun packages/tools-mcp ./packages/tools-mcp
COPY --chown=bun:bun shared/presentation ./shared/presentation
COPY --chown=bun:bun shared/syntax-language.ts shared/playback-rate.ts shared/mcp-app-sandbox.ts shared/listener-origins.ts shared/tailnet-origin.ts ./shared/
RUN bun run tools-mcp:build
# Where AOS_UI_TOOLS_MCP_DATA_DIR keeps comment threads when it is set. The
# directory belongs to bun, so a fresh named volume mounted here does too.
RUN mkdir -p /data/comments && chown bun:bun /data/comments
USER bun
EXPOSE 4110
CMD ["bun", "run", "packages/tools-mcp/cli.ts", "--http", "--host", "0.0.0.0", "--port", "4110"]

FROM dependencies AS web
COPY --chown=bun:bun server ./server
COPY --chown=bun:bun shared ./shared
COPY --from=builder --chown=bun:bun /app/dist /app/dist
USER bun
EXPOSE 4200 4201
CMD ["bun", "run", "server/cli.ts"]
