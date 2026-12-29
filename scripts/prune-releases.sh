#!/usr/bin/env bash
# Keep two releases of a site: the one just deployed and the one that was live
# before it (the rollback target). The previous release is kept by name, not by
# date: failed deploys leave newer folders behind, and keeping "the newest two"
# would then delete the last working release.
set -euo pipefail

if [[ $# -lt 2 || $# -gt 3 || -z "${1:-}" || ! "${2:-}" =~ ^[0-9]{14}$ ]]; then
  echo "Usage: prune-releases.sh <releases-dir> <new-release-id> [previous-current-target]" >&2
  exit 1
fi

RELEASES_DIR="$1"
NEW_ID="$2"
PREVIOUS_TARGET="${3:-}"

if [[ ! -d "${RELEASES_DIR}/${NEW_ID}" ]]; then
  echo "Release ${NEW_ID} not found in ${RELEASES_DIR}; nothing pruned." >&2
  exit 1
fi

PREVIOUS_ID=""
if [[ "${PREVIOUS_TARGET}" =~ /releases/([0-9]{14})(/|$) ]]; then
  PREVIOUS_ID="${BASH_REMATCH[1]}"
fi

# Without a known, existing previous release we cannot tell which older one
# worked, so leave everything in place.
if [[ -z "${PREVIOUS_ID}" || "${PREVIOUS_ID}" == "${NEW_ID}" || ! -d "${RELEASES_DIR}/${PREVIOUS_ID}" ]]; then
  echo "No previous live release to keep; nothing pruned."
  exit 0
fi

for dir in "${RELEASES_DIR}"/*/; do
  dir="${dir%/}"
  id="${dir##*/}"
  [[ "${id}" =~ ^[0-9]{14}$ && ! -L "${dir}" ]] || continue
  [[ "${id}" == "${NEW_ID}" || "${id}" == "${PREVIOUS_ID}" ]] && continue
  rm -rf -- "${dir}"
  echo "Pruned release ${id}"
done
