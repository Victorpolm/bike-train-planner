import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("hrdf_reservations", Path(__file__).with_name("build-bicycle-reservations.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def fixed(prefix, fields):
    row = list(prefix.ljust(60))
    for start, value in fields:
        row[start:start + len(value)] = value
    return "".join(row)


class ReservationImport(unittest.TestCase):
    def test_section_and_calendar_import_with_conservative_scoped_exclusion(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "ECKDATEN").write_text("03.11.2026\n04.11.2026\nFahrplan$30.10.2026 20:20:17$5.40.41\n")
            (folder / "BITFELD").write_text("000001 F0\n000002 E0\n")
            (folder / "sjyid.jsonl").write_text(json.dumps(["000000001", "ch:1:sjyid:test:1"]) + "\n")
            block = [fixed("*Z 000001 000011", []), fixed("*I JY", [(29, "000000001")]),
                fixed("*A VE", [(6, "8500010"), (14, "8503000"), (22, "000001")]),
                fixed("*A VR", [(6, "8500010"), (14, "8503000"), (22, "000002")]),
                fixed("8500010", [(36, " 00800")]), fixed("8503000", [(29, " 00900")])]
            timed = block.copy()
            timed[2] = fixed("*A VE", [(6, "8500010"), (14, "8503000"), (22, "000001"), (29, " 00800")])
            (folder / "all-reservation-blocks.jsonl").write_text("\n".join(map(json.dumps, [block, timed])) + "\n")
            result, stats = module.compile_index(folder, module.PERMALINK, "2026-11-02")
            row = result["journeys"]["ch:1:sjyid:test:1"][0]
            self.assertEqual(row["days"], "F0")
            self.assertEqual(row["vr"], [[0, 1, "E0"]])
            self.assertEqual(row["stops"], [["8500010", None, 480], ["8503000", 540, None]])
            self.assertEqual(stats["scopedServiceCalendar"], 1)
            packed, size = module.pack(result)
            self.assertEqual(len(packed["shards"]), 64)
            self.assertLess(size, 1500000)

    def test_negative_events_and_overnight_times(self):
        self.assertIsNone(module.minutes("-01933"))
        self.assertEqual(module.minutes(" 02512"), 1512)
        with self.assertRaises(ValueError):
            module.minutes(" 02599")

    def test_ambiguous_internal_stop_boundary(self):
        self.assertIsNone(module.boundary(["A", "B", "B", "C"], "B", True))
        self.assertEqual(module.boundary(["A", "B", "A"], "A", True), 0)
        self.assertEqual(module.boundary(["A", "B", "A"], "A", False), 2)


if __name__ == "__main__":
    unittest.main()
