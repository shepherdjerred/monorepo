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
TestRecord = tuple[str, str, str, float, str | None]


def _split_test_id(test_id: str) -> tuple[str, str]:
    if "." in test_id:
        classname, name = test_id.rsplit(".", 1)
        return classname, name
    return "", test_id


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

    def _record(
        self, test: unittest.TestCase, status: str, detail: str | None
    ) -> None:
        classname, name = _split_test_id(test.id())
        self.records.append(
            (classname, name, status, self._elapsed(test), detail)
        )

    def addSuccess(self, test: unittest.TestCase) -> None:
        super().addSuccess(test)
        self._record(test, "passed", None)

    def addFailure(self, test: unittest.TestCase, err: ExcInfo) -> None:
        super().addFailure(test, err)
        self._record(test, "failed", _format_exc_info(err))

    def addError(self, test: unittest.TestCase, err: ExcInfo) -> None:
        super().addError(test, err)
        self._record(test, "failed", _format_exc_info(err))

    def addSkip(self, test: unittest.TestCase, reason: str) -> None:
        super().addSkip(test, reason)
        self._record(test, "skipped", reason)

    def addExpectedFailure(self, test: unittest.TestCase, err: ExcInfo) -> None:
        super().addExpectedFailure(test, err)
        self._record(test, "passed", None)

    def addUnexpectedSuccess(self, test: unittest.TestCase) -> None:
        super().addUnexpectedSuccess(test)
        self._record(test, "failed", "unexpected success")

    def addSubTest(
        self,
        test: unittest.TestCase,
        subtest: unittest.TestCase,
        err: ExcInfo | None,
    ) -> None:
        super().addSubTest(test, subtest, err)
        if err is None:
            return
        parent_id = test.id()
        classname, base_name = _split_test_id(parent_id)
        sub_id = subtest.id()
        suffix = sub_id.removeprefix(parent_id).strip()
        name = f"{base_name} {suffix}" if suffix else base_name
        self.records.append(
            (classname, name, "failed", self._elapsed(test), _format_exc_info(err))
        )


def write_junit(path: str, suite_name: str, records: list[TestRecord]) -> None:
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    failures = sum(1 for _, _, status, _, _ in records if status == "failed")
    skipped = sum(1 for _, _, status, _, _ in records if status == "skipped")
    total_time = sum(elapsed for _, _, _, elapsed, _ in records)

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
    for raw_classname, name, status, elapsed, detail in records:
        classname = raw_classname or suite_name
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
            summary = next(
                (
                    line.strip()
                    for line in reversed((detail or "").splitlines())
                    if line.strip()
                ),
                "unittest failure",
            )
            fail = ET.SubElement(
                tc,
                "failure",
                {"message": summary[:500]},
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
