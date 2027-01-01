"""Shared helpers for Iris's personal-data CLIs (msgs, cal, mail, contacts, facet).

Python 3.9 stdlib only (runs under /usr/bin/python3). Protected reads go through
~/.iris/app/AppleData.app, which holds Full Disk Access. Writes go through
Calendar/Messages scripting (JXA/AppleScript).
"""

from __future__ import annotations

import atexit
import contextlib
import datetime as _dt
import functools
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from collections.abc import Callable
from typing import Any, NoReturn, overload

HOME = os.path.expanduser("~")
APPLE_EPOCH = 978307200  # 2001-01-01 UTC, used by Calendar/Messages/Contacts

# ---------- time ----------


def now() -> _dt.datetime:
    return _dt.datetime.now().astimezone()


@overload
def from_apple(sec: None) -> None: ...
@overload
def from_apple(sec: float | int) -> _dt.datetime: ...
def from_apple(sec: float | int | None) -> _dt.datetime | None:
    """Apple-epoch seconds (or nanoseconds) -> aware local datetime."""
    if sec is None:
        return None
    val = float(sec)
    if val > 1e12:  # Messages stores nanoseconds
        val = val / 1e9
    return _dt.datetime.fromtimestamp(val + APPLE_EPOCH).astimezone()


def to_apple(dt_val: _dt.datetime) -> float:
    return dt_val.timestamp() - APPLE_EPOCH


@overload
def from_unix(sec: None) -> None: ...
@overload
def from_unix(sec: float | int) -> _dt.datetime: ...
def from_unix(sec: float | int | None) -> _dt.datetime | None:
    return None if sec is None else _dt.datetime.fromtimestamp(float(sec)).astimezone()


_REL = re.compile(r"^(\d+)\s*([mhdw])$")


def parse_when(spec: str, end_of_day: bool = False) -> _dt.datetime:
    """Accepts '2d' / '3h' / '1w' (relative, in the past), 'today', 'tomorrow',
    'YYYY-MM-DD', 'YYYY-MM-DD HH:MM', 'YYYY-MM-DDTHH:MM'. Returns aware local datetime.
    """
    s = spec.strip().lower()
    n = now()
    m = _REL.match(s)
    if m:
        k = int(m.group(1))
        unit = {"m": "minutes", "h": "hours", "d": "days", "w": "weeks"}[m.group(2)]
        return n - _dt.timedelta(**{unit: k})
    if s in ("now",):
        return n
    if s in ("today", "tomorrow", "yesterday"):
        d = n.date() + _dt.timedelta(days={"today": 0, "tomorrow": 1, "yesterday": -1}[s])
        t = _dt.time(23, 59, 59) if end_of_day else _dt.time(0, 0)
        return _dt.datetime.combine(d, t).astimezone()
    s = s.replace("t", " ", 1) if re.match(r"^\d{4}-\d\d-\d\dt", s) else s
    parsed_dt = _parse_datetime_formats(s)
    if parsed_dt is not None:
        return parsed_dt
    try:
        parsed = _dt.datetime.strptime(s, "%Y-%m-%d").astimezone()
    except ValueError:
        die(f"can't parse date/time {spec!r} (use YYYY-MM-DD [HH:MM], today, tomorrow, or 3d/12h/1w)")
    if end_of_day:
        parsed = parsed.replace(hour=23, minute=59, second=59)
    return parsed


def _try_strptime(s: str, fmt: str) -> _dt.datetime | None:
    try:
        return _dt.datetime.strptime(s, fmt).astimezone()
    except ValueError:
        return None


def _parse_datetime_formats(s: str) -> _dt.datetime | None:
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %I:%M%p", "%Y-%m-%d %I%p"):
        result = _try_strptime(s, fmt)
        if result is not None:
            return result
    return None


def fmt_dt(dt_val: _dt.datetime | None, with_date: bool = True) -> str:
    if dt_val is None:
        return "?"
    if not with_date:
        return dt_val.strftime("%-I:%M %p")
    return dt_val.strftime("%a %b %-d %Y %-I:%M %p")


# ---------- io ----------


def die(msg: str, code: int = 2) -> NoReturn:
    sys.stderr.write(f"error: {msg}\n")
    sys.exit(code)


def emit(rows: Any, as_json: bool, fmt: Callable[[Any], str] | None) -> None:
    """rows: list of dicts (or single dict with as_json=True). fmt: callable(row)->str for human output."""
    if as_json:
        print(json.dumps(rows, indent=2, default=str, ensure_ascii=False))
        return
    if not rows:
        print("(none)")
        return
    if fmt is None:
        print(json.dumps(rows, indent=2, default=str, ensure_ascii=False))
        return
    for r in rows:
        print(fmt(r))


_HELPER_ENV = "IRIS_APPLE_DATA"
_SNAPSHOTS: list[str] = []


