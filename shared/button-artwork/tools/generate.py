"""Build the SDK artwork catalogs from the checked-in UAE PASS SVGs."""

import argparse
import base64
from collections import defaultdict
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
from xml.etree import ElementTree as ET
from zipfile import ZipFile

import resvg_py

ROOT = Path(__file__).resolve().parents[1]
GENERATED = ROOT / "generated"
SVG = "{http://www.w3.org/2000/svg}"
XLINK = "{http://www.w3.org/1999/xlink}"
ET.register_namespace("", SVG[1:-1])
ET.register_namespace("xlink", XLINK[1:-1])


def shadow_layers(svg):
    """Separate the filter result from the scalable foreground geometry."""
    shadow = deepcopy(svg)
    if svg.find(".//" + SVG + "use[@filter]") is not None:
        # Sketch exports put the filtered shadow in a separate <use>.
        def prune(node):
            for child in list(node):
                if child.tag == SVG + "defs" or "filter" in child.attrib:
                    continue
                if child.tag == SVG + "g":
                    prune(child)
                    if len(child):
                        continue
                node.remove(child)

        prune(shadow)
        for parent in svg.iter():
            for child in list(parent):
                if "filter" in child.attrib or child.tag == SVG + "filter":
                    parent.remove(child)
    else:
        group = shadow.find(SVG + "g")
        # The opaque first shape determines the outer shadow of the group.
        for child in list(group)[1:]:
            group.remove(child)
        effect = shadow.find(".//" + SVG + "filter")
        if effect[-1].get("in") != "SourceGraphic":
            raise ValueError("Unrecognized UAE PASS shadow filter")
        effect.remove(effect[-1])
        del svg.find(SVG + "g").attrib["filter"]
        defs = svg.find(SVG + "defs")
        defs.remove(defs.find(SVG + "filter"))
    return shadow


def portable_svg(source):
    svg = ET.fromstring(source)
    _, _, width, height = svg.get("viewBox").split()
    shadow = shadow_layers(svg)
    png = resvg_py.svg_to_bytes(
        svg_string=ET.tostring(shadow, encoding="unicode"),
        zoom=3,
        skip_system_fonts=True,
    )
    background = ET.Element(
        SVG + "image",
        {
            "width": width,
            "height": height,
            XLINK + "href": "data:image/png;base64," + base64.b64encode(png).decode(),
        },
    )
    svg.insert(0, background)
    # Both SDKs support solid fills and group opacity. The official disabled
    # icon uses luminosity blending over a neutral background. Bake its hue away.
    for group in svg.iter(SVG + "g"):
        if group.get("style") == "mix-blend-mode:luminosity":
            del group.attrib["style"]
            for path in group.iter(SVG + "path"):
                color = path.get("fill", "")
                if color.startswith("#"):
                    r, g, b = bytes.fromhex(color[1:])
                    gray = round(.30 * r + .59 * g + .11 * b)
                    path.set("fill", "#%02x%02x%02x" % (gray, gray, gray))
    for node in svg.iter():
        node.tail = None
        if node.text and not node.text.strip():
            node.text = None
    markup = ET.tostring(svg, encoding="unicode")
    return [int(width), int(height), markup]


def catalog_bytes(variants, scenes):
    """Store shared geometry once within each independently loadable catalog."""
    fragments, indices, drawings, source_ids = [], {}, [], {}
    entries = {}
    for key, source in variants.items():
        if source not in source_ids:
            width, height, tokens = scenes[source]
            parts = []
            for fragment in tokens:
                if fragment not in indices:
                    indices[fragment] = len(fragments)
                    fragments.append(fragment)
                parts.append(indices[fragment])
            source_ids[source] = len(drawings)
            drawings.append([width, height, parts])
        entries[key] = source_ids[source]
    output = {"fragments": fragments, "drawings": drawings, "variants": entries}
    return (json.dumps(output, separators=(",", ":")) + "\n").encode("utf-8")


def files(folder):
    return {file.relative_to(folder) for file in folder.rglob("*") if file.is_file()}


def same_inventory(actual, expected, description):
    if actual != expected:
        missing = sorted(map(str, expected - actual))
        extra = sorted(map(str, actual - expected))
        raise ValueError(f"{description}: missing {missing}, unexpected {extra}")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def inputs(manifest):
    for drawing in manifest["drawings"].values():
        yield drawing["source"]
        yield from drawing["references"].values()


