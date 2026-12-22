# Build TypeScript
FROM node:20-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Runtime with Playwright browsers + virtual display / noVNC for CF login
FROM mcr.microsoft.com/playwright:v1.50.1-jammy
WORKDIR /app

USER root
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    -o Dpkg::Options::="--force-confdef" \
    -o Dpkg::Options::="--force-confold" \
    xvfb \
    x11vnc \
    novnc \
    websockify \
    procps \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    DATA_DIR=/app/data \
    CONFIG_PATH=/app/config/programs.yaml \
    PROFILES_PATH=/app/config/profiles.yaml \
    HEADLESS=true \
    USE_SYSTEM_CHROME=false \
    PERSISTENT_PROFILE=true \
    ENABLE_NOVNC=false \
    TZ=America/New_York \
    PORT=8787 \
    DISPLAY=:99

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY --from=build /app/dist ./dist
COPY config ./config
COPY public ./public
COPY scripts/cluster-display.sh scripts/cluster-entrypoint.sh ./scripts/
RUN chmod +x /app/scripts/cluster-display.sh /app/scripts/cluster-entrypoint.sh \
  && mkdir -p /app/data \
  && chown -R pwuser:pwuser /app/data /app/dist /app/public /app/scripts /app/config

EXPOSE 8787 6080

USER pwuser

VOLUME ["/app/data", "/app/config"]

ENTRYPOINT ["/app/scripts/cluster-entrypoint.sh"]
CMD ["node", "dist/index.js"]
