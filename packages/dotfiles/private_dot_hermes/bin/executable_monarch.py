#!/usr/bin/python3
"""monarch - read-only CLI for Jerred's daily Monarch Money exports in SeaweedFS S3.

Credentials: MONARCH_EXPORT_S3_ACCESS_KEY_ID and MONARCH_EXPORT_S3_SECRET_ACCESS_KEY
in env or ~/.hermes/.env (scoped read-only to the monarch-exports bucket).
Optional overrides: MONARCH_EXPORT_S3_ENDPOINT, MONARCH_EXPORT_S3_BUCKET,
MONARCH_EXPORT_S3_REGION, MONARCH_EXPORT_CACHE_DIR.

  monarch status                               show latest snapshot metadata, counts, sizes
  monarch ls                                   list dated snapshots (newest first)
  monarch download [--snapshot ID] [--out DIR] [--all] [--force]
                                               verify SHA-256 and download snapshot CSVs
  monarch cat <transactions|balances|manifest> [--snapshot ID]
                                               verify SHA-256 and stream to stdout

Read-only. Put --json before the subcommand for machine output.
"""

from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import hashlib
import hmac
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from typing import Any, NoReturn

HOME = os.path.expanduser("~")
UTC = dt.timezone(dt.timedelta(0))
DEFAULT_ENDPOINT = "https://seaweedfs-s3.tailnet-1a49.ts.net"
DEFAULT_BUCKET = "monarch-exports"
DEFAULT_REGION = "us-east-1"
EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()
SNAPSHOT_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")

ARTIFACT_FILES: list[tuple[str, str]] = [
    ("transactionsCsv", "transactions.csv"),
    ("accountBalancesCsv", "account-balances.csv"),
    ("transactionsJsonZst", "transactions.json.zst"),
    ("accountBalancesJsonZst", "account-balances.json.zst"),
    ("accountsJsonZst", "accounts.json.zst"),
]
CSV_ARTIFACTS = ARTIFACT_FILES[:2]


def _die(msg: str, code: int = 2) -> NoReturn:
    sys.stderr.write(f"error: {msg}\n")
    sys.exit(code)


def _load_dotenv() -> dict[str, str]:
    env_path = os.environ.get("HERMES_ENV_FILE") or os.path.join(HOME, ".hermes/.env")
    parsed: dict[str, str] = {}
    try:
        with open(env_path, encoding="utf-8") as handle:
            for raw_line in handle:
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, value = line.split("=", 1)
                key = key.strip()
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
                    value = value[1:-1]
                parsed[key] = value
    except OSError:
        pass
    return parsed


def _setting(name: str, dotenv: dict[str, str], default: str | None = None) -> str | None:
    val = os.environ.get(name)
    if val is not None and val.strip():
        return val.strip()
    val = dotenv.get(name)
    if val is not None and val.strip():
        return val.strip()
    return default


def _config() -> dict[str, str]:
    dotenv = _load_dotenv()
    ak = _setting("MONARCH_EXPORT_S3_ACCESS_KEY_ID", dotenv)
    sk = _setting("MONARCH_EXPORT_S3_SECRET_ACCESS_KEY", dotenv)
    if not ak or not sk:
        _die(
            "MONARCH_EXPORT_S3_ACCESS_KEY_ID and MONARCH_EXPORT_S3_SECRET_ACCESS_KEY not found in env or ~/.hermes/.env"
        )
    endpoint = (_setting("MONARCH_EXPORT_S3_ENDPOINT", dotenv, DEFAULT_ENDPOINT) or DEFAULT_ENDPOINT).rstrip("/")
    bucket = _setting("MONARCH_EXPORT_S3_BUCKET", dotenv, DEFAULT_BUCKET) or DEFAULT_BUCKET
    region = _setting("MONARCH_EXPORT_S3_REGION", dotenv, DEFAULT_REGION) or DEFAULT_REGION
    default_cache = os.path.join(HOME, ".hermes", "cache", "monarch")
    cache_dir = _setting("MONARCH_EXPORT_CACHE_DIR", dotenv, default_cache) or default_cache
    return {
        "access_key": ak,
        "secret_key": sk,
        "endpoint": endpoint,
        "bucket": bucket,
        "region": region,
        "cache_dir": cache_dir,
    }