def _unlink_snapshot(snap: str) -> None:
    for suffix in ("", "-wal", "-shm"):
        with contextlib.suppress(OSError):
            os.unlink(snap + suffix)


def _cleanup_snapshots() -> None:
    while _SNAPSHOTS:
        _unlink_snapshot(_SNAPSHOTS.pop())


atexit.register(_cleanup_snapshots)


def apple_data_path() -> str:
    override = os.environ.get(_HELPER_ENV)
    if override:
        return override
    return os.path.join(HOME, ".iris", "app", "AppleData.app", "Contents", "MacOS", "apple-data")


def _helper(args: list[str]) -> subprocess.CompletedProcess[bytes]:
    helper = apple_data_path()
    if not os.path.isfile(helper) or not os.access(helper, os.X_OK):
        die(f"AppleData.app helper missing at {helper}")
    try:
        return subprocess.run([helper, *args], capture_output=True, timeout=180, check=False)
    except subprocess.TimeoutExpired:
        die("AppleData.app helper timed out after 180s")


def _helper_error(proc: subprocess.CompletedProcess[bytes]) -> str:
    err = proc.stderr.decode("utf-8", "replace").strip()
    return err or f"AppleData.app helper failed ({proc.returncode})"


def _missing(err: str) -> bool:
    return err.startswith(("not found:", "not a directory:"))


def list_dir(path: str) -> list[str]:
    """Real paths under an allowlisted directory. Missing directories are empty."""
    proc = _helper(["list", path])
    if proc.returncode != 0:
        err = _helper_error(proc)
        if _missing(err):
            return []
        die(err)
    if not proc.stdout:
        return []
    return [item.decode("utf-8", "replace") for item in proc.stdout.split(b"\0") if item]


def read_bytes(path: str) -> bytes:
    proc = _helper(["read", path])
    if proc.returncode != 0:
        die(_helper_error(proc))
    return proc.stdout


class ReadOnly:
    """sqlite connection whose snapshot file is removed on close. 3.9 forbids assigning Connection.close."""

    def __init__(self, con: sqlite3.Connection, snap: str) -> None:
        self._con = con
        self._snap = snap

    def execute(self, sql: str, parameters: Any = ()) -> sqlite3.Cursor:
        return self._con.execute(sql, parameters)

    def close(self) -> None:
        self._con.close()
        if self._snap in _SNAPSHOTS:
            _SNAPSHOTS.remove(self._snap)
        _unlink_snapshot(self._snap)


def ro(path: str) -> ReadOnly:
    """Open a private snapshot of a protected database. Does not stat that database.

    The snapshot is a WAL database. macOS sqlite 3.54 raises "unable to open
    database file" for mode=ro when the -wal file is absent, so the copy is
    opened read-write. Python still never opens the protected path.
    """
    proc = _helper(["snapshot", path])
    if proc.returncode != 0:
        die(_helper_error(proc))
    snap = proc.stdout.decode("utf-8", "replace").strip()
    if not snap:
        die(f"AppleData.app returned an empty snapshot for {path}")
    _SNAPSHOTS.append(snap)
    try:
        con = sqlite3.connect(snap, timeout=10)
    except sqlite3.OperationalError as e:
        die(f"can't open snapshot of {path} ({e})")
    con.row_factory = sqlite3.Row
    return ReadOnly(con, snap)


