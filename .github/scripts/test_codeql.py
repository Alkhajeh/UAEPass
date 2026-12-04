import unittest

from codeql import ALL, RN_ANDROID, select


class CodeQLSelectionTest(unittest.TestCase):
    def test_full_scan(self):
        for path in (".github/workflows/ci.yml", "shared/button-artwork/manifest.json", "new/package"):
            with self.subTest(path=path):
                self.assertEqual(select([path]), ALL)

    def test_documentation(self):
        self.assertEqual(select(["README.md", "packages/flutter/README.md"]), set())

    def test_package_changes(self):
        cases = {
            "packages/flutter/pubspec.yaml": {"swift", "java-kotlin"},
            "packages/react-native/example/package-lock.json": {"javascript-typescript", RN_ANDROID},
            "packages/node/src/index.ts": {"javascript-typescript"},
            "testing/uaepass-simulator/server.ts": {"javascript-typescript"},
            "packages/dotnet/src/Client.cs": {"csharp"},
        }
        for path, jobs in cases.items():
            with self.subTest(path=path):
                self.assertEqual(select([path]), jobs)

    def test_cross_package_tools(self):
        paths = ["packages/dotnet/tests/simulator-browser.mjs", "packages/flutter/tool/sync.py"]
        self.assertEqual(select(paths), {"csharp", "javascript-typescript", "swift", "java-kotlin", "python"})


if __name__ == "__main__":
    unittest.main()
