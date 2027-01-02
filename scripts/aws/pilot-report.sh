#!/usr/bin/env bash
# Read-only report for the pilot: recent rides step by step, people, slips and API errors. No names or phones.
#   ssh gozipp-prod "bash /opt/gozipp/scripts/aws/pilot-report.sh [hours]"     (default 24)
set -euo pipefail
HOURS="${1:-24}"; [[ "$HOURS" =~ ^[0-9]{1,4}$ ]] || { echo "Usage: $0 [hours]" >&2; exit 1; }
docker exec -i gozipp-db sh -c 'PGOPTIONS="-c default_transaction_read_only=on -c TimeZone=Asia/Bangkok" psql -q -v ON_ERROR_STOP=1 -v hours='"$HOURS"' -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
\pset footer off
\echo == Rides (Bangkok time)
SELECT left(id::text, 8) AS ride, service_type AS type, to_char(requested_at::timestamptz, 'DD/MM HH24:MI') AS booked, status,
  round(extract(epoch FROM accepted_at - requested_at)) AS "accept s", round(extract(epoch FROM arrived_at - accepted_at) / 60) AS "arrive min",
  round(extract(epoch FROM completed_at - started_at) / 60) AS "ride min", arrival_verification_status AS "arrival GPS",
  boarding_confirmed_at IS NOT NULL AS "code ok", passenger_rating AS "pax star", driver_rating AS "drv star", cancel_reason
FROM trips WHERE requested_at > now() - make_interval(hours => :hours) ORDER BY requested_at;
\echo == All rides so far
SELECT status, count(*) FROM trips GROUP BY 1 ORDER BY 2 DESC;
\echo == Drivers
SELECT approval_status, current_status, count(*) FROM drivers GROUP BY 1, 2 ORDER BY 1, 2;
\echo == Passengers and Pass slips
SELECT (SELECT count(*) FROM passengers) AS passengers, (SELECT count(*) FROM payment_slips) AS slips,
  (SELECT count(*) FROM payment_slips WHERE status = 'PENDING') AS "slips waiting",
  (SELECT sales_open FROM bank_receiving_accounts ORDER BY created_at DESC LIMIT 1) AS "bank sales open";
SQL
echo "== API errors in ${HOURS} h: $(docker logs --since "${HOURS}h" gozipp-api 2>&1 | grep -c ERROR || true)"
