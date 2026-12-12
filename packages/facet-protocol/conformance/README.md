# Facet cross-platform conformance vectors

This directory is data-only and follows the same contract convention as
`packages/facet-protocol/presentation/`. It defines language-neutral behavioral
test vectors shared by the TypeScript server and web client, Apple Swift
(`TaskNotesKit`), and Windows C# (`TaskNotes.Windows.*`) so every platform
evaluates capture, saved filters, recurrence/civil-day math, and workspace
views identically.

## Files

- `conformance.schema.json` — Strict JSON Schema (draft 2020-12) validating all
  four vector files at the root (`oneOf`) and via named `$defs`
  (`captureVectors`, `filterVectors`, `recurrenceVectors`, `viewVectors`).
- `capture.vectors.json` — Natural-language quick-capture vectors covering
  relative dates, wall-clock times, range-scoped `literal_spans` opt-outs,
  `Scheduled` vs `Completion` (`every!`) recurrences, weekday lists without
  trailing word capture, `{deadline}` syntax, priority precedence, extraction
  order (`#project` before date words), `#Project/Section`, `@`/`%` labels,
  unresolved project fallback (never implicitly creating projects), and new
  label creation.
- `filters.vectors.json` — Todoist-style boolean filter DSL vectors covering
  operator precedence (`! > & > |`, parentheses), uppercase `AND`/`OR`/`NOT`,
  implicit `&` before `#`/`@`/`/`, all date and deadline keywords, priority,
  `recurring`, `completed`, `#project`/`@label`/`/section`, exclusion of
  subtasks and archived projects/deleted sections, empty queries, and
  invalid-syntax rejections (including retired legacy JSON filter payloads).
- `recurrence.vectors.json` — `effective_civil_day` vectors proving
  `due_datetime` converted to `viewerTimeZone` wins over `due_date`, plus
  RRULE stepping vectors (`Scheduled` vs `Completion`, overdue catch-up,
  US DST spring-forward and fall-back transitions, `DAILY+BYDAY`,
  `WEEKLY+BYDAY+INTERVAL`, `MONTHLY` multi-value `BYMONTHDAY` and ordinal
  `BYDAY`, Jan 31 clamping, `YEARLY`, `UNTIL` date-only vs timestamp, `COUNT`
  decrement to completion, and `DTSTART;VALUE=DATE:`).
- `views.vectors.json` — Fixture workspace and expected ordered groups/task IDs
  for `today`, `inbox`, `upcoming` (`offset: 0`), `project` (section/priority
  grouping and manual/priority sorting), `label`, `filter`, `completed`
  (top-level including archived project history, sorted `completed_at DESC`),
  and `board` (project section board and global priority board).
