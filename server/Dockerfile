FROM node:22-slim

WORKDIR /app

ENV NODE_ENV=production
ENV TZ=Australia/Adelaide
ENV PORT=3080
ENV DATA_DIR=/data

COPY package*.json ./
RUN npm ci --omit=dev

COPY src/ ./src/
COPY public/ ./public/

RUN mkdir -p /data

VOLUME ["/data"]
EXPOSE 3080

HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3080/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/index.js"]
