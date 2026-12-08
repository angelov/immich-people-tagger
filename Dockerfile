# Face detector library + model, served to the browser from /vendor/face-api
FROM node:22-alpine AS vendor
WORKDIR /v
RUN npm install --no-audit --no-fund @vladmandic/face-api@1.7.15 \
 && mkdir -p out/model \
 && cp node_modules/@vladmandic/face-api/dist/face-api.esm.js out/ \
 && cp node_modules/@vladmandic/face-api/model/ssd_mobilenetv1_model* out/model/

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY server.js ./
COPY public ./public
COPY --from=vendor /v/out ./public/vendor/face-api
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "server.js"]
