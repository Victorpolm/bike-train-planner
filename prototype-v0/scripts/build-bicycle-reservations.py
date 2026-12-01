"""Build a bounded, positive-only HRDF VR index. No API keys or bulk feed in output.

Use --url (official permalink by default), --zip, or --extracted for a retained
audit extraction containing ECKDATEN, BITFELD, all-reservation-blocks.jsonl and
sjyid.jsonl. Remote ZIP members are streamed with Range and CRC verification.
"""
import argparse
import base64
from collections import Counter
from datetime import datetime, timezone
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import struct
import tempfile
import urllib.request
import urllib.parse
import zipfile
import zlib

SOURCE = "https://opentransportdata.swiss/en/cookbook/timetable-cookbook/hafas-rohdaten-format-hrdf/"
PERMALINK = "https://data.opentransportdata.swiss/dataset/timetable-54-2026-hrdf/permalink"


class RemoteZip:
    def __init__(self, url):
        if not url.startswith("https://data.opentransportdata.swiss/"):
            raise ValueError("Use an official Swiss timetable URL")
        self.url, self.identity = url, None
        with self.request("-65536") as response:
            tail = response.read()
        pos = tail.rfind(b"PK\x05\x06")
        if pos < 0:
            raise ValueError("ZIP directory missing")
        end = struct.unpack_from("<4s4H2IH", tail, pos)
        size, offset = end[5:7]
        if size > 2_000_000 or offset == 0xffffffff:
            raise ValueError("Unsupported ZIP directory")
        with self.request(f"{offset}-{offset + size - 1}") as response:
            directory = response.read()
        self.entries = {}
        pos = 0
        while pos < len(directory):
            h = struct.unpack_from("<4s6H3I5H2I", directory, pos)
            if h[0] != b"PK\x01\x02" or h[4] != 8:
                raise ValueError("Unsupported ZIP entry")
            n, x, k = h[10:13]
            name = directory[pos + 46:pos + 46 + n].decode("utf-8")
            self.entries[name] = (h[7], h[8], h[9], h[16])
            pos += 46 + n + x + k

    def request(self, byte_range):
        request = urllib.request.Request(self.url, headers={"Range": "bytes=" + byte_range,
            "User-Agent": "Re.route HRDF reservation index"})
        response = urllib.request.urlopen(request, timeout=45)
        if response.status != 206:
            response.close()
            raise ValueError("Server must honour byte ranges")
        content_range = response.headers.get("Content-Range", "")
        # The permalink redirects to a newly signed object URL per request.
        # Authentication query strings may rotate while the object is identical.
        location = urllib.parse.urlsplit(response.geturl())
        identity = (location.scheme, location.netloc, location.path, content_range.split("/")[-1], response.headers.get("ETag"), response.headers.get("Last-Modified"))
        if self.identity is not None and identity != self.identity:
            response.close()
            raise ValueError("Feed changed during download; restart")
        self.identity = identity
        if not byte_range.startswith("-") and not content_range.startswith("bytes " + byte_range.split("-")[0] + "-"):
            response.close()
            raise ValueError("Incorrect range response")
        return response

    def pieces(self, name):
        expected_crc, compressed, expected_size, offset = self.entries[name]
        if compressed > 250_000_000 or expected_size > 5_000_000_000:
            raise ValueError("ZIP member exceeds import limit")
        with self.request(f"{offset}-{offset + compressed + 1024}") as response:
            header = response.read(30)
            if header[:4] != b"PK\x03\x04":
                raise ValueError("ZIP member header mismatch")
            n, x = struct.unpack_from("<HH", header, 26)
            actual_name = response.read(n)
            response.read(x)
            if actual_name.decode("utf-8") != name:
                raise ValueError("ZIP member name mismatch")
            decoder, remaining, size, crc = zlib.decompressobj(-15), compressed, 0, 0
            while remaining:
                chunk = response.read(min(65536, remaining))
                if not chunk:
                    raise ValueError("Truncated ZIP member")
                remaining -= len(chunk)
                raw = decoder.decompress(chunk)
                size += len(raw)
                if size > expected_size:
                    raise ValueError("Unexpected ZIP member size")
                crc = zlib.crc32(raw, crc)
                yield raw
            raw = decoder.flush()
            size += len(raw)
            crc = zlib.crc32(raw, crc)
            yield raw
            if not decoder.eof or size != expected_size or crc != expected_crc:
                raise ValueError("ZIP member integrity check failed")

    def lines(self, name):
        tail = b""
        for part in self.pieces(name):
            lines = (tail + part).split(b"\n")
            tail = lines.pop()
            for line in lines:
                yield line.decode("utf-8").rstrip("\r")
        if tail:
            yield tail.decode("utf-8").rstrip("\r")


