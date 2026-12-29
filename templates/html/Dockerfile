# Managed by someting: replaced from templates/html/Dockerfile on every deploy
# and recreate. Delete these two lines to keep local edits to this file.
FROM caddy:2-alpine
# Static file server running as "nobody"; Caddy keeps its own state in /tmp.
ENV XDG_CONFIG_HOME=/tmp/caddy-config XDG_DATA_HOME=/tmp/caddy-data
COPY . /srv
USER nobody
EXPOSE 8080
CMD ["caddy", "file-server", "--listen", ":8080", "--root", "/srv"]
