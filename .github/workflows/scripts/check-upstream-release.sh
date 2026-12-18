#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0

set -euo pipefail

upstream="https://github.com/lichtblick-suite/lichtblick"
fork="KonboiOne/lichtblick"
base="records-ingestor-refresh"
tag_pattern='^v[0-9]+\.[0-9]+\.[0-9]+$'
release_api="repos/lichtblick-suite/lichtblick/releases"

requested_tag=${UPSTREAM_TAG:-}
release_endpoint="$release_api/latest"
if [[ -n "$requested_tag" ]]; then
  if [[ ! "$requested_tag" =~ $tag_pattern ]]; then
    echo "::error::Enter a stable release tag in the form v1.32.1."
    exit 1
  fi
  release_endpoint="$release_api/tags/$requested_tag"
fi

tag=$(gh api "$release_endpoint" --jq 'select(.draft == false and .prerelease == false) | .tag_name')
if [[ ! "$tag" =~ $tag_pattern || ( -n "$requested_tag" && "$tag" != "$requested_tag" ) ]]; then
  echo "::error::Expected a published stable Lichtblick release."
  exit 1
fi

release_url="$upstream/releases/tag/$tag"
git fetch --no-tags "$upstream.git" "refs/tags/$tag"
upstream_commit=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
if git merge-base --is-ancestor "$upstream_commit" HEAD; then
  echo "$tag is already incorporated in $base."
  exit 0
fi

branch="upstream-release/$tag"
existing_pr=$(gh api --method GET "repos/$fork/pulls" \
  -f state=all -f "base=$base" -f "head=KonboiOne:$branch" --jq '.[0].html_url // empty')
if [[ -n "$existing_pr" ]]; then
  echo "$tag already has a pull request: $existing_pr"
  exit 0
fi

common_commit=$(git merge-base HEAD "$upstream_commit")
branch_ref="refs/heads/$branch"
published_branch=$(git ls-remote --heads origin "$branch_ref")
if [[ -n "$published_branch" ]]; then
  # A retry can reuse a merge branch pushed before PR creation failed.
  git fetch --no-tags origin "$branch_ref"
  if [[ "$(git rev-parse FETCH_HEAD^2)" != "$upstream_commit" ]] ||
    ! git merge-base --is-ancestor 'FETCH_HEAD^1' HEAD; then
    echo "::error::Existing branch $branch does not contain the expected release merge."
    exit 1
  fi
else
  git config user.name "github-actions[bot]"
  git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  if ! git merge --no-ff -m "chore: merge upstream Lichtblick $tag" "$upstream_commit"; then
    conflicts=$(git diff --name-only --diff-filter=U)
    if [[ -n "$conflicts" ]]; then
      echo "::error::Merge conflicts for upstream Lichtblick $tag. Prepare the upgrade manually. $release_url"
      printf 'Conflicting files:\n%s\n' "$conflicts"
      {
        printf 'Merge conflicts for [Lichtblick %s](%s)\n\n' "$tag" "$release_url"
        printf '%s\n' '~~~text' "$conflicts" '~~~'
      } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
      git merge --abort
    else
      echo "::error::Could not merge Lichtblick $tag. $release_url"
    fi
    exit 1
  fi
  git push origin "HEAD:$branch_ref"
fi

gh pr create --repo "$fork" --base "$base" --head "$branch" --draft \
  --title "chore: upgrade Lichtblick to $tag" --body-file - <<EOF
## Description

Merge upstream Lichtblick $tag ($upstream_commit) into \`$base\`.

- [Release notes]($release_url)
- [Upstream changes since the common ancestor]($upstream/compare/$common_commit...$tag)

## Checklist

- [ ] Review the merge and any upstream CI changes before approving workflow runs.
- [ ] Run the fork CI and verify telemetry playback before deployment.
- [ ] Merge with a merge commit to preserve upstream ancestry.
EOF
