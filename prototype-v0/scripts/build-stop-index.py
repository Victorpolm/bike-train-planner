#!/usr/bin/env python3
"""Build provider-neutral service points from a verified official DiDok export.
No BFS/sample-frame filter; no identity inferred from names or coordinates.
Retain foreign border points and exact publisher dates. No live requests.
"""
import argparse, base64, collections, datetime, gzip, hashlib, json, math
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--input', required=True)
parser.add_argument('--receipt', required=True)
parser.add_argument('--metadata', required=True)
parser.add_argument('--metadata-receipt', required=True)
parser.add_argument('--output', default='server/data/official-stops.json')
args = parser.parse_args()
raw = Path(args.input).read_bytes()
receipt = json.loads(Path(args.receipt).read_text())
assert hashlib.sha256(raw).hexdigest() == receipt['sha256'], 'source receipt mismatch'
assert receipt['source_url'].startswith('https://data.sbb.ch/api/explore/v2.1/catalog/datasets/dienststellen-gemass-opentransportdataswiss/exports/json?')
metadata_raw = Path(args.metadata).read_bytes()
metadata_receipt = json.loads(Path(args.metadata_receipt).read_text())
assert hashlib.sha256(metadata_raw).hexdigest() == metadata_receipt['sha256'], 'metadata receipt mismatch'
metadata = json.loads(metadata_raw)
assert metadata['dataset_id'] == 'dienststellen-gemass-opentransportdataswiss', 'wrong catalogue dataset'
assert metadata_receipt['url'] == 'https://data.sbb.ch/api/explore/v2.1/catalog/datasets/dienststellen-gemass-opentransportdataswiss', 'wrong metadata source'
processed_at = metadata['metas']['default']['data_processed']
processed = datetime.datetime.fromisoformat(processed_at.replace('Z', '+00:00'))
retrieved = datetime.datetime.fromisoformat(receipt['retrieved_at_utc'].replace('Z', '+00:00'))
assert processed.tzinfo and retrieved.tzinfo and processed <= retrieved, 'invalid edition timestamp'
assert metadata['metas']['default']['update_frequency'] == 'DAILY', 'review changed source frequency'
records, excluded, ids = [], collections.Counter(), set()
data = json.loads(raw)
for row in data:
    point = row.get('geopos') or {}
    if row.get('stoppoint') != 'true' or row.get('operatingpointwithtimetable') != 'true':
        excluded['not_passenger_timetable_point'] += 1; continue
    if not all(isinstance(point.get(k), (int, float)) and math.isfinite(point[k]) for k in ('lat', 'lon')) or not (-90 <= point['lat'] <= 90 and -180 <= point['lon'] <= 180) or point['lat'] == point['lon'] == 0:
        excluded['invalid_coordinate'] += 1; continue
    key = str(row['number'])
    assert key not in ids and len(key) == 7 and key.isdigit(), 'duplicate/invalid identifier'
    ids.add(key)
    assert row['validfrom'] <= row['validto']
    records.append([key, row.get('sloid') or '', row['designationofficial'], point['lat'], point['lon'],
                    (row.get('meansoftransport') or 'UNKNOWN').split('|'), row['validfrom'], row['validto'], row['isocountrycode']])
records.sort(key=lambda row: row[0])
reviewed = datetime.date.fromisoformat(receipt['retrieved_at_utc'][:10]) + datetime.timedelta(days=30)
document = {'schema':'reroute-official-stop-index-v1', 'source':{'url':receipt['source_url'],
    'retrievedAt':receipt['retrieved_at_utc'], 'dataProcessedAt':processed_at,
    'metadataSha256':metadata_receipt['sha256'], 'sha256':receipt['sha256'], 'rawRows':len(data),
    'records':len(records), 'excluded':dict(excluded)}, 'reviewedThrough':reviewed.isoformat(), 'records':records}
body=json.dumps(document,ensure_ascii=False,separators=(',',':')).encode()
packed={'schema':document['schema'],'source':document['source'],'reviewedThrough':document['reviewedThrough'],
        'payloadSha256':hashlib.sha256(body).hexdigest(),'gzip':base64.b64encode(gzip.compress(body,mtime=0)).decode()}
Path(args.output).write_text(json.dumps(packed,separators=(',',':'))+'\n')
print(json.dumps({'records':len(records),'rawBytes':len(body),'packedBytes':Path(args.output).stat().st_size,
                  'countries':dict(collections.Counter(r[8] for r in records)),'excluded':dict(excluded)},sort_keys=True))
