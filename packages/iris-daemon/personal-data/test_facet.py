"""Unit tests for the Facet personal-data CLI recurrence & scheduling logic."""

from __future__ import annotations

import contextlib
import datetime as dt
import importlib.machinery
import importlib.util
import io
import os
import sys
import unittest
from typing import Any
from unittest import mock

_DIR = os.path.dirname(os.path.realpath(__file__))
_FACET_PATH = os.path.join(_DIR, "facet")


def _load_facet() -> Any:
    loader = importlib.machinery.SourceFileLoader("facet_cli", _FACET_PATH)
    spec = importlib.util.spec_from_loader("facet_cli", loader)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"failed to load facet module from {_FACET_PATH}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


facet = _load_facet()


def _assert_dies(
    case: unittest.TestCase,
    fn: Any,
    *args: Any,
    msg_contains: str = "",
    **kwargs: Any,
) -> None:
    err = io.StringIO()
    with contextlib.redirect_stderr(err), case.assertRaises(SystemExit) as ctx:
        fn(*args, **kwargs)
    case.assertEqual(ctx.exception.code, 2)
    if msg_contains:
        case.assertIn(msg_contains, err.getvalue().lower())


class ParseRepeatTests(unittest.TestCase):
    def test_simple_frequencies(self) -> None:
        cases = [
            ("daily", ("FREQ=DAILY", "Scheduled")),
            ("DAILY", ("FREQ=DAILY", "Scheduled")),
            ("every day", ("FREQ=DAILY", "Scheduled")),
            ("every 1 day", ("FREQ=DAILY", "Scheduled")),
            ("every 1 days", ("FREQ=DAILY", "Scheduled")),
            ("weekly", ("FREQ=WEEKLY", "Scheduled")),
            ("every week", ("FREQ=WEEKLY", "Scheduled")),
            ("every 1 week", ("FREQ=WEEKLY", "Scheduled")),
            ("monthly", ("FREQ=MONTHLY", "Scheduled")),
            ("every month", ("FREQ=MONTHLY", "Scheduled")),
            ("yearly", ("FREQ=YEARLY", "Scheduled")),
            ("annually", ("FREQ=YEARLY", "Scheduled")),
            ("every year", ("FREQ=YEARLY", "Scheduled")),
        ]
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(facet.parse_repeat(raw), expected)

    def test_intervals_and_completion_basis(self) -> None:
        cases = [
            ("every! day", ("FREQ=DAILY", "Completion")),
            ("every! 1 day", ("FREQ=DAILY", "Completion")),
            ("every! 2 days", ("FREQ=DAILY;INTERVAL=2", "Completion")),
            ("every! 3 weeks", ("FREQ=WEEKLY;INTERVAL=3", "Completion")),
            ("every! 2 months", ("FREQ=MONTHLY;INTERVAL=2", "Completion")),
            ("every! 2 years", ("FREQ=YEARLY;INTERVAL=2", "Completion")),
            ("every 2 days", ("FREQ=DAILY;INTERVAL=2", "Scheduled")),
            ("every 3 weeks", ("FREQ=WEEKLY;INTERVAL=3", "Scheduled")),
            ("every 2 months", ("FREQ=MONTHLY;INTERVAL=2", "Scheduled")),
            ("every 2 years", ("FREQ=YEARLY;INTERVAL=2", "Scheduled")),
            ("every other day", ("FREQ=DAILY;INTERVAL=2", "Scheduled")),
            ("every! other week", ("FREQ=WEEKLY;INTERVAL=2", "Completion")),
            ("  EVERY!   2   DAYS  ", ("FREQ=DAILY;INTERVAL=2", "Completion")),
        ]
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(facet.parse_repeat(raw), expected)

    def test_weekdays_and_day_lists(self) -> None:
        cases = [
            ("every weekday", ("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "Scheduled")),
            ("every weekdays", ("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "Scheduled")),
            ("every! weekday", ("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "Completion")),
            ("every weekend", ("FREQ=WEEKLY;BYDAY=SA,SU", "Scheduled")),
            ("every mon, wed, fri", ("FREQ=WEEKLY;BYDAY=MO,WE,FR", "Scheduled")),
            ("every monday, thursday", ("FREQ=WEEKLY;BYDAY=MO,TH", "Scheduled")),
            ("every tuesday", ("FREQ=WEEKLY;BYDAY=TU", "Scheduled")),
            ("every tues, thurs", ("FREQ=WEEKLY;BYDAY=TU,TH", "Scheduled")),
            ("every mon, wed, and fri", ("FREQ=WEEKLY;BYDAY=MO,WE,FR", "Scheduled")),
            ("every tue and thu", ("FREQ=WEEKLY;BYDAY=TU,TH", "Scheduled")),
            ("every! mon, wed, fri", ("FREQ=WEEKLY;BYDAY=MO,WE,FR", "Completion")),
            ("every! tuesday", ("FREQ=WEEKLY;BYDAY=TU", "Completion")),
            ("every mon, mon, wed", ("FREQ=WEEKLY;BYDAY=MO,WE", "Scheduled")),
        ]
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertEqual(facet.parse_repeat(raw), expected)

    def test_raw_rrules_and_basis_override(self) -> None:
        self.assertEqual(facet.parse_repeat("FREQ=DAILY"), ("FREQ=DAILY", "Scheduled"))
        self.assertEqual(
            facet.parse_repeat("RRULE:FREQ=DAILY;INTERVAL=2"),
            ("FREQ=DAILY;INTERVAL=2", "Scheduled"),
        )
        self.assertEqual(
            facet.parse_repeat("rrule:freq=weekly;byday=mo,we,fr"),
            ("FREQ=WEEKLY;BYDAY=MO,WE,FR", "Scheduled"),
        )
        self.assertEqual(
            facet.parse_repeat("FREQ=MONTHLY;BYMONTHDAY=1"),
            ("FREQ=MONTHLY;BYMONTHDAY=1", "Scheduled"),
        )
        self.assertEqual(
            facet.parse_repeat("FREQ=MONTHLY;BYDAY=-1FR"),
            ("FREQ=MONTHLY;BYDAY=-1FR", "Scheduled"),
        )
        self.assertEqual(
            facet.parse_repeat("FREQ=DAILY;INTERVAL=2", basis="completion"),
            ("FREQ=DAILY;INTERVAL=2", "Completion"),
        )
        self.assertEqual(
            facet.parse_repeat("every! 2 days", basis="scheduled"),
            ("FREQ=DAILY;INTERVAL=2", "Scheduled"),
        )
        self.assertEqual(
            facet.parse_repeat("daily", basis="Completion"),
            ("FREQ=DAILY", "Completion"),
        )

    def test_clear_keywords(self) -> None:
        self.assertEqual(facet.parse_repeat("none"), (None, None))
        self.assertEqual(facet.parse_repeat("clear"), (None, None))
        self.assertEqual(facet.parse_repeat("  NONE "), (None, None))
        _assert_dies(self, facet.parse_repeat, "none", basis="completion", msg_contains="cannot combine")

    def test_invalid_inputs(self) -> None:
        bad_inputs = [
            "",
            "   ",
            "sometimes",
            "every",
            "every!",
            "every 0 days",
            "every -2 days",
            "every days",
            "every mon, bogus",
            "every mon,",
            "every and mon",
            "every mon, , wed",
            "FREQ=HOURLY",
            "RRULE:INTERVAL=2",
            "FREQ=DAILY;INTERVAL=0",
            "FREQ=DAILY;INTERVAL=abc",
            "FREQ=WEEKLY;BYDAY=XX",
            "FREQ=WEEKLY;BYDAY=0MO",
            "FREQ=MONTHLY;BYMONTHDAY=0",
            "FREQ=MONTHLY;BYMONTHDAY=32",
            "FREQ=DAILY;BADTOKEN",
            "RRULE:",
        ]
        for raw in bad_inputs:
            with self.subTest(raw=raw):
                _assert_dies(self, facet.parse_repeat, raw)
        _assert_dies(self, facet.parse_repeat, "daily", basis="invalid", msg_contains="--repeat-basis")


class ScheduleFieldsTests(unittest.TestCase):
    def test_add_repeat_without_due_anchors_to_today(self) -> None:
        # Saturday 2026-12-05 (same reference day as Facet capture.vectors.json)
        sat = dt.date(2026, 12, 5)
        self.assertEqual(
            facet.schedule_fields(repeat="every week", is_edit=False, today=sat),
            {
                "recurrence_rule": "FREQ=WEEKLY",
                "recurrence_basis": "Scheduled",
                "due_date": "2026-12-05",
                "due_timezone": "America/Los_Angeles",
            },
        )
        self.assertEqual(
            facet.schedule_fields(repeat="every! 3 days", is_edit=False, today=sat),
            {
                "recurrence_rule": "FREQ=DAILY;INTERVAL=3",
                "recurrence_basis": "Completion",
                "due_date": "2026-12-05",
                "due_timezone": "America/Los_Angeles",
            },
        )
        self.assertEqual(
            facet.schedule_fields(repeat="every mon, wed", is_edit=False, today=sat),
            {
                "recurrence_rule": "FREQ=WEEKLY;BYDAY=MO,WE",
                "recurrence_basis": "Scheduled",
                "due_date": "2026-12-05",
                "due_timezone": "America/Los_Angeles",
            },
        )

    def test_due_with_inline_repeat(self) -> None:
        tue = dt.date(2026, 12, 29)
        self.assertEqual(
            facet.schedule_fields(due="every! 2 days", is_edit=False, today=tue),
            {
                "recurrence_rule": "FREQ=DAILY;INTERVAL=2",
                "recurrence_basis": "Completion",
                "due_date": "2026-12-29",
                "due_timezone": "America/Los_Angeles",
            },
        )
        # Weekday list in --due anchors to next matching weekday (Wed 2026-12-30 when today is Tue 2026-12-29)
        self.assertEqual(
            facet.schedule_fields(due="every mon, wed, fri", is_edit=False, today=tue),
            {
                "recurrence_rule": "FREQ=WEEKLY;BYDAY=MO,WE,FR",
                "recurrence_basis": "Scheduled",
                "due_date": "2026-12-30",
                "due_timezone": "America/Los_Angeles",
            },
        )
        # Today matches when today is Monday
        mon = dt.date(2026, 12, 28)
        self.assertEqual(
            facet.schedule_fields(due="every mon, wed, fri", is_edit=False, today=mon)["due_date"],
            "2026-12-28",
        )
        # Weekend -> weekday anchors to Monday
        sat = dt.date(2026, 12, 5)
        self.assertEqual(
            facet.schedule_fields(due="every weekday", is_edit=False, today=sat)["due_date"],
            "2026-12-07",
        )
        # Explicit date + inline recurrence
        self.assertEqual(
            facet.schedule_fields(due="2026-12-30 every! 2 days", is_edit=False, today=tue),
            {
                "recurrence_rule": "FREQ=DAILY;INTERVAL=2",
                "recurrence_basis": "Completion",
                "due_date": "2026-12-30",
                "due_timezone": "America/Los_Angeles",
            },
        )
        # Explicit --due + separate --repeat
        self.assertEqual(
            facet.schedule_fields(due="tomorrow", repeat="every! 2 days", is_edit=False, today=tue),
            {
                "recurrence_rule": "FREQ=DAILY;INTERVAL=2",
                "recurrence_basis": "Completion",
                "due_date": "2026-12-30",
                "due_timezone": "America/Los_Angeles",
            },
        )
        # Inline recurrence with time
        timed = facet.schedule_fields(due="every day at 9am", is_edit=False, today=tue)
        self.assertEqual(timed["due_date"], "2026-12-29")
        self.assertEqual(timed["recurrence_rule"], "FREQ=DAILY")
        self.assertEqual(timed["recurrence_basis"], "Scheduled")
        self.assertIsNotNone(timed.get("due_datetime"))

    def test_edit_and_clear_behavior(self) -> None:
        tue = dt.date(2026, 12, 29)
        # Edit --repeat alone does not overwrite due_date
        self.assertEqual(
            facet.schedule_fields(repeat="every! 3 weeks", is_edit=True, today=tue),
            {"recurrence_rule": "FREQ=WEEKLY;INTERVAL=3", "recurrence_basis": "Completion"},
        )
        # Edit --repeat none clears recurrence_rule (omits recurrence_basis since server schema is non-nullable)
        self.assertEqual(
            facet.schedule_fields(repeat="none", is_edit=True, today=tue),
            {"recurrence_rule": None},
        )
        self.assertEqual(
            facet.schedule_fields(repeat="clear", is_edit=True, today=tue),
            {"recurrence_rule": None},
        )
        # Edit --repeat-basis alone switches basis on existing recurring task
        self.assertEqual(
            facet.schedule_fields(repeat_basis="completion", is_edit=True, today=tue),
            {"recurrence_basis": "Completion"},
        )
        # Edit date-only --due drops previous due_datetime
        self.assertEqual(
            facet.schedule_fields(due="2026-12-30", is_edit=True, today=tue),
            {
                "due_date": "2026-12-30",
                "due_timezone": "America/Los_Angeles",
                "due_datetime": None,
            },
        )

    def test_conflict_and_add_errors(self) -> None:
        tue = dt.date(2026, 12, 29)
        _assert_dies(
            self,
            facet.schedule_fields,
            due="every! 2 days",
            repeat="daily",
            is_edit=False,
            today=tue,
            msg_contains="not both",
        )
        _assert_dies(
            self,
            facet.schedule_fields,
            repeat="none",
            is_edit=False,
            today=tue,
            msg_contains="only valid with edit",
        )
        _assert_dies(
            self,
            facet.schedule_fields,
            repeat_basis="completion",
            is_edit=False,
            today=tue,
            msg_contains="requires --repeat",
        )


class CliIntegrationTests(unittest.TestCase):
    def test_cli_add_edit_show(self) -> None:
        calls: list[tuple[str, str, Any, Any]] = []
        task_id = "11111111-2222-3333-4444-555555555555"
        show_task: dict[str, Any] = {
            "id": task_id,
            "title": "StrongLifts",
            "due_date": "2026-12-29",
            "is_recurring": True,
            "recurrence_rule": "FREQ=DAILY;INTERVAL=2",
            "recurrence_basis": "Completion",
            "project_id": "proj-1",
        }

        def fake_api(method: str, path: str, params: Any = None, body: Any = None) -> Any:
            calls.append((method, path, params, body))
            if method == "POST" and path == "/tasks":
                return {
                    "id": task_id,
                    "title": body["title"],
                    "due_date": body.get("due_date"),
                    "is_recurring": bool(body.get("recurrence_rule")),
                    "recurrence_rule": body.get("recurrence_rule"),
                    "recurrence_basis": body.get("recurrence_basis"),
                    "project_id": "proj-1",
                }
            if method == "PATCH":
                return {
                    "id": task_id,
                    "title": "StrongLifts",
                    "due_date": "2026-12-29",
                    "is_recurring": bool(body.get("recurrence_rule")),
                    "recurrence_rule": body.get("recurrence_rule"),
                    "recurrence_basis": body.get("recurrence_basis"),
                    "project_id": "proj-1",
                }
            if method == "GET" and path.endswith("/comments"):
                return []
            if method == "GET" and path.startswith("/tasks/"):
                return dict(show_task)
            return {"projects": [{"id": "proj-1", "name": "Fitness", "is_archived": False}]}

        def run_cli(argv: list[str]) -> str:
            out = io.StringIO()
            with mock.patch.object(sys, "argv", argv), contextlib.redirect_stdout(out):
                facet.main()
            return out.getvalue()

        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.object(facet, "api", side_effect=fake_api))
            stack.enter_context(mock.patch.object(facet, "proj_name", return_value="Fitness"))
            stack.enter_context(mock.patch.object(facet, "full_id", return_value=task_id))

            added = run_cli(["facet", "add", "StrongLifts", "--due", "every! 2 days"])
            self.assertIn("StrongLifts ↻", added)
            post_body = calls[-1][3]
            self.assertEqual(post_body["recurrence_rule"], "FREQ=DAILY;INTERVAL=2")
            self.assertEqual(post_body["recurrence_basis"], "Completion")
            self.assertTrue(post_body["due_date"])

            run_cli(["facet", "edit", "11111111", "--repeat", "every mon, wed", "--repeat-basis", "completion"])
            self.assertEqual(
                calls[-1][3],
                {"recurrence_rule": "FREQ=WEEKLY;BYDAY=MO,WE", "recurrence_basis": "Completion"},
            )

            run_cli(["facet", "edit", "11111111", "--repeat", "none"])
            self.assertEqual(calls[-1][3], {"recurrence_rule": None})

            shown = run_cli(["facet", "show", "11111111"])
            self.assertIn("recurrence_rule: FREQ=DAILY;INTERVAL=2", shown)
            self.assertIn("recurrence_basis: Completion", shown)

            show_task["recurrence_rule"] = None
            show_task["is_recurring"] = False
            shown_cleared = run_cli(["facet", "show", "11111111"])
            self.assertNotIn("recurrence_rule:", shown_cleared)
            self.assertNotIn("recurrence_basis:", shown_cleared)


if __name__ == "__main__":
    unittest.main()
