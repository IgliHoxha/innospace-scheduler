#!/usr/bin/env bash
# Says which checks and which tests this change needs, measured from the last commit that passed them.
set -euo pipefail
: "${GITHUB_EVENT_NAME:?}" "${GITHUB_OUTPUT:?}"

# A pull request is measured from its base and main from its last green run; a manual run has neither.
BASE="${BASE:-}"
if [ "$GITHUB_EVENT_NAME" = push ]; then
  BASE=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/fly-deploy.yml/runs?branch=$GITHUB_REF_NAME&event=push&status=success&per_page=1" \
    --jq '.workflow_runs[0].head_sha // empty') || BASE=
fi
echo "Measured from ${BASE:-nothing, so every check runs}."
# A base git cannot find fails the diff too, so whatever is unsure gets checked.
changed() { if [ -n "$BASE" ] && git diff --quiet "$BASE" HEAD -- . "$@"; then echo false; else echo true; fi; }
# The pipeline's own tests: the two files that read the workflows, these scripts and the tests folder.
PIPELINE="tests/unit/deploy-config.test.ts tests/functional/ci-scripts.test.ts"
# A path under .github is read by those two alone, and a test file by nothing but its own run.
suite=all
if [ -n "$BASE" ] && names=$(git diff --no-renames --name-only "$BASE" HEAD -- . ':!*.md' ':!docs' 2> /dev/null) && [ -n "$names" ] &&
  ! grep -qvE '^(\.github/|tests/[A-Za-z0-9_./-]+\.test\.tsx?$)' <<< "$names"; then
  # The changed test files that are still there; a removed one has nothing left to run.
  suite="$PIPELINE $(git diff --no-renames --name-only --diff-filter=d "$BASE" HEAD -- tests | tr '\n' ' ')"
  suite="${suite% }"
fi
{
  echo "any=$(changed ':!*.md' ':!docs')"
  echo "code=$(changed ':!*.md' ':!docs' ':!.github')"
  echo "app=$(changed ':!*.md' ':!docs' ':!.github' ':!tests' ':!vitest.config.mts')"
  echo "suite=$suite"
} | tee -a "$GITHUB_OUTPUT"
