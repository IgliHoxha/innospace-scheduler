#!/usr/bin/env bash
# Builds the image on Fly's builder and pushes it under this commit's label.
set -euo pipefail
: "${FLY_API_TOKEN:?}" "${IMAGE_LABEL:?}" "${RUNNER_TEMP:?}"

# Kept out of the checkout, which is the build's context and what the checks read.
log="$RUNNER_TEMP/build.log"

# Only a dropped builder connection is retried; a real build error fails at once.
for attempt in 1 2 3; do
  # The build skips its own lint, which the checks beside it run; its type pass stays, the one check of a page's props.
  flyctl deploy --build-only --push --remote-only --image-label "$IMAGE_LABEL" --config fly.toml.example --build-arg SKIP_BUILD_CHECKS=1 2>&1 | tee "$log" && exit 0
  grep -qE 'rpc error: code = Unavailable|error reading from server: EOF' "$log" || exit 1
  echo "::warning::The builder dropped the connection (attempt $attempt of 3), retrying."
  sleep 20
done
exit 1