def osa_js(script: str, args: Any = None, timeout: int = 90) -> str:
    """Run a JXA script via stdin. args are passed as JSON in argv[0] (use run(argv))."""
    cmd = ["osascript", "-l", "JavaScript", "-"]
    if args is not None:
        cmd.append(json.dumps(args))
    try:
        p = subprocess.run(cmd, input=script, capture_output=True, text=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        die(f"osascript timed out after {timeout}s - a permission prompt is probably waiting on the Mac's screen")
    if p.returncode != 0:
        die(f"osascript failed: {p.stderr.strip() or p.stdout.strip()}")
    return p.stdout.strip()


def osa_as(script: str, *args: str, timeout: int = 90) -> str:
    """Run an AppleScript via stdin. Positional args are passed to `on run argv`."""
    cmd = ["osascript", "-l", "AppleScript", "-", *args]
    try:
        p = subprocess.run(cmd, input=script, capture_output=True, text=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        die(f"osascript timed out after {timeout}s - a permission prompt is probably waiting on the Mac's screen")
    if p.returncode != 0:
        die(f"osascript failed: {p.stderr.strip() or p.stdout.strip()}")
    return p.stdout.strip()


def ensure_app(name: str) -> None:
    r = subprocess.run(["pgrep", "-xq", name], check=False)
    if r.returncode != 0:
        subprocess.run(["open", "-ga", name], check=False)
        time.sleep(5)


# ---------- contacts ----------

AB_SOURCES = os.path.join(HOME, "Library/Application Support/AddressBook/Sources")


def norm_phone(s: str | None) -> str:
    d = re.sub(r"\D", "", s or "")
    return d[-10:] if len(d) >= 10 else d


def mask_handle(h: str | None) -> str:
    if not h:
        return "?"
    if "@" in h:
        user, _, dom = h.partition("@")
        return f"{user[:2]}…@{dom}"
    d = re.sub(r"\D", "", h)
    return f"…{d[-4:]}" if len(d) >= 4 else h


def contact_name(row: sqlite3.Row) -> str:
    first = str(row["ZFIRSTNAME"] or "")
    last = str(row["ZLASTNAME"] or "")
    n = f"{first} {last}".strip()
    return n or str(row["ZORGANIZATION"] or "") or str(row["ZNICKNAME"] or "")


def load_contacts() -> list[dict[str, Any]]:
    """Returns list of dicts {name, org, phones[], emails[], birthday, note, source}."""
    people: dict[tuple[str, tuple[str, ...], tuple[str, ...]], dict[str, Any]] = {}
    for path in list_dir(AB_SOURCES):
        if os.path.basename(path) != "AddressBook-v22.abcddb":
            continue
        con = ro(path)
        recs: dict[int, dict[str, Any]] = {}
        for r in con.execute(
            "SELECT Z_PK, ZFIRSTNAME, ZLASTNAME, ZORGANIZATION, ZNICKNAME, ZJOBTITLE, ZBIRTHDAY, ZNOTE "
            "FROM ZABCDRECORD WHERE ZFIRSTNAME IS NOT NULL OR ZLASTNAME IS NOT NULL OR ZORGANIZATION IS NOT NULL"
        ):
            name = contact_name(r)
            if not name:
                continue
            bday: _dt.date | None = None
            if r["ZBIRTHDAY"] is not None:
                try:
                    bday = (
                        _dt.datetime(2001, 1, 1, tzinfo=_dt.timezone.utc) + _dt.timedelta(seconds=float(r["ZBIRTHDAY"]))
                    ).date()
                except Exception:
                    bday = None
            recs[int(r["Z_PK"])] = {
                "name": name,
                "org": r["ZORGANIZATION"],
                "title": r["ZJOBTITLE"],
                "phones": [],
                "emails": [],
                "birthday": bday,
                "note": None,
            }
        for r in con.execute("SELECT ZOWNER, ZFULLNUMBER, ZLABEL FROM ZABCDPHONENUMBER"):
            owner = r["ZOWNER"]
            if owner in recs and r["ZFULLNUMBER"]:
                recs[owner]["phones"].append(str(r["ZFULLNUMBER"]))
        for r in con.execute("SELECT ZOWNER, ZADDRESS FROM ZABCDEMAILADDRESS"):
            owner = r["ZOWNER"]
            if owner in recs and r["ZADDRESS"]:
                recs[owner]["emails"].append(str(r["ZADDRESS"]))
        try:
            for r in con.execute("SELECT ZCONTACT, ZTEXT FROM ZABCDNOTE"):
                contact_id = r["ZCONTACT"]
                if contact_id in recs and r["ZTEXT"]:
                    recs[contact_id]["note"] = str(r["ZTEXT"])
        except sqlite3.OperationalError:
            pass
        con.close()
        for rec in recs.values():
            key = (
                str(rec["name"]).lower(),
                tuple(sorted(norm_phone(p) for p in rec["phones"])),
                tuple(sorted(str(e).lower() for e in rec["emails"])),
            )
            if key in people:
                continue
            people[key] = rec
    return list(people.values())


@functools.lru_cache(maxsize=1)
def _load_handle_map() -> dict[str, str]:
    handle_map: dict[str, str] = {}
    for p in load_contacts():
        for ph in p["phones"]:
            k = norm_phone(ph)
            if k:
                handle_map.setdefault(k, str(p["name"]))
        for em in p["emails"]:
            handle_map.setdefault(str(em).lower(), str(p["name"]))
    return handle_map


def handle_to_name(handle: str | None) -> str | None:
    """Phone/email handle -> contact name (or None)."""
    handle_map = _load_handle_map()
    if not handle:
        return None
    return handle_map.get(handle.lower()) or handle_map.get(norm_phone(handle))


def find_contacts(q: str) -> list[dict[str, Any]]:
    ql = q.lower().strip()
    qd = norm_phone(q) if re.search(r"\d{4,}", q) else None
    out: list[dict[str, Any]] = []
    for p in load_contacts():
        hay = " ".join([str(p["name"]), str(p["org"] or ""), " ".join(p["emails"])]).lower()
        if ql in hay or (qd and any(qd in norm_phone(ph) for ph in p["phones"])):
            out.append(p)
    return out
