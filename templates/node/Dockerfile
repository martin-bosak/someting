# Managed by someting: replaced from templates/node/Dockerfile on every deploy
# and recreate. Delete these two lines to keep local edits to this file.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci
COPY . .
ARG BUILD_COMMAND=""
RUN if [ -n "$BUILD_COMMAND" ]; then sh -lc "$BUILD_COMMAND"; fi
# Run as the unprivileged "node" user (uid 1000). Dependencies stay root-owned
# and read-only; the rest of the app (build output such as .next) belongs to
# node so frameworks can write their runtime caches. The platform hands
# /data to uid 1000.
RUN find /app -name node_modules -prune -o -exec chown -h node:node {} +
USER node
ENV START_COMMAND="npm start"
EXPOSE 8080
CMD ["sh", "-lc", "$START_COMMAND"]
