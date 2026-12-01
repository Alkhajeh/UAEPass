const { defineConfig, globalIgnores } = require('eslint/config');
const js = require('@eslint/js');
const ts = require('typescript-eslint');
const hooks = require('eslint-plugin-react-hooks');
const globals = require('globals');

module.exports = defineConfig([
  globalIgnores([
    'android/**',
    'ios/**',
    '.build/**',
    'dist/**',
    'src/artwork.generated.ts',
    'example/.expo/**',
    'example/android/**',
    'example/ios/**',
  ]),
  js.configs.recommended,
  { files: ['**/*.{ts,tsx}'], extends: [ts.configs.recommended, hooks.configs.flat.recommended] },
  {
    files: ['*.js', 'scripts/*.mjs', 'test/*.cjs'],
    languageOptions: { globals: globals.node },
  },
]);
