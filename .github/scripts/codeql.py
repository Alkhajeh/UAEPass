"""Select CodeQL jobs for the PR merge diff. Other events scan everything."""

import json
import os
import subprocess

LANGUAGES = ("actions", "csharp", "java-kotlin", "javascript-typescript", "python", "swift")
RN_ANDROID = "react-native-android"
ALL = {*LANGUAGES, RN_ANDROID}
PACKAGES = {
    "packages/flutter/": {"java-kotlin", "swift"},
    "packages/react-native/": {"javascript-typescript", RN_ANDROID},
    "packages/node/": {"javascript-typescript"},
    "packages/dotnet/": {"csharp"},
    "testing/uaepass-simulator/": {"javascript-typescript"},
}


def select(paths):
    jobs = set()
    for path in paths:
        if path.startswith(".github/"):
            return ALL
        if path.lower().endswith(".md"):
            continue
        for prefix, package_jobs in PACKAGES.items():
            if path.startswith(prefix):
                jobs.update(package_jobs)
                break
        else:
            # Shared artwork, new packages and repository-wide changes.
            return ALL

        # Tooling can use another language, e.g. the .NET browser tests.
        if path.endswith(".py"):
            jobs.add("python")
        if path.endswith((".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".html")):
            jobs.add("javascript-typescript")
        if path.endswith(".cs"):
            jobs.add("csharp")
    return jobs


def main():
    jobs = ALL
    if os.environ["GITHUB_EVENT_NAME"] == "pull_request":
        # Include deletions and both sides of renames, even across packages.
        diff = subprocess.check_output(
            ["git", "diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"]
        )
        jobs = select(os.fsdecode(path) for path in diff.split(b"\0") if path)

    matrix = [
        {
            "language": language,
            "build-mode": "manual" if language in ("java-kotlin", "swift") else "none",
            "runner": "macos-26" if language == "swift" else "ubuntu-latest",
        }
        for language in LANGUAGES
        if language in jobs
    ]
    print("Selected CodeQL jobs:", ", ".join(sorted(jobs)) or "none")
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print(f"matrix={json.dumps(matrix)}", file=output)
        print(f"react_native={json.dumps(RN_ANDROID in jobs)}", file=output)


if __name__ == "__main__":
    main()
