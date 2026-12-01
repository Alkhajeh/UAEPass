"""Check the generated Expo example's app-return registration after two prebuilds."""
import plistlib
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

scheme = "ae.example.uaepass.rndemo"
if sys.argv[1] == "ios":
    with Path("ios/UAEPASSDemo/Info.plist").open("rb") as stream:
        info = plistlib.load(stream)
    schemes = [item for group in info["CFBundleURLTypes"] for item in group["CFBundleURLSchemes"]]
    assert schemes.count(scheme) == 1
    for query in ("uaepass", "uaepassstg"):
        assert info["LSApplicationQueriesSchemes"].count(query) == 1
else:
    ns = "{http://schemas.android.com/apk/res/android}"
    manifest = ET.parse("android/app/src/main/AndroidManifest.xml")
    for host in ("success", "failure"):
        filters = [f for f in manifest.findall(".//activity/intent-filter")
                   if any(d.get(ns+"scheme") == scheme and d.get(ns+"host") == host for d in f.findall("data"))]
        assert len(filters) == 1
        assert any(a.get(ns+"name") == "android.intent.action.VIEW" for a in filters[0].findall("action"))
        assert {c.get(ns+"name") for c in filters[0].findall("category")} >= {
            "android.intent.category.DEFAULT", "android.intent.category.BROWSABLE"}
