#!/usr/bin/env bash
# Run from packages/dotnet after dotnet pack -o artifacts.
set -euo pipefail
package_id=Alkhajeh.UaePass.Server
if (( $# == 0 )); then
  shopt -s nullglob
  set -- artifacts/"$package_id".*.nupkg
fi
if (( $# != 1 )) || [[ ! -f "$1" ]]; then
  echo "Pass the path to the .nupkg produced by dotnet pack." >&2
  exit 1
fi
consumer="$(mktemp -d)"
feed="$consumer/feed"
mkdir "$feed"
cp "$1" "$feed/"
cd "$consumer"
dotnet new console --framework net10.0 --no-restore
# Isolate the NuGet cache so an older local build cannot satisfy the restore.
export NUGET_PACKAGES="$consumer/packages"
# The isolated feed contains exactly the artifact under test, including prerelease builds.
dotnet add package "$package_id" --source "$feed" --prerelease
cat > Program.cs <<'CS'
using Alkhajeh.UaePass.Server;
var client = new UaePassClient(new UaePassConfig(UaePassEnvironment.Staging, "test", "test", "http://localhost/callback"));
Console.WriteLine(client.GetType().Name);
CS
dotnet run --no-restore
