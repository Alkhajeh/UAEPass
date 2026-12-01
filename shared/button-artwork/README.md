# UAE PASS button artwork

Flutter and React Native build their button artwork from the SVGs and manifest in this directory. The logo and lettering come directly from the provider’s drawings. The generator keeps the foreground scalable and bakes each shadow into a transparent 3× layer so the supported renderers can draw it consistently. A catalog stores repeated SVG fragments once and maps each logical variant to a drawing.

## Contents

| Path | Purpose |
| --- | --- |
| `manifest.json` | Logical variants, canonical drawing IDs, accessible labels, natural widths, and source and reference provenance |
| `sources/` | 384 selected official SVGs, byte-for-byte as supplied |
| `references/png/` | 1,032 PNG fixtures used by the Flutter render tests. The simulator also serves one of the icons. |
| `generated/native/button-vectors.json` | Complete drawing catalog for Flutter mobile and React Native |
| `generated/web/` | 39 independently loadable Flutter Web catalogs |
| `generated/manifest.json` | Package provenance with the original archive hashes and the checksums of the full manifest and native catalog |
| `tools/generate.py` | Offline verification and catalog generation |

The supported text actions are `sign_in`, `login`, `register_account`, `sign_up`, `authorize`, and `sign`. Each has English and Arabic artwork. The `icon` family is shared across languages. Each family has three shapes, three styles, and four interaction states, for 468 choices. Every web group contains the twelve style and state combinations for one family and shape.

## Names and provenance

Variant IDs use `<action>/<language>/<shape>_<style>_<state>`. A logo-only ID uses `icon/<shape>_<style>_<state>`. For example, the source file for `sign_in/en/rounded_white_outline_active` is `sources/sign_in/en/rounded_white_outline_active.svg`. The corresponding reference filenames end in `.png`, `@2x.png`, and `@3x.png`. Authorize references use `@4x.png`.

Look up a logical ID in `manifest.json` under `variants`, then look up the returned canonical ID in `drawings`. Each source and reference records the repository-relative path within this directory, its SHA-256, the original ZIP name, and the exact archive member. The 84 aliases preserve the existing artwork selection for each individual variant. Several Arabic labels share wording, and some states still use distinct drawings. The widths in `labels` are logical units at a button height of 50 logical units. Authorize uses widths of 301.75 in English and 323.75 in Arabic.

The black icon family uses twelve drawings from the provider’s earlier icon set to retain a legible fingerprint. For that family the 1× PNGs came from the provider and the 2× and 3× references were rasterized from its SVGs. The latter records have `"method": "rasterized"` and identify the source SVG. All other references came directly from the provider’s PNG exports. The manifest pins the three original downloads. [Current provider artwork](https://docs.uaepass.ae/guidelines/design-guidelines/button-guidelines/button-assets) · [Additional official icon artwork](https://docs.uaepass.ae/guidelines/design-guidelines/uaepass-button-guideline)

## Regenerate or verify

From the repository root, set up Python 3.11 and the pinned renderer once in a virtual environment.

```sh
python3.11 -m venv /tmp/uaepass-artwork
/tmp/uaepass-artwork/bin/python -m pip install resvg-py==0.5.0
```

Generate the framework-neutral outputs, then sync the Flutter package and build React Native.

```sh
/tmp/uaepass-artwork/bin/python shared/button-artwork/tools/generate.py
/tmp/uaepass-artwork/bin/python packages/flutter/tool/sync_button_artwork.py
npm --prefix packages/react-native run build
```

For read-only verification, run both Python commands with `--check`. The shared check verifies the source and fixture checksums, keys and file inventory, then compares the freshly generated catalogs with the checked-in filenames and bytes. Normal regeneration works offline and writes only changed outputs. Applications consume package-local artifacts.

To audit a provider update, download the three ZIPs named in the manifest into one directory. This additional check verifies their archive hashes, compares every checked-in SVG and all 1,008 supplied PNGs against the original members, and verifies the 24 derived PNGs against their recorded file hashes.

```sh
/tmp/uaepass-artwork/bin/python shared/button-artwork/tools/generate.py --check --verify-archives /path/to/downloaded/zips
```

When adopting changed provider artwork, review each affected variant, update its source and independent PNG references, record its archive member and hashes in the manifest, and regenerate. Run the full Flutter render matrix and React Native package checks before release. [Repository development checks](../../AGENTS.md)
