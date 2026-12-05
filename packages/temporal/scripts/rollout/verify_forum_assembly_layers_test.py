import gzip
import hashlib
import io
import tarfile
import unittest
from unittest.mock import patch

from verify_forum_assembly_layers import COPY_FORUM, IGNORED_CONTENT, layer_entries

README = "opt/storm-forum/README.md"
HISTORY = "opt/storm-forum/assets/history/example.json"


def read_layer(items, *, corrupt_diff_id=False):
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as archive:
        for path, body, mode in items:
            member = tarfile.TarInfo(path)
            member.mode = mode
            member.size = len(body)
            archive.addfile(member, io.BytesIO(body))
    raw = buffer.getvalue()
    compressed = gzip.compress(raw)
    descriptor = {
        "size": len(compressed),
        "digest": f"sha256:{hashlib.sha256(compressed).hexdigest()}",
        "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
    }
    expected = hashlib.sha256(raw if not corrupt_diff_id else b"other").hexdigest()
    with patch("verify_forum_assembly_layers.subprocess.run") as command:
        command.side_effect = lambda *args, **kwargs: kwargs["stdout"].write(compressed)
        return layer_entries("example.invalid/forum", descriptor, f"sha256:{expected}", IGNORED_CONTENT[COPY_FORUM])


class ForumLayerTest(unittest.TestCase):
    def test_compares_history_contents_and_ignores_documentation_contents(self):
        before = read_layer([(README, b"one", 0o644), (HISTORY, b"{}", 0o644)])
        self.assertEqual(before, read_layer([(README, b"two", 0o644), (HISTORY, b"{}", 0o644)]))
        self.assertNotEqual(before, read_layer([(README, b"two", 0o644), (HISTORY, b"[]", 0o644)]))
        self.assertNotEqual(before, read_layer([(README, b"two", 0o755), (HISTORY, b"{}", 0o644)]))

    def test_rejects_layer_that_does_not_match_the_image_config(self):
        with self.assertRaisesRegex(ValueError, "reviewed image config"):
            read_layer([(HISTORY, b"{}", 0o644)], corrupt_diff_id=True)

    def test_rejects_duplicate_members_and_ambiguous_paths(self):
        with self.assertRaisesRegex(ValueError, "unexpected tar entries"):
            read_layer([(HISTORY, b"{}", 0o644), (HISTORY, b"[]", 0o644)])
        with self.assertRaisesRegex(ValueError, "unexpected tar entries"):
            read_layer([("opt/storm-forum/assets/../runtime/assemble.php", b"", 0o644)])


if __name__ == "__main__":
    unittest.main()
