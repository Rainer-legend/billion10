FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS gateway
COPY Caddyfile /etc/caddy/Caddyfile

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS app
WORKDIR /app
ENV NODE_ENV=production FUND_DB_GIT_SYNC=0 FUND_DB_PATH=/data/fund-comments.sqlite
RUN install -d -o node -g node /data /run/billion10
COPY node_modules ./node_modules
COPY dist ./dist
COPY server ./server
USER node
CMD ["node", "server/index.mjs", "--cloud"]
