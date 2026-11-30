"""Derive exact, dated business identities from the official Atlas CSV.

Usage: python scripts/generate-operator-identities.py INPUT_CSV --checked YYYY-MM-DD
Use the official full CSV and --retain-from YYYY-MM-DD to keep historical and
future versions. Original publisher row dates are never extended. Ambiguous
concurrent rows are preserved as uncertainty, not arbitrarily selected.
"""
import argparse
import csv
import hashlib
import io
import json
from collections import defaultdict
from pathlib import Path


def generate(raw, checked, retain_from):
    text = raw.decode('utf-8-sig')
    rows = csv.DictReader(io.StringIO(text), delimiter=';' if text.splitlines()[0].count(';') > text.splitlines()[0].count(',') else ',')
    by = defaultdict(set)
    for source in rows:
        if source.get('status') != 'VALIDATED' or not source.get('sboid') or not source.get('organisationNumber', '').isdigit():
            continue
        start, end = source['validFrom'], source['validTo']
        if end < retain_from or end < start:
            continue
        # Use each business, not its parent company. Sibling businesses can
        # have different policies (e.g. STI and STI Berg).
        abbreviation = ' '.join(source.get('abbreviationEn', '').upper().split())
        if not abbreviation:
            continue
        code = str(int(source['organisationNumber']))
        row = (code, source['sboid'].upper(), abbreviation, start, end, source.get('businessTypesId', ''))
        for key in ['OJP:' + code, source['sboid'].upper()]:
            by[key].add(row)
    current, dated, ambiguous = {}, {}, 0
    for key, versions in sorted(by.items()):
        ordered = sorted(versions, key=lambda row: (row[3], row[4], row[2]))
        active = [row for row in ordered if row[3] <= checked <= row[4]]
        if len(active) == 1:
            current[key] = list(active[0])
        elif len(active) > 1:
            ambiguous += 1
        if len(ordered) > 1 or len(active) != 1:
            dated[key] = [list(row) for row in ordered]
    return {'format': 2, 'source': 'https://data.opentransportdata.swiss/dataset/business-organisation-v2',
            'checked': checked, 'retainedFrom': retain_from, 'inputSha256': hashlib.sha256(raw).hexdigest(),
            'columns': ['businessNumber', 'sboid', 'abbreviation', 'validFrom', 'validThrough', 'businessTypes'],
            'ambiguousKeysExcluded': ambiguous, 'identities': current, 'datedIdentities': dated}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input')
    parser.add_argument('--checked', required=True)
    parser.add_argument('--retain-from')
    parser.add_argument('--output', default='src/operator-identities.json')
    parser.add_argument('--resource-url')
    args = parser.parse_args()
    result = generate(Path(args.input).read_bytes(), args.checked, args.retain_from or args.checked)
    if args.resource_url:
        result['resourceUrl'] = args.resource_url
    Path(args.output).write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n')
    print(json.dumps({'currentKeys': len(result['identities']), 'datedKeys': len(result['datedIdentities']),
                      'ambiguousCurrentKeys': result['ambiguousKeysExcluded'], 'sha256': result['inputSha256']}))


if __name__ == '__main__':
    main()
