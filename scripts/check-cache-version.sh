#!/bin/sh
# Guard against forgetting to bump CACHE_VERSION when the pool-cache schema
# changes. CACHE_VERSION is the version of the IndexedDB database with the pool
# cache, and opening a newer one starts the cache afresh; if the shape of the
# serialized objects changes but CACHE_VERSION doesn't, existing users carry
# forward a stale cache that the new code will read incorrectly.
#
# Rule: if the current branch touches either poolDb.ts or types/pool.ts,
# CACHE_VERSION in poolDb.ts must differ from its value on the base branch.
# No escape hatch — a bump costs one full load per client, and closes the cache
# in other open tabs until they reload. In return the rule stays simple.
#
# Runs as part of `mise run check` so it fires both locally and in CI.

set -eu

BASE="${CACHE_VERSION_CHECK_BASE:-main}"
SCHEMA_FILES='^frontend/src/(api/poolDb|types/pool)\.ts$'

# A clone without the base branch has nothing to compare with. That's fine on a
# developer's machine, as CI compares too; there it would mean nobody did.
if ! git rev-parse --verify --quiet "${BASE}" >/dev/null; then
  if [ -n "${CI:-}" ]; then
    echo "check:cache-version: ${BASE} is missing, so there is nothing to compare with" >&2
    exit 1
  else
    exit 0
  fi
fi

# Nothing to check if we ARE the base branch.
if [ "$(git rev-parse HEAD)" = "$(git rev-parse "${BASE}")" ]; then
  exit 0
fi

# Exit quietly if neither schema file changed.
# --no-renames names a file that moved by its old path too.
CHANGED_FILES=$(git diff --name-only --no-renames "${BASE}...HEAD")
CHANGED=$(echo "${CHANGED_FILES}" | grep -E "${SCHEMA_FILES}" || true)
if [ -z "${CHANGED}" ]; then
  exit 0
fi

# Looks in every file, as the one that has the version may have moved. Takes the
# commit to look in, or nothing for the files as they are now.
find_version() {
  git grep -hE '^const CACHE_VERSION = [0-9]+$' "$@" -- frontend/src | grep -oE '[0-9]+' | head -1
}

BASE_VERSION=$(find_version "${BASE}" || true)
HEAD_VERSION=$(find_version || true)

if [ -z "${BASE_VERSION}" ] || [ -z "${HEAD_VERSION}" ]; then
  echo "check:cache-version: could not extract CACHE_VERSION; check regex in this script"
  exit 1
fi

if [ "${BASE_VERSION}" = "${HEAD_VERSION}" ]; then
  cat <<EOF >&2
check:cache-version failed

  One of the pool-cache schema files changed in this branch:
$(echo "${CHANGED}" | sed 's/^/    - /')

  ...but CACHE_VERSION in frontend/src/api/poolDb.ts is still ${HEAD_VERSION}
  on both ${BASE} and HEAD.

  Bump CACHE_VERSION so users' stale IndexedDB caches get invalidated on
  their next app load. Do this even for changes that look compatible
  (rename, new optional field, re-ordering) — the cost is one
  full load, and the rule stays simple.

  If you're absolutely sure this change cannot touch the serialized shape
  (e.g. changed only a comment or a log line), bump the version anyway.
  One extra cache invalidation is cheaper than one user reporting a bug.
EOF
  exit 1
fi

echo "check:cache-version: CACHE_VERSION bumped ${BASE_VERSION} → ${HEAD_VERSION}"
