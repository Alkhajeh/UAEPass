#!/usr/bin/env bash
set -euo pipefail

filter="$(cd "$(dirname "$0")" && pwd)/changes.sh"
repo="$(mktemp -d)"
trap 'rm -rf "$repo"' EXIT
cd "$repo"
git init -q
git config user.name CI
git config user.email ci@example.invalid
git config commit.gpgsign false
git commit -qm base --allow-empty
export GITHUB_OUTPUT="$repo/.git/outputs"
export GITHUB_EVENT_NAME=pull_request

expect() {
  local expected="$1" actual
  : > "$GITHUB_OUTPUT"
  bash "$filter" > /dev/null
  actual="$(awk -F= '$2 == "true" {print $1}' "$GITHUB_OUTPUT" | sort | paste -sd ' ' -)"
  if [[ "$actual" != "$expected" ]]; then
    echo "Expected [$expected], got [$actual] for $GITHUB_EVENT_NAME" >&2
    exit 1
  fi
}

change() {
  local expected="$1" path
  shift
  for path in "$@"; do
    mkdir -p "$(dirname "$path")"
    echo change >> "$path"
    git add -- "$path"
  done
  git commit -qm change
  expect "$expected"
}

all='artwork codeql dependabot dotnet flutter node react_native simulator swift'
change '' README.md packages/flutter/README.md packages/react-native/CHANGELOG.md
change 'dependabot' .github/dependabot.yml
change 'dependabot' .github/dependabot.yml shared/button-artwork/README.md
change 'codeql dependabot node' .github/dependabot.yml packages/node/src/index.ts packages/flutter/README.md
change 'codeql react_native' packages/react-native/example/package.json
change 'codeql flutter' packages/flutter/lib/uaepass.dart
change 'codeql flutter swift' packages/flutter/example/ios/Runner/AppDelegate.swift
change 'codeql flutter swift' packages/flutter/pubspec.lock
change 'codeql flutter swift' .fvmrc
change 'artwork codeql flutter react_native simulator' shared/button-artwork/manifest.json
change 'codeql dotnet node simulator' testing/uaepass-simulator/src/server.ts
change "$all" .github/workflows/ci.yml
change "$all" .github/scripts/changes.sh

git mv packages/node/src/index.ts notes.md
git commit -qm rename
expect 'codeql node'

change '' README.md
for event in push schedule workflow_dispatch; do
  GITHUB_EVENT_NAME="$event" expect "$all"
done
echo 'Change filter tests passed.'