def _sign_hmac(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _sigv4_headers(
    cfg: dict[str, str],
    method: str,
    canonical_uri: str,
    query_params: list[tuple[str, str]],
) -> dict[str, str]:
    parsed = urllib.parse.urlparse(cfg["endpoint"])
    host = parsed.netloc
    now = dt.datetime.now(UTC)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    region = cfg["region"]

    encoded_query = "&".join(
        f"{urllib.parse.quote(k, safe='-_.~')}={urllib.parse.quote(v, safe='-_.~')}"
        for k, v in sorted(query_params, key=lambda pair: (pair[0], pair[1]))
    )
    canonical_headers = f"host:{host}\nx-amz-content-sha256:{EMPTY_SHA256}\nx-amz-date:{amz_date}\n"
    signed_headers = "host;x-amz-content-sha256;x-amz-date"
    canonical_request = "\n".join(
        [method, canonical_uri, encoded_query, canonical_headers, signed_headers, EMPTY_SHA256]
    )
    scope = f"{date_stamp}/{region}/s3/aws4_request"
    string_to_sign = "\n".join(
        [
            "AWS4-HMAC-SHA256",
            amz_date,
            scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )
    k_date = _sign_hmac(("AWS4" + cfg["secret_key"]).encode("utf-8"), date_stamp)
    k_region = _sign_hmac(k_date, region)
    k_service = _sign_hmac(k_region, "s3")
    k_signing = _sign_hmac(k_service, "aws4_request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    return {
        "x-amz-date": amz_date,
        "x-amz-content-sha256": EMPTY_SHA256,
        "Authorization": (
            f"AWS4-HMAC-SHA256 Credential={cfg['access_key']}/{scope}, "
            f"SignedHeaders={signed_headers}, Signature={signature}"
        ),
    }


def _scrub(text: str, cfg: dict[str, str]) -> str:
    cleaned = text.replace(cfg["secret_key"], "[redacted]").replace(cfg["access_key"], "[redacted]")
    return re.sub(r"(Signature=)[0-9a-f]{16,}", r"\1[redacted]", cleaned, flags=re.IGNORECASE)


def _s3_get(cfg: dict[str, str], key: str, query_params: list[tuple[str, str]] | None = None) -> bytes:
    params = query_params or []
    encoded_bucket = urllib.parse.quote(cfg["bucket"], safe="-_.~")
    if key:
        encoded_key = urllib.parse.quote(key.lstrip("/"), safe="-_.~/")
        canonical_uri = f"/{encoded_bucket}/{encoded_key}"
    else:
        canonical_uri = f"/{encoded_bucket}"

    url = cfg["endpoint"] + canonical_uri
    if params:
        encoded_query = "&".join(
            f"{urllib.parse.quote(k, safe='-_.~')}={urllib.parse.quote(v, safe='-_.~')}"
            for k, v in sorted(params, key=lambda pair: (pair[0], pair[1]))
        )
        url += "?" + encoded_query

    headers = _sigv4_headers(cfg, "GET", canonical_uri, params)
    req = urllib.request.Request(url, method="GET", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.read()
    except urllib.error.HTTPError as exc:
        body = _scrub(exc.read().decode("utf-8", "replace")[:400], cfg)
        if exc.code == 404:
            _die(f"object not found in bucket {cfg['bucket']!r}: {key or '(bucket root)'}")
        if exc.code == 403:
            _die(
                f"access denied reading {cfg['bucket']!r}/{key} (HTTP 403) - "
                "check scoped MONARCH_EXPORT_S3_* keys in ~/.hermes/.env"
            )
        _die(f"S3 GET {key or '/'} -> HTTP {exc.code}: {body}")
    except (urllib.error.URLError, TimeoutError) as exc:
        reason = getattr(exc, "reason", str(exc))
        _die(f"can't reach SeaweedFS S3 at {cfg['endpoint']} ({reason}) - is Tailscale up?")


def _validate_snapshot_id(snapshot_id: str) -> str:
    if not SNAPSHOT_ID_RE.match(snapshot_id) or ".." in snapshot_id:
        _die(f"invalid snapshot id {snapshot_id!r} (expected YYYY-MM-DD or timestamp id)")
    return snapshot_id


def _load_manifest(cfg: dict[str, str], snapshot_id: str | None) -> dict[str, Any]:
    key = "latest.json" if snapshot_id is None else f"snapshots/{_validate_snapshot_id(snapshot_id)}/manifest.json"
    raw = _s3_get(cfg, key)
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        _die(f"invalid JSON in {key}: {exc}")
    if not isinstance(data, dict) or data.get("schemaVersion") != 1 or not isinstance(data.get("artifacts"), dict):
        _die(f"unexpected Monarch export manifest format in {key}")
    return data


def _list_snapshots(cfg: dict[str, str]) -> list[str]:
    found: set[str] = set()
    token: str | None = None
    while True:
        params: list[tuple[str, str]] = [
            ("delimiter", "/"),
            ("list-type", "2"),
            ("prefix", "snapshots/"),
        ]
        if token:
            params.append(("continuation-token", token))
        xml_bytes = _s3_get(cfg, "", params)
        try:
            root = ET.fromstring(xml_bytes)
        except ET.ParseError as exc:
            _die(f"failed to parse S3 ListObjectsV2 XML: {exc}")
        for elem in root.iter():
            if elem.tag.endswith("CommonPrefixes"):
                for child in elem:
                    if child.tag.endswith("Prefix") and child.text and child.text.startswith("snapshots/"):
                        snap = child.text[len("snapshots/") :].rstrip("/")
                        if snap:
                            found.add(snap)
        is_truncated = False
        next_token: str | None = None
        for elem in root:
            if elem.tag.endswith("IsTruncated") and elem.text and elem.text.lower() == "true":
                is_truncated = True
            elif elem.tag.endswith("NextContinuationToken") and elem.text:
                next_token = elem.text
        if is_truncated and next_token:
            token = next_token
        else:
            break
    return sorted(found, reverse=True)


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(file_path: str) -> str:
    h = hashlib.sha256()
    with open(file_path, "rb") as handle:
        while True:
            chunk = handle.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _fetch_verified_artifact(cfg: dict[str, str], artifact: dict[str, Any]) -> bytes:
    key = str(artifact.get("key") or "")
    expected_sha = str(artifact.get("sha256") or "")
    if not key or not SHA256_RE.match(expected_sha):
        _die(f"malformed artifact descriptor in manifest: {artifact!r}")
    data = _s3_get(cfg, key)
    actual_sha = _sha256_bytes(data)
    if actual_sha != expected_sha:
        _die(f"SHA-256 mismatch for {key}: expected {expected_sha}, got {actual_sha}")
    return data


def _write_atomic(dest_path: str, data: bytes) -> None:
    parent = os.path.dirname(dest_path)
    os.makedirs(parent, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=".monarch-tmp-", dir=parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.replace(tmp_path, dest_path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_path)
        raise


def _update_latest_symlink(cache_dir: str, snapshot_id: str) -> str | None:
    if os.name == "nt":
        return None
    link_path = os.path.join(cache_dir, "latest")
    tmp_link = os.path.join(cache_dir, f".latest-{os.getpid()}")
    try:
        if os.path.lexists(tmp_link):
            os.unlink(tmp_link)
        os.symlink(snapshot_id, tmp_link)
        os.replace(tmp_link, link_path)
        return link_path
    except OSError:
        with contextlib.suppress(OSError):
            if os.path.lexists(tmp_link):
                os.unlink(tmp_link)
        return None


def _fmt_bytes(n: int) -> str:
    if n < 1024:
        return f"{n} B"
    if n < 1024 * 1024:
        return f"{n / 1024:.1f} KiB"
    return f"{n / (1024 * 1024):.2f} MiB"


def _cmd_status(cfg: dict[str, str], as_json: bool) -> None:
    manifest = _load_manifest(cfg, None)
    if as_json:
        print(json.dumps(manifest, indent=2))
        return
    print(f"Snapshot:      {manifest['snapshotId']}")
    print(f"Exported at:   {manifest['exportedAt']}")
    print(f"Last verified: {manifest.get('lastVerifiedAt', manifest['exportedAt'])}")
    print(
        f"Counts:        {manifest['transactionCount']} transactions, "
        f"{manifest['balanceRowCount']} balance rows, {manifest['accountCount']} accounts"
    )
    exp = manifest.get("sessionExpiresAt")
    if isinstance(exp, int):
        exp_dt = dt.datetime.fromtimestamp(exp, tz=UTC)
        days = (exp_dt - dt.datetime.now(UTC)).days
        print(f"Session exp:   {exp_dt.strftime('%Y-%m-%d')} ({days}d remaining)")
    print("Artifacts:")
    for key_name, filename in ARTIFACT_FILES:
        art = manifest["artifacts"].get(key_name)
        if isinstance(art, dict):
            print(f"  - {filename:<26} {_fmt_bytes(int(art['bytes'])):>10}  ({art['key']})")


def _cmd_ls(cfg: dict[str, str], as_json: bool) -> None:
    snaps = _list_snapshots(cfg)
    if as_json:
        print(json.dumps({"snapshots": snaps}, indent=2))
        return
    if not snaps:
        print("(none)")
        return
    for snap in snaps:
        print(snap)


def _cmd_download(
    cfg: dict[str, str],
    snapshot_id: str | None,
    out_dir: str | None,
    include_all: bool,
    force: bool,
    as_json: bool,
) -> None:
    manifest = _load_manifest(cfg, snapshot_id)
    snap = str(manifest["snapshotId"])
    using_default_cache = out_dir is None
    target_dir = os.path.abspath(out_dir if out_dir else os.path.join(cfg["cache_dir"], snap))
    os.makedirs(target_dir, exist_ok=True)

    selected = ARTIFACT_FILES if include_all else CSV_ARTIFACTS
    files_report: list[dict[str, Any]] = []
    paths_by_name: dict[str, str] = {}

    for art_key, filename in selected:
        art = manifest["artifacts"].get(art_key)
        if not isinstance(art, dict):
            _die(f"manifest missing artifact {art_key!r}")
        dest_path = os.path.join(target_dir, filename)
        expected_sha = str(art["sha256"])
        skipped = False
        if not force and os.path.isfile(dest_path) and _sha256_file(dest_path) == expected_sha:
            skipped = True
            size = os.path.getsize(dest_path)
        else:
            data = _fetch_verified_artifact(cfg, art)
            _write_atomic(dest_path, data)
            size = len(data)
        paths_by_name[art_key] = dest_path
        files_report.append(
            {
                "artifact": art_key,
                "filename": filename,
                "path": dest_path,
                "bytes": size,
                "sha256": expected_sha,
                "skipped": skipped,
            }
        )

    manifest_path = os.path.join(target_dir, "manifest.json")
    _write_atomic(manifest_path, (json.dumps(manifest, indent=2) + "\n").encode("utf-8"))

    latest_link: str | None = None
    if using_default_cache and snapshot_id is None:
        latest_link = _update_latest_symlink(cfg["cache_dir"], snap)

    result = {
        "snapshot_id": snap,
        "exported_at": manifest["exportedAt"],
        "last_verified_at": manifest.get("lastVerifiedAt", manifest["exportedAt"]),
        "account_count": manifest["accountCount"],
        "transaction_count": manifest["transactionCount"],
        "balance_row_count": manifest["balanceRowCount"],
        "dir": target_dir,
        "latest_link": latest_link,
        "transactions_csv": paths_by_name.get("transactionsCsv"),
        "account_balances_csv": paths_by_name.get("accountBalancesCsv"),
        "manifest_json": manifest_path,
        "files": files_report,
    }
    if as_json:
        print(json.dumps(result, indent=2))
        return
    print(f"Snapshot {snap} ({manifest['exportedAt']}) -> {target_dir}")
    for entry in files_report:
        state = "cached" if entry["skipped"] else "downloaded"
        print(f"  {entry['path']}  ({_fmt_bytes(int(entry['bytes']))}, {state})")
    print(f"  {manifest_path}")
    if latest_link:
        print(f"  latest -> {latest_link}")


def _cmd_cat(cfg: dict[str, str], target: str, snapshot_id: str | None) -> None:
    manifest = _load_manifest(cfg, snapshot_id)
    if target == "manifest":
        sys.stdout.write(json.dumps(manifest, indent=2) + "\n")
        return
    art_key = "transactionsCsv" if target == "transactions" else "accountBalancesCsv"
    art = manifest["artifacts"].get(art_key)
    if not isinstance(art, dict):
        _die(f"manifest missing artifact {art_key!r}")
    data = _fetch_verified_artifact(cfg, art)
    sys.stdout.buffer.write(data)


def main() -> None:
    ap = argparse.ArgumentParser(
        prog="monarch",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("--json", action="store_true", help="print machine-readable JSON")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status", aliases=["latest"])
    sub.add_parser("ls", aliases=["list"])
    dl = sub.add_parser("download", aliases=["dl"])
    dl.add_argument("--snapshot", help="snapshot id (e.g. 2026-12-22); default: latest")
    dl.add_argument("--out", help="output directory (default: ~/.hermes/cache/monarch/<snapshotId>)")
    dl.add_argument("--all", dest="include_all", action="store_true", help="also download .json.zst files")
    dl.add_argument("--force", action="store_true", help="re-download even when local SHA-256 matches")
    cat = sub.add_parser("cat")
    cat.add_argument("target", choices=["transactions", "balances", "manifest"])
    cat.add_argument("--snapshot", help="snapshot id (default: latest)")

    args = ap.parse_args()
    cfg = _config()

    if args.cmd in ("status", "latest"):
        _cmd_status(cfg, args.json)
    elif args.cmd in ("ls", "list"):
        _cmd_ls(cfg, args.json)
    elif args.cmd in ("download", "dl"):
        _cmd_download(cfg, args.snapshot, args.out, args.include_all, args.force, args.json)
    elif args.cmd == "cat":
        _cmd_cat(cfg, args.target, args.snapshot)


if __name__ == "__main__":
    main()
