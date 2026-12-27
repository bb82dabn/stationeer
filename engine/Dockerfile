# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS deps
WORKDIR /app/engine
COPY engine/package.json engine/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app/engine
COPY --from=deps /app/engine/node_modules ./node_modules
COPY engine/package.json engine/package-lock.json ./
COPY engine/src ./src
COPY engine/scripts ./scripts
COPY web /app/web
EXPOSE 3000
USER node
CMD ["node", "src/server.js"]
