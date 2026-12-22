#!/usr/bin/env bash
# Tests deploy/build-release.sh. Needs the .NET SDK, no Docker.
set -euo pipefail
cd "$(dirname "$0")/../.."

version=0.0.0-test
case "$(uname -m)" in aarch64 | arm64) rid=linux-musl-arm64 ;; *) rid=linux-musl-x64 ;; esac
tgz="dist/tatl-$version-$rid.tar.gz"
fail() { echo "FAIL: $*" >&2; exit 1; }

out="$(bash deploy/build-release.sh 'a b' 2>&1)" && fail "a version with a space was accepted"
grep -q "has characters other than" <<< "$out" || fail "no version error: $out"
echo "ok: bad version refused"

bash deploy/build-release.sh "$version" "$rid"
[ -f "$tgz" ] || fail "tarball missing"
[ -f "$tgz.sha256" ] || fail "checksum missing"
(cd dist && sha256sum -c "$(basename "$tgz").sha256")
echo "ok: tarball and checksum"

files="$(tar -tzf "$tgz")"
grep -qx "$version" <<< "$(tar -xzOf "$tgz" VERSION)" || fail "VERSION is not $version"
for f in app/Tatl.Host.dll worker/Tatl.Worker.dll efbundle app/web/index.html app/web/sw.js; do
  grep -qx "$f" <<< "$files" || fail "tarball has no $f"
done
if grep -E '(^|/)(node_modules|e2e|scripts)(/|$)|\.test\.js$|appsettings\.Development\.json$|(^|/)\.env|(^|/)package(-lock)?\.json$' <<< "$files"; then
  fail "tarball has a test, development or secret file"
fi
tar -tvzf "$tgz" | awk '$2 != "root/root" { bad=1 } END { exit bad }' || fail "an entry is not owned by root"
echo "ok: tarball content"
echo "PASS"
