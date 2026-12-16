#!/usr/bin/env bash
# Run after npm run build in a dedicated checkout.
set -euo pipefail
for file in .env .env.local .env.production .env.production.local; do
  if [[ -e "$file" ]]; then
    echo "Use a clean test checkout without $file" >&2
    exit 1
  fi
done
export MYSQL_ROOT_PASSWORD="$(node -p "require('node:crypto').randomBytes(24).toString('hex')")"
container=$(docker run --rm -d -e MYSQL_ROOT_PASSWORD -e MYSQL_DATABASE=crm_test_control \
  -p 127.0.0.1::3306 mysql:9.6.0)
trap 'docker rm -fv "$container" >/dev/null' EXIT
binding=$(docker port "$container" 3306/tcp)
[[ "$binding" =~ ^127\.0\.0\.1:[0-9]+$ ]]
export CRM_CORE_TEST_DATABASE_URL="mysql://root:$MYSQL_ROOT_PASSWORD@$binding/crm_test_control"
export DATABASE_URL="$CRM_CORE_TEST_DATABASE_URL"
server=""
for attempt in {1..60}; do
  if server=$(docker exec -e MYSQL_PWD="$MYSQL_ROOT_PASSWORD" "$container" \
    mysql -h127.0.0.1 -uroot -Nse 'SELECT @@server_uuid' 2>/dev/null) && [[ -n "$server" ]]; then
    break
  fi
  sleep 1
done
[[ "$server" =~ ^[a-f0-9-]{36}$ ]] || { echo "MySQL failed to start" >&2; exit 1; }
export CRM_CORE_TEST_SERVER_ID="$server"
unset MYSQL_ROOT_PASSWORD
npm run verify:core
