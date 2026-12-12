#!/usr/bin/env python3
"""Install PinchTab's unpacked Chrome extensions into DEST.

The set is AntiCaptcha plus uBlock Origin Lite. Lite's bundled
"EasyList/uBO – Cookie Notices" ruleset (annoyances-cookies) is turned on,
and the default filtering mode is complete so Lite's generic cookie-banner
cosmetic filters run. That ruleset replaces I Still Don't Care About Cookies.
Full uBlock Origin is not installed: it is Manifest V2 and current Chrome
for Testing does not register it.

ANTI_CAPTCHA_API_KEY, when non-empty, is written into the plugin.
PINCHTAB_REQUIRE_ANTI_CAPTCHA=1 makes a missing key a failure. Otherwise a
missing key is reported on stderr and any key already in the plugin is left
alone.

Prints the two extension directories, Lite then AntiCaptcha, one per line.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

UBOL_VERSION = "2026.1204.2038"
UBOL_SHA256 = "d50802f5ebbcd4b3a7d346f1e062e000db2bcf0557d9a314594383419d6038d4"
UBOL_URL = (
    "https://github.com/uBlockOrigin/uBOL-home/releases/download/"
    f"{UBOL_VERSION}/uBOLite_{UBOL_VERSION}.chromium.zip"
)
ANTICAPTCHA_VERSION = "0.83"
ANTICAPTCHA_SHA256 = "4b8f433df512a1a112c444293dbb9c06cfab646bc2cd7e6cf101f6e33ccf12ff"
ANTICAPTCHA_URL = (
    "https://antcpt.com/downloads/anticaptcha/chrome/"
    f"anticaptcha-plugin_v{ANTICAPTCHA_VERSION}.zip"
)

UBOL_DIR_NAME = "ublock-origin-lite"
ANTICAPTCHA_DIR_NAME = "anticaptcha"
OBSOLETE_DIR_NAMES = (
    "ublock-origin",
    "i-still-dont-care-about-cookies",
)

FILTERING_MODE_STOCK = """export const defaultFilteringModes = {
    none: [],
    basic: [],
    optimal: [ 'all-urls' ],
    complete: [],
};"""
FILTERING_MODE_COMPLETE = """export const defaultFilteringModes = {
    none: [],
    basic: [],
    optimal: [],
    complete: [ 'all-urls' ],
};"""

KEY_PATTERN_PREFIX = "antiCapthaPredefinedApiKey = '"


def fail(message: str) -> None:
    print(message, file=sys.stderr)
    raise SystemExit(1)


def read_text(path: Path) -> str:
    # Windows defaults to a legacy code page. The extension files are UTF-8.
    return path.read_text(encoding="utf-8")


def write_text(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8", newline="\n")


def download(url: str, dest: Path, expected_sha256: str) -> None:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "pinchtab-extension-install"},
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            status = getattr(response, "status", None) or response.getcode()
            if status != 200:
                fail(f"download failed: {url} status {status}")
            content = response.read()
            if hashlib.sha256(content).hexdigest() != expected_sha256:
                fail(f"download checksum mismatch: {url}")
            dest.write_bytes(content)
    except SystemExit:
        raise
    except Exception as error:
        fail(f"download failed: {url}: {error}")


def extract_zip(archive: Path, dest: Path) -> None:
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(dest)


def enable_cookie_ruleset(ubol: Path) -> None:
    details_path = ubol / "rulesets" / "ruleset-details.json"
    details = json.loads(read_text(details_path))
    matched = False
    for ruleset in details:
        if ruleset.get("id") == "annoyances-cookies":
            ruleset["enabled"] = True
            matched = True
    if not matched:
        fail("uBOL ruleset-details.json has no annoyances-cookies ruleset")
    write_text(details_path, json.dumps(details, indent=1) + "\n")

    manifest_path = ubol / "manifest.json"
    manifest = json.loads(read_text(manifest_path))
    resources = manifest.get("declarative_net_request", {}).get(
        "rule_resources", []
    )
    matched = False
    for resource in resources:
        if resource.get("id") == "annoyances-cookies":
            resource["enabled"] = True
            matched = True
    if not matched:
        fail("uBOL manifest has no annoyances-cookies ruleset")
    write_text(manifest_path, json.dumps(manifest, indent=2) + "\n")

    mode_path = ubol / "js" / "mode-manager.js"
    source = read_text(mode_path)
    if FILTERING_MODE_STOCK in source:
        source = source.replace(FILTERING_MODE_STOCK, FILTERING_MODE_COMPLETE, 1)
    elif FILTERING_MODE_COMPLETE not in source:
        fail("uBOL mode-manager.js filtering-mode block was not found")
    write_text(mode_path, source)


def inject_anti_captcha_key(plugin: Path, api_key: str) -> None:
    if any(character in api_key for character in ("'", "\\", "\n", "\r")):
        fail("anti-captcha key contains a character the plugin config cannot quote")
    config_path = plugin / "js" / "config_ac_api_key.js"
    if not config_path.is_file():
        fail(f"anti-captcha config was not unpacked at {config_path.name}")
    source = read_text(config_path)
    marker = source.find(KEY_PATTERN_PREFIX)
    if marker == -1:
        fail("anti-captcha config has no antiCapthaPredefinedApiKey assignment")
    end = source.find("';", marker)
    if end == -1:
        fail("anti-captcha config key assignment is not a single-quoted string")
    updated = (
        source[: marker + len(KEY_PATTERN_PREFIX)]
        + api_key
        + source[end:]
    )
    write_text(config_path, updated)


def versions_match(dest: Path) -> bool:
    stamp = dest / ".versions.json"
    if not stamp.is_file():
        return False
    try:
        recorded = json.loads(read_text(stamp))
    except json.JSONDecodeError:
        return False
    return (
        recorded.get("ublockOriginLite") == UBOL_VERSION
        and recorded.get("anticaptcha") == ANTICAPTCHA_VERSION
    )


def install(dest: Path) -> tuple[Path, Path]:
    dest.mkdir(parents=True, exist_ok=True)
    ubol = dest / UBOL_DIR_NAME
    plugin = dest / ANTICAPTCHA_DIR_NAME / "anticaptcha-plugin"
    fresh = not versions_match(dest) or not (ubol / "manifest.json").is_file()
    if fresh or not (plugin / "manifest.json").is_file():
        archive = dest / "ublock-origin-lite.zip"
        download(UBOL_URL, archive, UBOL_SHA256)
        extract_zip(archive, ubol)
        archive.unlink()
        archive = dest / "anticaptcha.zip"
        download(ANTICAPTCHA_URL, archive, ANTICAPTCHA_SHA256)
        extract_zip(archive, plugin)
        archive.unlink()
        write_text(
            dest / ".versions.json",
            json.dumps(
                {
                    "ublockOriginLite": UBOL_VERSION,
                    "anticaptcha": ANTICAPTCHA_VERSION,
                },
                indent=2,
            )
            + "\n",
        )
    if not (ubol / "manifest.json").is_file():
        fail("uBlock Origin Lite manifest is missing after install")
    if not (plugin / "manifest.json").is_file():
        fail("anti-captcha manifest is missing after install")
    enable_cookie_ruleset(ubol)
    api_key = os.environ.get("ANTI_CAPTCHA_API_KEY", "")
    require_key = os.environ.get("PINCHTAB_REQUIRE_ANTI_CAPTCHA") == "1"
    if api_key:
        inject_anti_captcha_key(plugin, api_key)
        print(
            f"anti-captcha key installed (len={len(api_key)})",
            file=sys.stderr,
        )
    elif require_key:
        fail("ANTI_CAPTCHA_API_KEY is required and was empty")
    else:
        print(
            "anti-captcha key unavailable; plugin installed without a solver key",
            file=sys.stderr,
        )
    for name in OBSOLETE_DIR_NAMES:
        obsolete = dest / name
        if obsolete.exists():
            shutil.rmtree(obsolete)
    return ubol, plugin


def main() -> None:
    if len(sys.argv) != 2:
        fail(f"usage: {Path(sys.argv[0]).name} DEST")
    ubol, plugin = install(Path(sys.argv[1]).expanduser())
    print(ubol)
    print(plugin)


if __name__ == "__main__":
    main()
