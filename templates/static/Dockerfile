# Managed by someting: replaced from templates/static/Dockerfile on every deploy
# and recreate. Delete these two lines to keep local edits to this file.
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ARG BUILD_COMMAND="npm run build"
RUN sh -lc "$BUILD_COMMAND"

FROM caddy:2-alpine
# Static file server running as "nobody"; Caddy keeps its own state in /tmp.
ENV XDG_CONFIG_HOME=/tmp/caddy-config XDG_DATA_HOME=/tmp/caddy-data
COPY --from=build /app/dist /srv
USER nobody
EXPOSE 8080
CMD ["caddy", "file-server", "--listen", ":8080", "--root", "/srv"]
