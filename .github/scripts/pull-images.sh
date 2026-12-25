#!/usr/bin/env bash
# Gets the images before the tests need them: one refused request to Docker Hub must not fail a job.
set -euo pipefail

for image in "$@"; do
  for attempt in 1 2 3 4; do
    docker pull "$image" && break
    if [ "$attempt" = 4 ]; then
      echo "::error::Could not pull $image in 4 tries. This is the registry or the image name, not the tests."
      exit 1
    fi
    pause=$((attempt * 15))
    echo "Pull of $image failed (try $attempt of 4). Next try in $pause seconds."
    sleep "$pause"
  done
done
