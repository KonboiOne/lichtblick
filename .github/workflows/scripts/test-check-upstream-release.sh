#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0

# Run with bash from any directory. Git pushes and GitHub requests stay local.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-upstream-release.sh"
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT

export GIT_CONFIG_GLOBAL="$fixture/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.name "Release check test"
git config --global user.email "fixture@example.invalid"
git config --global init.defaultBranch records-ingestor-refresh
git config --global "url.file://$fixture/upstream.insteadOf" \
  https://github.com/lichtblick-suite/lichtblick.git

export FIXTURE="$fixture"
export GITHUB_STEP_SUMMARY="$fixture/summary.md"
mkdir "$fixture/bin"
export PATH="$fixture/bin:$PATH"
cat > "$fixture/bin/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

case "$1 $2" in
  'api repos/lichtblick-suite/lichtblick/releases/latest' | \
    "api repos/lichtblick-suite/lichtblick/releases/tags/$TEST_TAG")
    printf '%s\n' "$TEST_TAG"
    ;;
  'api --method')
    if [[ -f "$FIXTURE/pr" ]]; then
      cat "$FIXTURE/pr"
    fi
    ;;
  'pr create')
    cat > "$FIXTURE/pr-body"
    if [[ -f "$FIXTURE/fail-create" ]]; then
      exit 1
    fi
    printf '%s\n' 'https://example.invalid/pull/1' > "$FIXTURE/pr"
    printf '%s\n' "$*" >> "$FIXTURE/created"
    ;;
  *)
    exit 1
    ;;
esac
EOF
chmod +x "$fixture/bin/gh"

git init -q "$fixture/upstream"
printf 'original\n' > "$fixture/upstream/shared.txt"
git -C "$fixture/upstream" add shared.txt
git -C "$fixture/upstream" commit -qm base
git clone -q --bare "$fixture/upstream" "$fixture/fork.git"
git clone -q "$fixture/fork.git" "$fixture/runner"

printf 'clean release\n' > "$fixture/upstream/release.txt"
git -C "$fixture/upstream" add release.txt
git -C "$fixture/upstream" commit -qm release
git -C "$fixture/upstream" tag -am release v1.32.1
printf 'conflicting release\n' > "$fixture/upstream/shared.txt"
git -C "$fixture/upstream" commit -qam 'upstream edit'
git -C "$fixture/upstream" tag v1.32.2

cd "$fixture/runner"
printf 'fork edit\n' > shared.txt
git commit -qam 'fork edit'
fork_commit=$(git rev-parse HEAD)

export TEST_TAG=v1.32.1
if invalid_tag_output=$(UPSTREAM_TAG='v1.32.1-rc.1' bash "$script"); then
  echo "Expected a prerelease tag to be rejected." >&2
  exit 1
fi
grep -q 'Enter a stable release tag' <<< "$invalid_tag_output"

touch "$fixture/fail-create"
if UPSTREAM_TAG='' bash "$script"; then
  echo "Expected the first PR creation to fail." >&2
  exit 1
fi
branch_ref="refs/heads/upstream-release/$TEST_TAG"
prepared_commit=$(git --git-dir="$fixture/fork.git" rev-parse "$branch_ref")

rm "$fixture/fail-create"
git reset -q --hard "$fork_commit"
UPSTREAM_TAG="$TEST_TAG" bash "$script"
[[ "$(git --git-dir="$fixture/fork.git" rev-parse "$branch_ref")" == "$prepared_commit" ]]
grep -q -- '--draft' "$fixture/created"
grep -q '/releases/tag/v1.32.1' "$fixture/pr-body"
UPSTREAM_TAG='' bash "$script"
[[ "$(wc -l < "$fixture/created")" -eq 1 ]]

git fetch -q origin "$branch_ref"
git reset -q --hard FETCH_HEAD
rm "$fixture/pr"
UPSTREAM_TAG='' bash "$script"
[[ "$(wc -l < "$fixture/created")" -eq 1 ]]

export TEST_TAG=v1.32.2
if UPSTREAM_TAG='' bash "$script"; then
  echo "Expected the conflicting release to fail." >&2
  exit 1
fi
grep -q 'shared.txt' "$GITHUB_STEP_SUMMARY"
grep -q '/releases/tag/v1.32.2' "$GITHUB_STEP_SUMMARY"
[[ "$(wc -l < "$fixture/created")" -eq 1 ]]
[[ -z "$(git ls-remote --heads origin "refs/heads/upstream-release/$TEST_TAG")" ]]
[[ -z "$(git status --porcelain)" ]]
echo "Upstream release smoke test passed."
