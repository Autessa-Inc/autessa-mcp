# Autessa Agent Tools MCP server (stdio). Build context: the repository root.
FROM node:22-alpine AS build
WORKDIR /app
COPY . .
RUN npm ci --workspace packages/mcp-tools --include-workspace-root
RUN npm run build -w packages/mcp-tools
RUN npm prune --omit=dev --workspace packages/mcp-tools --include-workspace-root

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/packages/mcp-tools/package.json ./packages/mcp-tools/package.json
COPY --from=build --chown=node:node /app/packages/mcp-tools/dist ./packages/mcp-tools/dist
USER node
# Needs AUTESSA_API_KEY in the environment.
ENTRYPOINT ["node", "packages/mcp-tools/dist/cli.js"]
