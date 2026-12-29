#!/usr/bin/env bash
# Create a site's own Docker network and attach the Caddy proxy and Postgres
# (alias "postgres") to it. Mirrors ensureSiteNetworks in src/platform.ts,
# which also re-attaches them every 30 s; this copy lets the deploy and upload
# scripts work on their own. Idempotent.
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: ensure-site-network.sh <slug>" >&2
  exit 1
fi

SLUG="$1"
NETWORK="site-${SLUG}-net"
CADDY_CONTAINER="${CADDY_CONTAINER:-hosting-caddy}"
POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-someting-postgres-1}"

if ! docker network inspect "${NETWORK}" >/dev/null 2>&1; then
  docker network create --label "someting.site=${SLUG}" "${NETWORK}" >/dev/null
  echo "Created network ${NETWORK}"
fi

attach() {
  local container="$1"; shift
  if ! docker inspect "${container}" >/dev/null 2>&1; then
    echo "Warning: container ${container} not found; not attached to ${NETWORK}" >&2
    return 0
  fi
  if docker inspect -f '{{range $name, $net := .NetworkSettings.Networks}}{{$name}} {{end}}' "${container}" \
    | tr ' ' '\n' | grep -qx "${NETWORK}"; then
    return 0
  fi
  docker network connect "$@" "${NETWORK}" "${container}"
  echo "Attached ${container} to ${NETWORK}"
}

attach "${CADDY_CONTAINER}"
attach "${POSTGRES_CONTAINER}" --alias postgres
