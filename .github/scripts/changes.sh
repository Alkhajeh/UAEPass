#!/usr/bin/env bash
set -euo pipefail

files=''
if [[ "$GITHUB_EVENT_NAME" == pull_request ]]; then
  # Compare the PR merge commit to its base, including both sides of renames.
  files="$(git diff --name-only --no-renames HEAD^1 HEAD)"
  printf '%s\n' "$files"
fi

select_check() {
  if [[ "$GITHUB_EVENT_NAME" != pull_request ]] || grep -Eq "^(\.github/|$2)" <<< "$files"; then
    echo "$1=true" >> "$GITHUB_OUTPUT"
  else
    echo "$1=false" >> "$GITHUB_OUTPUT"
  fi
}

shared='shared/button-artwork/'
select_check artwork "$shared|packages/flutter/(assets/|tool/sync_button_artwork\.py$|lib/src/branding/)"
select_check dotnet 'packages/dotnet/|testing/uaepass-simulator/'
select_check flutter "$shared|packages/flutter/"
select_check node 'packages/node/'
select_check react_native "$shared|packages/react-native/"
select_check simulator "$shared|testing/uaepass-simulator/"
