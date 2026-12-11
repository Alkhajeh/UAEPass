#!/usr/bin/env bash
set -euo pipefail

package="$1"
if ! git merge-base --is-ancestor HEAD origin/main; then
  echo 'The release tag must point to a commit on main.' >&2
  exit 1
fi

case "$package" in
  flutter)
    version="$(sed -n 's/^version:[[:space:]]*//p' packages/flutter/pubspec.yaml | tr -d "\"'[:space:]")"
    ;;
  node|react-native)
    version="$(jq -er '.version' "packages/$package/package.json")"
    ;;
  *) echo "Unknown release package: $package" >&2; exit 1 ;;
esac

if [[ -z "$version" || "$GITHUB_REF_NAME" != "$package-v$version" ]]; then
  echo "Expected tag $package-v$version, got $GITHUB_REF_NAME" >&2
  exit 1
fi
