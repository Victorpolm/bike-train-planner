"""Regressions for dated identity renewal; no live provider requests."""
import csv
import importlib.util
import io
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('operator_identities', Path(__file__).with_name('generate-operator-identities.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def source(records):
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=['sboid', 'organisationNumber', 'status', 'abbreviationEn', 'validFrom', 'validTo', 'businessTypesId'], delimiter=';')
    writer.writeheader()
    for code, name, start, end in records:
        writer.writerow({'sboid': 'ch:1:sboid:' + code, 'organisationNumber': code, 'status': 'VALIDATED',
                         'abbreviationEn': name, 'validFrom': start, 'validTo': end, 'businessTypesId': '30'})
    return output.getvalue().encode()


class DatedIdentityImport(unittest.TestCase):
    def test_preserves_old_and_successor_rows_without_extending_retired_identity(self):
        data = module.generate(source([
            ('883', 'BSU', '1900-01-01', '2026-12-12'),
            ('883', 'BSGU', '2026-12-13', '9999-12-31'),
            ('894', 'BGU', '1900-01-01', '2026-12-12'),
        ]), '2026-11-28', '2025-12-14')
        self.assertEqual(data['identities']['OJP:883'][2], 'BSU')
        versions = data['datedIdentities']['OJP:883']
        self.assertEqual([(r[2], r[3], r[4]) for r in versions], [
            ('BSU', '1900-01-01', '2026-12-12'), ('BSGU', '2026-12-13', '9999-12-31')])
        self.assertEqual(data['identities']['OJP:894'][4], '2026-12-12')
        self.assertNotIn('OJP:894', data['datedIdentities'])

    def test_keeps_overlapping_versions_ambiguous_and_does_not_import_obsolete_rows(self):
        data = module.generate(source([
            ('1', 'FIRST', '2026-01-01', '2026-12-31'),
            ('1', 'CONFLICT', '2026-11-01', '2027-12-31'),
            ('2', 'OBSOLETE', '1900-01-01', '2020-01-01'),
        ]), '2026-11-28', '2025-12-14')
        self.assertNotIn('OJP:1', data['identities'])
        self.assertEqual(len(data['datedIdentities']['OJP:1']), 2)
        self.assertEqual(data['ambiguousKeysExcluded'], 2)  # OJP and SBOID aliases
        self.assertNotIn('OJP:2', data['identities'])
        self.assertNotIn('OJP:2', data['datedIdentities'])


if __name__ == '__main__':
    unittest.main()
