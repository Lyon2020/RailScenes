"""Build the globe's country-level snapshot from the public Flag Counter map."""

import argparse
import html
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile


def read_countries(page):
    # Each country is one Leaflet marker, with the country and count in its popup.
    if "</html>" not in page.lower() or "L.map('map'" not in page:
        raise ValueError("Incomplete Flag Counter map")
    markers = re.split(r"\bL\.marker\s*\(", page)[1:]
    if not markers:
        raise ValueError("The map did not contain country markers")

    countries = []
    names = set()
    for marker in markers:
        coordinates = re.match(r"\s*\[\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]", marker)
        popup = re.search(r"\.bindPopup\s*\(.*?<b>([^<]+)</b>.*?Visitors:\s*([\d,]+)\s*<", marker, re.S)
        if not coordinates or not popup:
            raise ValueError("Unrecognized country marker")
        lat, lon = map(float, coordinates.groups())
        name = html.unescape(popup[1]).replace("\\'", "'").strip()
        visitors = int(popup[2].replace(",", ""))
        if not name or name in names or not (-90 <= lat <= 90 and -180 <= lon <= 180) or visitors < 1:
            raise ValueError("Invalid or duplicate country marker")
        names.add(name)
        countries.append({"name": name, "lat": lat, "lon": lon, "visitors": visitors})

    return sorted(countries, key=lambda item: (-item["visitors"], item["name"]))


def update_snapshot(page, output):
    countries = read_countries(page)
    if output.exists():
        old_countries = json.loads(output.read_text(encoding="utf-8"))["countries"]
        if countries == old_countries:
            return
        counts = {country["name"]: country["visitors"] for country in countries}
        if any(counts.get(country["name"], 0) < country["visitors"] for country in old_countries):
            raise ValueError("The new map is missing previously recorded visits")

    now = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    snapshot = {"updatedAt": now, "countries": countries}
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=output.parent, delete=False) as tmp:
        json.dump(snapshot, tmp, indent=2, ensure_ascii=False)
        tmp.write("\n")
    Path(tmp.name).replace(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("map_html", type=Path)
    parser.add_argument("snapshot", type=Path)
    args = parser.parse_args()
    update_snapshot(args.map_html.read_text(encoding="utf-8"), args.snapshot)
