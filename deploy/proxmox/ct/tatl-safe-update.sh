#!/usr/bin/env bash
# Update Tatl in an LXC only when it is quiet: wait until no recording runs, back up, update, check.
# Run on the Proxmox host, with tatl.sh in the same folder:
#   bash tatl-safe-update.sh <ctid> <tarball>
# The quiet check reads the recordings, pipeline_jobs and side_requests tables: change it with them.
set -euo pipefail

usage="usage: tatl-safe-update.sh <ctid> <tarball>"
ctid=${1:?$usage}
tarball=${2:?$usage}
here=$(cd "$(dirname "$0")" && pwd)

q() { pct exec "$ctid" -- su postgres -c "psql -d tatl -Atc \"$1\"" </dev/null; }
busy() {
  q "select (select count(*) from recordings where state in ('Uploaded','Queued','Converting','Transcribing','Correcting','Writing','Finalizing'))
    + (select count(*) from pipeline_jobs where status in ('Pending','Leased'))
    + (select count(*) from side_requests where status in ('Pending','Leased','Running'))"
}

for _ in $(seq 1 50); do [ "$(busy)" = 0 ] && break; sleep 10; done
if [ "$(busy)" != 0 ]; then
  echo "Not quiet after 500 s: no update. Recordings that are not Done:"
  q "select title, state from recordings where state <> 'Done'"
  exit 1
fi

pct exec "$ctid" -- /usr/local/bin/tatl-backup </dev/null
[ "$(busy)" = 0 ] || { echo "Work started during the backup: no update."; exit 1; }

bash "$here/tatl.sh" --update "$ctid" --tarball "$tarball" </dev/null
echo "version: $(pct exec "$ctid" -- cat /opt/tatl/current/VERSION </dev/null)"
pct exec "$ctid" -- wget -qO- http://127.0.0.1:8080/health </dev/null
echo
q "select state, count(*) from recordings group by state"
