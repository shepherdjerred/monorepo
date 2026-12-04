import importlib.util
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("swiftlint_producer", pathlib.Path(__file__).with_name("producer.py"))
assert spec is not None and spec.loader is not None
producer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(producer)


class RuntimeDependenciesTest(unittest.TestCase):
    def test_checks_binary_and_every_library_with_private_search_path(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "lib").mkdir()
            (root / "lib/liba.so").touch()
            (root / "lib/libb.so").touch()
            success = subprocess.CompletedProcess([], 0, stdout="libc.so => /lib/libc.so\n", stderr="")
            with patch.object(producer.subprocess, "run", return_value=success) as run:
                producer.verify_runtime_dependencies(root)
            self.assertEqual(
                [call.args[0][1] for call in run.call_args_list],
                [str(root / "bin/swiftlint"), str(root / "lib/liba.so"), str(root / "lib/libb.so")],
            )
            self.assertTrue(
                all(call.kwargs["env"]["LD_LIBRARY_PATH"] == str(root / "lib") for call in run.call_args_list)
            )

    def test_rejects_unresolved_dependencies_and_failed_ldd(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "lib").mkdir()
            (root / "lib/liba.so").touch()
            for output, status in [("libswiftObservation.so => not found\n", 0), ("loader failed", 1)]:
                success = subprocess.CompletedProcess([], 0, stdout="", stderr="")
                result = subprocess.CompletedProcess([], status, stdout=output, stderr="")
                with (
                    self.subTest(output=output),
                    patch.object(producer.subprocess, "run", side_effect=[success, result]),
                    self.assertRaisesRegex(SystemExit, "runtime dependencies are incomplete"),
                ):
                    producer.verify_runtime_dependencies(root)

    def test_rejects_empty_runtime(self) -> None:
        with tempfile.TemporaryDirectory() as directory, self.assertRaisesRegex(SystemExit, "no shared libraries"):
            producer.verify_runtime_dependencies(pathlib.Path(directory))


if __name__ == "__main__":
    unittest.main()
