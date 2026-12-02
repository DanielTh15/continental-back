# API de Continental (pos-api) para producción.
# Al iniciar: crea los roles si faltan, aplica migraciones, crea el restaurante real la primera vez y
# arranca la API (ver db/tools/produccion.ts). Las fotos de la carta van en /data/media: monta ahí un
# volumen o se pierden al actualizar.
FROM node:26-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build
ENV NODE_ENV=production \
    PORT=3000 \
    MEDIA_DIR=/data/media \
    TRUST_PROXY=loopback,linklocal,uniquelocal
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--import", "tsx", "db/tools/produccion.ts"]
