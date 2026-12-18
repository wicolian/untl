#!/bin/sh
# Untl image roles. `server`: the Untl server. `sandbox`: the build sandbox service.
set -eu
case "${1:-server}" in
  server)
    exec /app/untl
    ;;
  sandbox)
    exec node /app/sandbox/server.mjs
    ;;
  *)
    exec "$@"
    ;;
esac
