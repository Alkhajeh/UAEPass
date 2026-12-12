#!/usr/bin/env bash
set -euo pipefail

files=''
if [[ "$GITHUB_EVENT_NAME" == pull_request ]]; then
  # Compare the merge commit to its base. Count both sides of a rename so moving
  # code into Markdown still selects the checks for the deleted source file.
  files="$(git diff --name-only --no-renames -z HEAD^1 HEAD -- ':(exclude,icase)*.md' | tr '\0' '\n')"
  printf '%s\n' "$files"
fi

infrastructure='\.github/(workflows|scripts|actions|codeql)/'
select_check() {
  if [[ "$GITHUB_EVENT_NAME" != pull_request ]] || grep -Eq "^($infrastructure|$2)" <<< "$files"; then
    echo "$1=true" >> "$GITHUB_OUTPUT"
  else
    echo "$1=false" >> "$GITHUB_OUTPUT"
  fi
}

# Validate Dependabot separately. Other files in the same PR still select checks.
dependabot='\.github/dependabot\.ya?ml$'
select_check dependabot "$dependabot"
files="$(sed -E "\\|^${dependabot}|d" <<< "$files")"
select_check codeql '.'

shared='shared/button-artwork/'
select_check artwork "$shared|packages/flutter/(assets/|tool/sync_button_artwork\.py$|lib/src/branding/)"
select_check dotnet 'packages/dotnet/|testing/uaepass-simulator/'
select_check flutter "$shared|packages/flutter/|\.fvmrc$"
# The regular Flutter build still covers Dart and artwork changes.
select_check swift '\.fvmrc$|packages/flutter/(example/)?(ios/|hook/|(pubspec(_overrides)?\.yaml|pubspec\.lock|build\.yaml|\.metadata)$)'
select_check node 'packages/node/|testing/uaepass-simulator/'
select_check react_native "$shared|packages/react-native/"
select_check simulator "$shared|testing/uaepass-simulator/"
