"""Build an offline district index from https://download.geonames.org/export/dump/LK.zip.
GeoNames, CC BY 4.0 https://creativecommons.org/licenses/by/4.0/
Filtered, grouped and rounded. Run python3 build_places.py LK.zip.
"""
import gzip
import json
from pathlib import Path
import sys
from zipfile import ZipFile

from operations import DISTRICTS


def build(archive):
    with ZipFile(archive) as source:
        rows = [line.decode().strip().split("\t") for line in source.open("LK.txt")]
    names = {r[11]: r[1].removesuffix(" District").replace("Moneragala", "Monaragala")
             for r in rows if r[7] == "ADM2"}
    assert set(names.values()) == set(DISTRICTS)
    places = {name: set() for name in DISTRICTS}
    for r in rows:
        if r[11] not in names or not (r[6] == "P" or r[7] in ("TMPL","HSP","SCH","RSTN","EST","JCT")):
            continue
        lat, lng = round(float(r[4]),5), round(float(r[5]),5)
        if 5 <= lat <= 10 and 79 <= lng <= 83 and r[7] not in ("PPLH","PPLQ","PPLW"):
            places[names[r[11]]].add((r[1],lat,lng))
    assert all(places.values())
    print(len(places), "districts,", sum(map(len,places.values())), "entries")
    data = json.dumps({d: sorted(v) for d,v in places.items()}, separators=(",",":"))
    Path(__file__).with_name("places.json.gz").write_bytes(gzip.compress(data.encode(),mtime=0))


if __name__ == "__main__":
    build(sys.argv[1])