class LocalZip:
    def __init__(self, path):
        self.archive = zipfile.ZipFile(path)

    def lines(self, name):
        with self.archive.open(name) as stream:
            for line in io.TextIOWrapper(stream, encoding="utf-8"):
                yield line.rstrip("\r\n")


def extract(source, directory):
    for name in ("ECKDATEN", "BITFELD"):
        (directory / name).write_text("\n".join(source.lines(name)) + "\n", encoding="utf-8")
    refs, block, total = set(), [], 0
    with (directory / "all-reservation-blocks.jsonl").open("w") as out:
        def finish():
            if any(line.startswith("*A VR") for line in block):
                out.write(json.dumps(block, ensure_ascii=False) + "\n")
                refs.update(line[29:38].strip() for line in block if line.startswith("*I JY"))
        for line in source.lines("FPLAN"):
            if line.startswith("*Z "):
                finish()
                block = []
                total += 1
            block.append(line)
            if len(block) > 10000:
                raise ValueError("Invalid journey block")
        finish()
    with (directory / "sjyid.jsonl").open("w") as out:
        for line in source.lines("INFOTEXT_EN"):
            if line[:9] in refs:
                out.write(json.dumps([line[:9], line[10:]]) + "\n")
    return total


def minutes(value):
    value = value.strip()
    if not value or value.startswith("-"):
        return None  # Passing/no-boarding events are not usable endpoints.
    if not re.fullmatch(r"\d{5}", value):
        raise ValueError("Invalid time")
    hour, minute = divmod(int(value), 100)
    if minute >= 60:
        raise ValueError("Invalid minute")
    return hour * 60 + minute


def boundary(ids, value, first):
    value = value.strip()
    if not value:
        return 0 if first else len(ids) - 1
    if first and ids[0] == value:
        return 0
    if not first and ids[-1] == value:
        return len(ids) - 1
    hits = [i for i, item in enumerate(ids) if item == value]
    return hits[0] if len(hits) == 1 else None


