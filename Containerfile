# Build TypeScript
FROM node:20-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Runtime with Playwright browsers
FROM mcr.microsoft.com/playwright:v1.50.1-jammy
WORKDIR /app

ENV NODE_ENV=production \
    DATA_DIR=/app/data \
    CONFIG_PATH=/app/config/programs.yaml \
    HEADLESS=true \
    TZ=America/New_York

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY --from=build /app/dist ./dist
COPY config ./config
COPY public ./public

ENV PORT=8787
EXPOSE 8787

RUN mkdir -p /app/data && chown -R pwuser:pwuser /app/data /app/dist /app/public

USER pwuser

VOLUME ["/app/data", "/app/config"]

CMD ["node", "dist/index.js"]