def verify_inputs(manifest):
    variants = manifest["variants"]
    drawings = manifest["drawings"]
    families = {"icon"}
    for action, labels in manifest["labels"].items():
        same_inventory(set(labels), {"en", "ar"}, action + " labels")
        families.update(f"{action}/{language}" for language in labels)
    expected_keys = {
        f"{family}/{shape}_{style}_{state}"
        for family in families
        for shape in ["rounded", "fully_rounded", "square_corners"]
        for style in ["white", "white_outline", "black"]
        for state in ["active", "focused", "pressed", "disabled"]
    }
    same_inventory(set(variants), expected_keys, "logical variants")
    # An alias always resolves directly to a canonical drawing.
    same_inventory(set(drawings), set(variants.values()), "canonical drawings")
    for key, drawing in drawings.items():
        if variants[key] != key:
            raise ValueError(f"Canonical drawing points to another drawing: {key}")
        source = drawing["source"]
        if source["path"] != f"sources/{key}.svg":
            raise ValueError(f"Wrong source path for {key}")
        if not drawing["references"]:
            raise ValueError(f"No reference for {key}")
        for density, reference in drawing["references"].items():
            if not re.fullmatch(r"[1-9][0-9]*x", density):
                raise ValueError(f"Invalid reference density {density} in {key}")
            suffix = "" if density == "1x" else "@" + density
            if reference["path"] != f"references/png/{key}{suffix}.png":
                raise ValueError(f"Wrong reference path at {key}, {density}")
            if reference.get("method") == "rasterized":
                if any(reference[field] != source[field] for field in ("archive", "member")):
                    raise ValueError(f"Rasterized reference differs from SVG source: {key}")
            elif not reference["member"].endswith(".png"):
                raise ValueError(f"Missing PNG archive member for {key}, {density}")

    for folder in ["sources", "references"]:
        expected = {
            Path(entry["path"]).relative_to(folder)
            for entry in inputs(manifest)
            if entry["path"].startswith(folder + "/")
        }
        same_inventory(files(ROOT / folder), expected, folder)

    archives = {item["archive"] for item in manifest["archives"]}
    for entry in inputs(manifest):
        if entry["archive"] not in archives or not entry["member"]:
            raise ValueError(f"Missing source archive/member: {entry['path']}")
        if sha256((ROOT / entry["path"]).read_bytes()) != entry["sha256"]:
            raise ValueError(f"Checksum differs from manifest: {entry['path']}")


def verify_archives(manifest, directory):
    entries = list(inputs(manifest))
    for archive in manifest["archives"]:
        name = archive["archive"]
        path = directory / name
        if sha256(path.read_bytes()) != archive["sha256"]:
            raise ValueError(f"Archive checksum differs from manifest: {path}")
        with ZipFile(path) as original:
            for entry in entries:
                # Derived PNGs are hashed locally; their source SVG is verified separately.
                if entry["archive"] != name or entry.get("method") == "rasterized":
                    continue
                member = original.read(entry["member"])
                if sha256(member) != entry["sha256"]:
                    raise ValueError(f"Archive member differs: {name} / {entry['member']}")


def generate(manifest):
    scenes = {}
    for key, drawing in manifest["drawings"].items():
        width, height, markup = portable_svg((ROOT / drawing["source"]["path"]).read_bytes())
        # Isolate path geometry so different fills can reuse the same fragment.
        parts = [
            part
            for tag in re.findall(r'<[^>]+>|[^<]+', markup)
            for part in re.split(r'(?<= d=")([^"]+)(?=")', tag)
            if part
        ]
        scenes[key] = (width, height, parts)

    variants = dict(sorted(manifest["variants"].items()))
    native = catalog_bytes(variants, scenes)
    outputs = {Path("native/button-vectors.json"): native}
    groups = defaultdict(dict)
    for key, canonical in variants.items():
        family = re.split(r"_(?:white|black)_", key, maxsplit=1)[0].replace("/", "-")
        groups[family][key] = canonical
    for family, group in groups.items():
        outputs[Path("web") / (family + ".json")] = catalog_bytes(group, scenes)

    provenance = {
        "manifest": "shared/button-artwork/manifest.json",
        "manifestSha256": sha256((ROOT / "manifest.json").read_bytes()),
        "archives": manifest["archives"],
        "catalogSha256": sha256(native),
        "variants": len(variants),
        "drawings": len(scenes),
    }
    outputs[Path("manifest.json")] = (json.dumps(provenance, indent=2) + "\n").encode("utf-8")
    return outputs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail on missing, stale or different outputs")
    parser.add_argument("--verify-archives", type=Path, metavar="DIRECTORY",
                        help="also compare sources and supplied PNGs to the three original ZIPs")
    args = parser.parse_args()
    if resvg_py.__version__ != "0.5.0":
        parser.error("Install resvg-py==0.5.0 (see the artwork README)")
    try:
        manifest = json.loads((ROOT / "manifest.json").read_bytes())
        verify_inputs(manifest)
        if args.verify_archives:
            verify_archives(manifest, args.verify_archives)
        outputs = generate(manifest)
        unexpected = files(GENERATED) - outputs.keys()
        if unexpected:
            raise ValueError(f"Unexpected generated files: {sorted(map(str, unexpected))}")
        for path, data in outputs.items():
            target = GENERATED / path
            if target.is_file() and target.read_bytes() == data:
                continue
            if args.check:
                raise ValueError(f"Regenerate missing or changed output: {path}")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