def compile_index(directory, url, checked):
    calendars = {line[:6]: line[7:].strip() for line in (directory / "BITFELD").read_text().splitlines()}
    refs = dict(json.loads(line) for line in read_lines(directory / "sjyid.jsonl"))
    period = (directory / "ECKDATEN").read_text().splitlines()
    start, end = [datetime.strptime(value, "%d.%m.%Y").date() for value in period[:2]]
    days = (end - start).days + 1
    if not 1 <= days <= 400:
        raise ValueError("Unsupported timetable period")
    def calendar(ref):
        ref = ref.strip()
        mask = calendars[ref] if ref and ref != "000000" else "F" * ((days + 5) // 4)
        if not re.fullmatch("[0-9A-F]+", mask) or len(mask) * 4 < days + 2:
            raise ValueError("Invalid calendar mask")
        return mask
    stats, journeys, seen = Counter(), {}, {}
    for line in read_lines(directory / "all-reservation-blocks.jsonl"):
        block = json.loads(line)
        stats["inputBlocks"] += 1
        try:
            identity = [row for row in block if row.startswith("*I JY")]
            if len(identity) != 1 or identity[0][6:28].strip():
                stats["scopedIdentity"] += 1; continue
            sjyid = refs.get(identity[0][29:38])
            if not sjyid or not re.fullmatch(r"ch:\d+:sjyid:[A-Za-z0-9:_-]+", sjyid):
                stats["unmatchedIdentity"] += 1; continue
            if block[0][23:30].strip() or any(row.startswith(("*KW", "*B:")) for row in block):
                stats["unsupportedJourney"] += 1; continue
            stops = [[row[:7], minutes(row[29:35]), minutes(row[36:42])] for row in block if re.fullmatch(r"\d{7}", row[:7])]
            if len(stops) < 2:
                stats["shortJourney"] += 1; continue
            ids = [stop[0] for stop in stops]
            service = [row for row in block if row.startswith("*A VE")]
            if len(service) != 1 or service[0][29:42].strip():
                stats["scopedServiceCalendar"] += 1; continue
            if boundary(ids, service[0][6:13], True) != 0 or boundary(ids, service[0][14:21], False) != len(ids) - 1:
                stats["partialServiceCalendar"] += 1; continue
            reservations = []
            for row in block:
                if not row.startswith("*A VR"):
                    continue
                if row[29:42].strip():
                    stats["timedReservation"] += 1; continue
                a, b = boundary(ids, row[6:13], True), boundary(ids, row[14:21], False)
                if a is None or b is None or a >= b:
                    stats["ambiguousBoundary"] += 1; continue
                mask = row[22:28].strip()
                reservations.append([a, b, calendar(mask) if mask and mask != "000000" else None])
            if not reservations:
                stats["noUsableReservation"] += 1; continue
            variant = {"days": calendar(service[0][22:28]), "stops": stops, "vr": reservations}
            digest = hashlib.sha256(json.dumps(variant, separators=(",", ":")).encode()).hexdigest()
            if digest in seen.setdefault(sjyid, set()):
                stats["duplicateVariant"] += 1; continue
            seen[sjyid].add(digest)
            journeys.setdefault(sjyid, []).append(variant)
            stats["includedVariants"] += 1
            stats["reservationAttributes"] += len(reservations)
        except (ValueError, KeyError, IndexError):
            stats["malformed"] += 1
    feed = {"source": SOURCE, "url": url, "edition": period[2].split("$")[1], "validFrom": str(start), "validThrough": str(end), "checked": checked}
    return {"feed": feed, "journeys": journeys}, stats


def read_lines(path):
    with path.open(encoding="utf-8") as stream:
        yield from stream


def shard_number(value):
    number = 2166136261
    for char in value:
        number = ((number ^ ord(char)) * 16777619) & 0xffffffff
    return number % 64


def pack(data):
    shards = [{} for _ in range(64)]
    for key, value in data["journeys"].items():
        shards[shard_number(key)][key] = value
    payloads = [json.dumps({"feed": data["feed"], "journeys": shard}, separators=(",", ":")).encode() for shard in shards]
    if max(map(len, payloads)) > 1_500_000:
        raise ValueError("A shard exceeds the Worker memory budget")
    return {"format": 1, "feed": data["feed"], "shards": [base64.b64encode(gzip.compress(raw, mtime=0)).decode() for raw in payloads]}, max(map(len, payloads))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--zip", type=Path)
    group.add_argument("--extracted", type=Path)
    parser.add_argument("--url", default=PERMALINK)
    parser.add_argument("--output", type=Path, default=Path("server/data/bicycle-reservations.json"))
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="reroute-hrdf-") as temporary:
        directory = args.extracted or Path(temporary)
        total = None
        if not args.extracted:
            total = extract(LocalZip(args.zip) if args.zip else RemoteZip(args.url), directory)
        data, stats = compile_index(directory, args.url, datetime.now(timezone.utc).date().isoformat())
        if stats["malformed"] or not data["journeys"]:
            raise ValueError(f"Import is incomplete: {stats}")
        packed, largest = pack(data)
        packed["statistics"] = {**stats, "uniqueJourneys": len(data["journeys"]), "largestShardBytes": largest,
            **({"totalJourneys": total} if total is not None else {})}
        raw = json.dumps(packed, separators=(",", ":")).encode()
        args.output.parent.mkdir(parents=True, exist_ok=True)
        temporary_output = args.output.with_suffix(".tmp")
        temporary_output.write_bytes(raw)
        temporary_output.replace(args.output)
        print(json.dumps({"feed": data["feed"], "statistics": packed["statistics"], "bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()}, indent=2))


if __name__ == "__main__":
    main()
