#!/usr/bin/env bash
# Runs the checks and the tests this change needs: the static ones on one core, the suite on the others.
set -euo pipefail
: "${RUNNER_TEMP:?}"

# Only a plain "false" skips a check: a missing answer runs it.
needed() { [ "${1:-}" != false ]; }

logs="$RUNNER_TEMP/checks"
mkdir -p "$logs"
static="format:check knip"
if needed "${CODE:-}"; then static="$static lint typecheck:tests"; fi
# The routes' types are written first: the image build no longer checks them, and tsc reads them here.
if needed "${APP:-}"; then static="$static typegen typecheck"; fi

# One after another: all at once they took the cores from the suite's slowest file and saved nothing.
(
  for name in $static; do
    if npm run "$name" > "$logs/${name/:/-}.log" 2>&1; then echo passed; else echo failed; fi > "$logs/${name/:/-}.result"
  done
) &
chain=$!

# Only a list of test files narrows the suite: any other answer, or none, runs all of it.
only=()
read -r -a asked <<< "${SUITE:-}"
for file in ${asked[@]+"${asked[@]}"}; do
  if [[ "$file" =~ ^tests/[A-Za-z0-9_./-]+\.test\.tsx?$ ]]; then only+=("$file"); else only=(); break; fi
done

cores=$(nproc 2> /dev/null || getconf _NPROCESSORS_ONLN)
failed=0
# The suite leaves that one core alone where there are cores to spare.
npm run test -- --maxWorkers="$((cores > 2 ? cores - 1 : cores))" ${only[@]+"${only[@]}"} || failed=1
wait "$chain" || true
for name in $static; do
  outcome=$(cat "$logs/${name/:/-}.result" 2> /dev/null || echo failed)
  [ "$outcome" = passed ] || failed=1
  echo "::group::npm run $name: $outcome"
  cat "$logs/${name/:/-}.log"
  echo "::endgroup::"
  [ "$outcome" = passed ] || echo "::error::npm run $name failed."
done
exit "$failed"
