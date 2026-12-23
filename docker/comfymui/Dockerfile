# syntax=docker/dockerfile:1
# Multi-stage build for ComfyMUI Node.js 24 application

# --- Stage 1: Build Frontend Assets ---
FROM node:24-slim AS builder

WORKDIR /app

COPY package.json package-lock.json tsconfig.json tsconfig.tsbuildinfo* vite.config.ts index.html object-info.mjs db-client.mjs state-db.mjs state-api.mjs state-merge.mjs image-url-import.mjs references.mjs google-photos.mjs request-guard.mjs thumbnails.mjs ./
COPY public ./public
COPY src ./src

RUN npm ci && npm run build

# --- Stage 2: Production Runtime ---
FROM node:24-slim AS runner

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8189 \
    HOST=0.0.0.0

# Install curl for container healthcheck
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

# Install production dependencies only (including native sharp)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Copy built frontend assets from builder stage
COPY --from=builder /app/dist ./dist

# Copy backend server files
COPY server.mjs db-client.mjs state-db.mjs state-api.mjs state-merge.mjs gallery.mjs object-info.mjs image-url-import.mjs references.mjs google-photos.mjs request-guard.mjs thumbnails.mjs ./

EXPOSE 8189

CMD ["node", "server.mjs"]
