#!/usr/bin/env bash
set -euo pipefail

files=''
if [[ "$GITHUB_EVENT_NAME" == pull_request ]]; then
  # Compare the PR merge commit to its base, including both sides of renames.
  files="$(git diff --name-only --no-renames -z HEAD^1 HEAD | tr '\0' '\n')"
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
# The regular Flutter build still covers Dart and artwork changes.
select_check swift 'packages/flutter/(example/)?(ios/|hook/|(pubspec(_overrides)?\.yaml|pubspec\.lock|build\.yaml|\.metadata)$)'
select_check node 'packages/node/'
select_check react_native "$shared|packages/react-native/"
select_check simulator "$shared|testing/uaepass-simulator/"
