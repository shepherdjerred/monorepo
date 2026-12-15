#!/usr/bin/env python3
"""Discover and run Python unittest suites and optionally emit JUnit XML.

Writes standard JUnit XML to `--junit <path>` or `CI_JUNIT_REPORT_PATH` when set,
using only the Python standard library.
"""

from __future__ import annotations

import argparse
import os
import sys
import time
import traceback
import unittest
import xml.etree.ElementTree as ET
from types import TracebackType
from typing import TYPE_CHECKING, Any

ExcInfo = (
    tuple[type[BaseException], BaseException, TracebackType]
    | tuple[None, None, None]
)
TestRecord = tuple[str, str, float, str | None]


def _format_exc_info(err: ExcInfo) -> str:
    if err[0] is None:
        return "unittest failure"
    return "".join(traceback.format_exception(err[0], err[1], err[2]))


if TYPE_CHECKING:
    _BaseTextTestResult = unittest.TextTestResult[Any]
else:
    _BaseTextTestResult = unittest.TextTestResult


class RecordingTestResult(_BaseTextTestResult):
    records: list[TestRecord]
    _started_at: dict[str, float]

    def __init__(
        self,
        stream: Any,
        descriptions: bool,
        verbosity: int,
        *,
        durations: int | None = None,
    ) -> None:
        super().__init__(stream, descriptions, verbosity, durations=durations)
        self.records = []
        self._started_at = {}

    def startTest(self, test: unittest.TestCase) -> None:
        self._started_at[test.id()] = time.monotonic()
        super().startTest(test)

    def _elapsed(self, test: unittest.TestCase) -> float:
        started = self._started_at.pop(test.id(), None)
        return 0.0 if started is None else max(0.0, time.monotonic() - started)

    def addSuccess(self, test: unittest.TestCase) -> None:
        super().addSuccess(test)
        self.records.append((test.id(), "passed", self._elapsed(test), None))

    def addFailure(self, test: unittest.TestCase, err: ExcInfo) -> None:
        super().addFailure(test, err)
        self.records.append(
            (test.id(), "failed", self._elapsed(test), _format_exc_info(err))
        )

    def addError(self, test: unittest.TestCase, err: ExcInfo) -> None:
        super().addError(test, err)
        self.records.append(
            (test.id(), "failed", self._elapsed(test), _format_exc_info(err))
        )

    def addSkip(self, test: unittest.TestCase, reason: str) -> None:
        super().addSkip(test, reason)
        self.records.append((test.id(), "skipped", self._elapsed(test), reason))

    def addExpectedFailure(self, test: unittest.TestCase, err: ExcInfo) -> None:
        super().addExpectedFailure(test, err)
        self.records.append((test.id(), "passed", self._elapsed(test), None))

    def addUnexpectedSuccess(self, test: unittest.TestCase) -> None:
        super().addUnexpectedSuccess(test)
        self.records.append(
            (test.id(), "failed", self._elapsed(test), "unexpected success")
        )


def write_junit(path: str, suite_name: str, records: list[TestRecord]) -> None:
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    failures = sum(1 for _, status, _, _ in records if status == "failed")
    skipped = sum(1 for _, status, _, _ in records if status == "skipped")
    total_time = sum(elapsed for _, _, elapsed, _ in records)

    root = ET.Element("testsuites")
    suite = ET.SubElement(
        root,
        "testsuite",
        {
            "name": suite_name,
            "tests": str(len(records)),
            "failures": str(failures),
            "skipped": str(skipped),
            "time": f"{total_time:.3f}",
        },
    )
    for test_id, status, elapsed, detail in records:
        if "." in test_id:
            classname, name = test_id.rsplit(".", 1)
        else:
            classname, name = suite_name, test_id
        tc = ET.SubElement(
            suite,
            "testcase",
            {
                "classname": classname,
                "name": name,
                "time": f"{elapsed:.3f}",
            },
        )
        if status == "failed":
            fail = ET.SubElement(
                tc,
                "failure",
                {"message": (detail or "unittest failure").splitlines()[-1][:500]},
            )
            fail.text = (detail or "")[:2000]
        elif status == "skipped":
            ET.SubElement(tc, "skipped", {"message": (detail or "")[:500]})

    tree = ET.ElementTree(root)
    tree.write(path, encoding="utf-8", xml_declaration=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("-s", "--start-directory", action="append", required=True)
    parser.add_argument("-p", "--pattern", default="test*.py")
    parser.add_argument("--junit", default=os.environ.get("CI_JUNIT_REPORT_PATH", ""))
    parser.add_argument("--suite-name", default="")
    args = parser.parse_args()

    loader = unittest.TestLoader()
    combined = unittest.TestSuite()
    for directory in args.start_directory:
        discovered = loader.discover(start_dir=directory, pattern=args.pattern)
        combined.addTests(discovered)

    runner = unittest.TextTestRunner(
        verbosity=2, resultclass=RecordingTestResult
    )
    result = runner.run(combined)
    junit_path = (args.junit or "").strip()
    if junit_path:
        if not isinstance(result, RecordingTestResult):
            raise TypeError(
                f"Expected RecordingTestResult, got {type(result).__name__}"
            )
        suite_name = args.suite_name or ",".join(args.start_directory)
        write_junit(junit_path, suite_name, result.records)

    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
