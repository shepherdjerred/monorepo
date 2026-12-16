#!/usr/bin/env python3
"""Zero-token pre-check for Hermes proactive-heartbeat cron.

Runs the read-only CLIs in ~/.hermes/bin and prints a canonical digest to stdout.
Hermes cron --monitor-script hashes stdout and only invokes the LLM when this
digest changes. Quiet ticks cost $0.00.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import pathlib
import subprocess
import sys
from typing import Any
from zoneinfo import ZoneInfo

TZ = ZoneInfo("America/Los_Angeles")
HOME = pathlib.Path.home()
BIN = HOME / ".hermes" / "bin"
STATE_FILE = HOME / ".hermes" / "heartbeat-monitor-last.txt"
AUTH_FILE = HOME / ".hermes" / "auth.json"


def run_cli(*args: str) -> str:
    cmd = [str(BIN / args[0]), *args[1:]]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15, check=False)
        if proc.returncode != 0:
            last_line = proc.stderr.strip().splitlines()[-1] if proc.stderr.strip() else "unknown"
            return f"ERR({proc.returncode}): {last_line}"
        return proc.stdout.strip()
    except Exception as exc:
        return f"EXC: {exc}"


def skip_chat_patterns() -> list[str]:
    """Return substrings identifying Hermes's own chat so heartbeats ignore it."""
    patterns: list[str] = []
    env_patterns = os.environ.get("HERMES_SKIP_CHAT_PATTERNS", "")
    for item in env_patterns.split(","):
        cleaned = item.strip()
        if cleaned:
            patterns.append(cleaned)
    try:
        auth = json.loads(AUTH_FILE.read_text(encoding="utf-8"))
        photon_users = auth.get("credential_pool", {}).get("photon_user", [])
        if isinstance(photon_users, list):
            for entry in photon_users:
                if not isinstance(entry, dict):
                    continue
                assigned = str(entry.get("assigned_phone_number") or "")
                digits = "".join(ch for ch in assigned if ch.isdigit())
                if len(digits) >= 4:
                    patterns.append(digits[-4:])
    except Exception:
        pass
    return patterns


def newest_schedule_digest() -> str:
    git_dir = HOME / "git"
    if not git_dir.exists():
        return ""
    candidates = sorted(
        (p for p in git_dir.glob("*-workspace") if (p / "SCHEDULE.md").is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not candidates:
        return ""
    ws = candidates[0]
    proj_dir = ws / "projects"
    projects = sorted(p.name for p in proj_dir.iterdir()) if proj_dir.is_dir() else []
    today = dt.datetime.now(TZ).date().isoformat()
    sched = (ws / "SCHEDULE.md").read_text(errors="replace").strip()
    return json.dumps({"date": today, "workspace": ws.name, "projects": projects, "schedule": sched}, sort_keys=True)


def should_skip_message(msg: dict[str, Any], patterns: list[str]) -> bool:
    chat_haystack = " ".join(
        str(msg.get(field) or "") for field in ("chat_id", "chat", "from", "sender")
    )
    if "hermes" in chat_haystack.lower():
        return True
    return any(pat in chat_haystack for pat in patterns)


def main() -> int:
    now = dt.datetime.now(TZ)
    # Guard 08:30-22:00 Pacific window: before 08:30 or >= 22:00, replay previous
    # digest so monitor_script sees zero change and skips the LLM at $0.00.
    minutes = now.hour * 60 + now.minute
    if minutes < 8 * 60 + 30 or minutes >= 22 * 60:
        if STATE_FILE.exists():
            sys.stdout.write(STATE_FILE.read_text(encoding="utf-8"))
        return 0

    skip_patterns = skip_chat_patterns()

    msgs_raw = run_cli("msgs", "--json", "recent", "--since", "24h", "-n", "40")
    msgs: Any
    try:
        parsed_msgs = json.loads(msgs_raw)
        if isinstance(parsed_msgs, list):
            msgs = [
                {k: m.get(k) for k in ("id", "chat_id", "date", "time", "from_me", "from", "sender", "text") if k in m}
                for m in parsed_msgs
                if isinstance(m, dict) and not should_skip_message(m, skip_patterns)
            ]
        else:
            msgs = parsed_msgs
    except Exception:
        msgs = msgs_raw

    mail_raw = run_cli("mail", "--json", "recent", "--unread", "-n", "20")
    mail: Any
    try:
        parsed_mail = json.loads(mail_raw)
        if isinstance(parsed_mail, list):
            mail = [
                {k: m.get(k) for k in ("id", "date", "from", "sender", "subject") if k in m}
                for m in parsed_mail
                if isinstance(m, dict)
            ]
        else:
            mail = parsed_mail
    except Exception:
        mail = mail_raw

    cal_raw = run_cli("cal", "--json", "list", "--days", "1")
    cal: Any
    try:
        cal = json.loads(cal_raw)
    except Exception:
        cal = cal_raw

    facet_raw = run_cli("facet", "summary")

    digest = json.dumps(
        {
            "msgs": msgs,
            "mail": mail,
            "cal": cal,
            "facet": facet_raw,
            "school": newest_schedule_digest(),
        },
        sort_keys=True,
        ensure_ascii=False,
    )
    STATE_FILE.write_text(digest, encoding="utf-8")
    sys.stdout.write(digest)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
