import unittest
from pathlib import Path, PurePosixPath


class OwnedRootsTest(unittest.TestCase):
    def test_bot_models_are_outside_mirrored_roots(self):
        roots_file = Path(__file__).with_name("owned.roots")
        roots = [
            PurePosixPath(line.strip())
            for line in roots_file.read_text().splitlines()
            if line.strip() and not line.lstrip().startswith("#")
        ]
        models = PurePosixPath("plugins/TheStorm/rwfbots/learning")
        self.assertTrue(all(root != models and root not in models.parents for root in roots))
        self.assertIn(PurePosixPath("plugins/TheStorm/sndbots/personalities"), roots)


if __name__ == "__main__":
    unittest.main()
