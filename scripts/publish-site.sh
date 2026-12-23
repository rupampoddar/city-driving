#!/usr/bin/env bash
# Builds the game and puts it on the gh-pages branch, which GitHub Pages serves.
# That branch only ever holds the latest build, so it is replaced each time.
set -euo pipefail
cd "$(dirname "$0")/.."

pnpm build
touch dist/.nojekyll

index="$(mktemp -u)"
trap 'rm -f "$index"' EXIT
GIT_INDEX_FILE="$index" git --work-tree=dist add --all --force .
tree="$(GIT_INDEX_FILE="$index" git write-tree)"
commit="$(git commit-tree "$tree" -m "Site built from $(git rev-parse --short HEAD)")"
git push --force "${1:-origin}" "$commit:refs/heads/gh-pages"
