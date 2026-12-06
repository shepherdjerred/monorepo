import tempfile
import unittest
from pathlib import Path

from high_res_art import digest, raster_entries
from PIL import Image


class HighResolutionRasterTest(unittest.TestCase):
    def test_new_source_refreshes_both_sizes_and_preserves_private_additions(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            native = root / "native"
            native.mkdir()
            source = native / "art.png"
            Image.new("RGBA", (20, 16), (190, 40, 0, 100)).save(source)
            first, second, changed = (root / name for name in ("first", "second", "changed"))
            original = root / "old"
            original.mkdir()
            extra = original / "custom.png"
            Image.new("RGB", (13, 15), (60, 220, 20)).save(extra)
            installed = {"assets": {"custom": {"path": extra.name, "width": 13, "height": 15, "sha256": digest(extra)}}}
            pack = {"assets": {"art": {"path": source.name}}}
            old, _ = raster_entries(native, original, first, installed, pack)
            repeat, report = raster_entries(native, first, second, {"assets": old}, pack)
            self.assertEqual(old, repeat)
            self.assertTrue(all(item["reused"] for item in report.values()))
            Image.new("RGBA", (20, 16), (0, 40, 190, 100)).save(source)
            new, report = raster_entries(native, second, changed, {"assets": repeat}, pack)
            self.assertFalse(report["art"]["reused"])
            self.assertTrue(report["custom"]["reused"])
            self.assertEqual(new["custom"], old["custom"])
            self.assertNotEqual(new["art"]["sha256"], old["art"]["sha256"])
            self.assertEqual(digest(source), new["art"]["standard"]["sha256"])
            for entry in [new["art"], new["art"]["standard"]]:
                with Image.open(changed / entry["path"]) as image:
                    self.assertGreater(image.getpixel((3, 3))[2], 185)
