#!/bin/sh
set -eu

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "Running database migrations..."
  node ./node_modules/typeorm/cli.js migration:run \
    -d dist/src/config/typeorm-data-source.js
fi

exec "$@"
