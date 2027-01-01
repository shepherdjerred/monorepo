"""LiveMap frontend packaging and persistent webroot installation contracts."""

import hashlib
import io
import json
import os
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from typing import Any

SERVER = Path(__file__).resolve().parent

DEFAULT_ENGINE_SCRIPT = (
    'window.BlueMap={};fetch("./lang/settings.conf");fetch(`./lang/${locale}.conf`);'
    'const message="Failed to load BlueMap webapp!",alt="bluemap logo";'
    'const filename="bluemap-screenshot.png";'
    'async function load(){const i=new BlueMapApp(document.getElementById("map-container"));'
    "window.bluemap=i,window.BlueMap=BlueMap;"
    "const e=createApp(App,{i18nModule,render:n=>n(App)});"
    "e.config.globalProperties.$bluemap=i,e.use(i18nModule),"
    'await loadLanguageSettings(),await e.mount("#app").$nextTick(),await i.load()}'
)


class LiveMapTests(unittest.TestCase):
    def test_owned_paths_agree_on_the_persistent_webroot_and_listener(self):
        config = SERVER / "owned/plugins/BlueMap"
        self.assertIn('data: "/data/livemap"', (config / "core.conf").read_text())
        self.assertIn('webroot: "/data/livemap/web"', (config / "webapp.conf").read_text())
        for name in ("webserver.conf", "storages/file.conf"):
            with self.subTest(config=name):
                self.assertIn(
                    'include required(file("/data/plugins/BlueMap/webapp.conf"))',
                    (config / name).read_text(),
                )
        self.assertIn("webroot: ${app.webroot}", (config / "webserver.conf").read_text())
        self.assertIn("port: 8100", (config / "webserver.conf").read_text())
        self.assertIn('root: ${app.webroot}"/maps"', (config / "storages/file.conf").read_text())
        self.assertIn(" /data/livemap/web ", (SERVER / "storm-entrypoint.sh").read_text())

    def setUp(self) -> None:
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name)
        self.jar = self.root / "BlueMap.jar"
        self.ui_dist = self.root / "ui-dist"
        self.output = self.root / "frontend"
        self.script = DEFAULT_ENGINE_SCRIPT

    def fixture(self, script: str | None = None) -> None:
        inner = io.BytesIO()
        with zipfile.ZipFile(inner, "w") as web:
            web.writestr("index.html", "<html><head><title>BlueMap</title></head></html>")
            web.writestr("assets/index-original.js", self.script if script is None else script)
            web.writestr("assets/index-original.css", ".bm-legacy { color: red; }")
            web.writestr("assets/favicon-original.png", b"upstream-favicon")
            web.writestr("assets/poi.svg", "<svg/>")
            web.writestr("assets/manifest-original.webmanifest", json.dumps({"name": "BlueMap"}))
            for locale in ("en", "de"):
                web.writestr(
                    f"lang/{locale}.conf",
                    '  pageTitle: "BlueMap - {map}"\ninfo: { content: "Generated using BlueMap" }',
                )
            web.writestr("lang/settings.conf", 'default: "en"')
            web.writestr("sql.php", "not a static asset")
            web.writestr("settings.json", "not owned by the frontend")
            web.writestr("maps/world/tile.png", "runtime terrain")
        with zipfile.ZipFile(self.jar, "w") as jar:
            jar.writestr("de/bluecolored/bluemap/webapp.zip", inner.getvalue())

        (self.ui_dist / "assets").mkdir(parents=True, exist_ok=True)
        (self.ui_dist / "storm" / "brand").mkdir(parents=True, exist_ok=True)
        (self.ui_dist / "index.html").write_text(
            '<!doctype html><html lang="en"><head>'
            "<title>LiveMap</title>"
            '<link rel="icon" type="image/svg+xml" href="./storm/brand/favicon.svg" />'
            '<script type="module" crossorigin src="./assets/storm-livemap-abcd1234.js"></script>'
            '<link rel="stylesheet" crossorigin href="./assets/storm-livemap-abcd1234.css">'
            '</head><body><div id="map-container"></div><div id="app"></div></body></html>'
        )
        (self.ui_dist / "assets" / "storm-livemap-abcd1234.js").write_text("console.log('storm-livemap');")
        # Each design is its own chunk, loaded by the entry script.
        (self.ui_dist / "assets" / "storm-livemap-main-efgh5678.js").write_text("console.log('next');")
        (self.ui_dist / "assets" / "storm-livemap-efgh5678.css").write_text(".lmStage{z-index:1}")
        (self.ui_dist / "assets" / "storm-livemap-abcd1234.js.map").write_text('{"version":3}')
        (self.ui_dist / "assets" / "storm-livemap-abcd1234.css").write_text(".lm-stage{height:100%}")
        (self.ui_dist / "storm" / "brand" / "mark.svg").write_text("<svg>TS</svg>")

    def build(self, output: Path | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [
                "bash",
                str(SERVER / "build-livemap.sh"),
                str(self.jar),
                str(output or self.output),
                str(self.ui_dist),
            ],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )

    def install(
        self,
        target: Path,
        volume: Path | None = None,
        **identity: Any,
    ) -> subprocess.CompletedProcess[str]:
        # Load the real entrypoint functions without running its production main.
        definitions = (SERVER / "storm-entrypoint.sh").read_text().split("\nmain() {\n")[0]
        metadata = (volume or self.root).stat()
        return subprocess.run(
            [
                "bash",
                "-c",
                definitions + '\ninstall_livemap "$1" "$2" "$3" "$4"',
                "test",
                str(self.output),
                str(target),
                str(metadata.st_uid),
                str(metadata.st_gid),
            ],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
            **identity,
        )

    def test_merges_storm_ui_with_headless_bluemap_engine(self):
        self.fixture()
        jar_hash = hashlib.sha256(self.jar.read_bytes()).hexdigest()
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)

        html = (self.output / "index.html").read_text()
        self.assertIn("<title>LiveMap</title>", html)
        self.assertNotIn("BlueMap", html)
        self.assertIn('id="map-container"', html)
        self.assertIn('id="app"', html)

        icon = next((self.output / "assets").glob("livemap-icon-*.svg"))
        self.assertIn(icon.name, html)
        self.assertEqual(icon.read_bytes(), (SERVER / "livemap/favicon.svg").read_bytes())

        preview = next((self.output / "assets").glob("livemap-social-*.png"))
        preview_url = f"https://livemap.ts-mc.net/assets/{preview.name}"
        self.assertIn(f'property="og:image" content="{preview_url}"', html)
        self.assertIn(f'name="twitter:image" content="{preview_url}"', html)
        self.assertEqual(preview.read_bytes(), (SERVER / "livemap/social.png").read_bytes())
        self.assertIn('property="og:image:width" content="1200"', html)
        self.assertIn('property="og:image:height" content="630"', html)
        self.assertIn('rel="apple-touch-icon"', html)

        engine = next((self.output / "assets").glob("livemap-engine-*.js"))
        engine_text = engine.read_text()
        self.assertIn(engine.name, html)
        self.assertIn("window.bluemap=i,window.BlueMap=BlueMap", engine_text)
        self.assertIn("storm:livemap-engine-ready", engine_text)
        self.assertIn("storm:livemap-engine-loaded", engine_text)
        self.assertNotIn('mount("#app")', engine_text)
        self.assertIn("Failed to load LiveMap!", engine_text)
        self.assertIn("livemap-screenshot.png", engine_text)

        self.assertTrue((self.output / "assets" / "storm-livemap-abcd1234.js").exists())
        self.assertTrue((self.output / "assets" / "storm-livemap-abcd1234.css").exists())
        self.assertTrue((self.output / "assets" / "storm-livemap-main-efgh5678.js").exists())
        self.assertTrue((self.output / "assets" / "storm-livemap-efgh5678.css").exists())
        self.assertNotIn("efgh5678", html)
        self.assertFalse((self.output / "assets" / "storm-livemap-abcd1234.js.map").exists())
        self.assertEqual((self.output / "storm" / "brand" / "mark.svg").read_text(), "<svg>TS</svg>")
        self.assertTrue((self.output / "assets" / "poi.svg").exists())
        self.assertEqual(list((self.output / "assets").glob("index-*.css")), [])
        self.assertEqual(list((self.output / "assets").glob("favicon-*.png")), [])

        translations = next(self.output.glob("livemap-lang-*"))
        self.assertIn(translations.name, engine_text)
        for locale in ("en", "de"):
            text = (translations / f"{locale}.conf").read_text()
            self.assertIn('pageTitle: "LiveMap - {map}"', text)
            self.assertIn("Generated using BlueMap", text)

        manifest = next((self.output / "assets").glob("*.webmanifest"))
        self.assertEqual(json.loads(manifest.read_text())["name"], "LiveMap")
        app_icons = json.loads(manifest.read_text())["icons"]
        self.assertEqual([entry["sizes"] for entry in app_icons], ["192x192", "512x512"])
        for entry, size in zip(app_icons, (192, 512), strict=True):
            image = (self.output / "assets" / entry["src"]).read_bytes()
            self.assertEqual(image, (SERVER / f"livemap/icon-{size}.png").read_bytes())
            self.assertEqual(int.from_bytes(image[16:20], "big"), size)
            self.assertEqual(entry["type"], "image/png")
        self.assertIn(manifest.name, html)

        for path in ("sql.php", "settings.json", "maps"):
            self.assertFalse((self.output / path).exists())
        self.assertEqual(hashlib.sha256(self.jar.read_bytes()).hexdigest(), jar_hash)

    def test_build_is_deterministic_and_rejects_existing_output(self):
        self.fixture()
        first = self.build()
        self.assertEqual(first.returncode, 0, first.stderr)
        second = self.root / "second"
        result = self.build(second)
        self.assertEqual(result.returncode, 0, result.stderr)

        def contents(root: Path) -> dict[str, bytes]:
            return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}

        self.assertEqual(contents(self.output), contents(second))
        retry = self.build()
        self.assertNotEqual(retry.returncode, 0)
        self.assertIn("output directory must be empty", retry.stderr)

    def test_changed_upstream_contracts_fail_loudly(self):
        self.fixture(self.script.replace("./lang/", "./locales/"))
        result = self.build()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unexpected language loader", result.stderr)

        second = self.root / "boot-drift"
        self.fixture(self.script.replace('e.mount("#app")', 'e.mount("#root")'))
        boot_result = self.build(second)
        self.assertNotEqual(boot_result.returncode, 0)
        self.assertIn("unexpected viewer Vue bootstrap", boot_result.stderr)

    @unittest.skipIf(os.name == "nt", "POSIX file ownership and mode bits are unavailable on Windows")
    def test_fresh_install_has_writable_data_volume_permissions(self):
        self.fixture()
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        target = self.root / "bluemap" / "web"
        if os.getuid() == 0:
            ownership = (1000, 1000)
            os.chown(self.root, *ownership)
        else:
            ownership = (os.getuid(), os.getgid())
            os.chown(self.root, -1, ownership[1])
        result = self.install(target)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((target / "storm" / "brand" / "mark.svg").exists())
        for path in (target.parent, target, *target.rglob("*")):
            stat = path.stat()
            self.assertEqual((stat.st_uid, stat.st_gid), ownership)
            self.assertEqual(stat.st_mode & 0o7777, 0o2775 if path.is_dir() else 0o664)

    @unittest.skipUnless(
        os.name != "nt" and os.getuid() == 0,
        "requires root to model a Kubernetes fsGroup mount",
    )
    def test_nonroot_install_on_root_owned_group_writable_volume(self):
        self.fixture()
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.root.chmod(0o755)
        for path in self.output.rglob("*"):
            path.chmod(0o755 if path.is_dir() else 0o644)
        volume = self.root / "volume"
        volume.mkdir()
        os.chown(volume, 0, 2000)
        volume.chmod(0o2770)
        target = volume / "bluemap" / "web"
        result = self.install(target, volume, user=1000, group=1000, extra_groups=[2000])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(volume.stat().st_uid, 0)
        for path in (target.parent, target, *target.rglob("*")):
            stat = path.stat()
            self.assertEqual((stat.st_uid, stat.st_gid), (1000, 2000))
            self.assertEqual(stat.st_mode & 0o7777, 0o2775 if path.is_dir() else 0o664)

    def test_install_preserves_live_settings_maps_and_cached_assets_across_boots(self):
        self.fixture()
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        target = self.root / "web"
        volume = self.root.stat()
        ownership = (volume.st_uid, volume.st_gid)
        retained = {"settings.json": b"live settings", "maps/world/tile": b"terrain", "assets/old.js": b"cached"}
        for path, data in retained.items():
            file = target / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(data)
        for _ in range(2):
            (target / "index.html").write_text("default viewer")
            result = self.install(target)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((target / "index.html").read_bytes(), (self.output / "index.html").read_bytes())
            installed = (target / "index.html").stat()
            self.assertEqual((installed.st_uid, installed.st_gid), ownership)
            for path, data in retained.items():
                self.assertEqual((target / path).read_bytes(), data)

    @unittest.skipUnless(
        os.name != "nt" and os.getuid() == 0,
        "requires root to model a separate Kubernetes PVC",
    )
    def test_nonroot_install_preserves_root_owned_bluemap_mount(self):
        self.fixture()
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.root.chmod(0o755)
        for path in self.output.rglob("*"):
            path.chmod(0o755 if path.is_dir() else 0o644)
        volume = self.root / "volume"
        volume.mkdir()
        os.chown(volume, 1000, 2000)
        cache = volume / "bluemap"
        cache.mkdir()
        os.chown(cache, 0, 2000)
        cache.chmod(0o2770)
        retained = cache / "maps" / "world" / "tile"
        retained.parent.mkdir(parents=True)
        retained.write_bytes(b"verified existing render")
        for _ in range(2):
            result = self.install(cache / "web", volume, user=1000, group=3000, extra_groups=[2000])
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(
                (cache.stat().st_uid, cache.stat().st_gid, cache.stat().st_mode & 0o7777),
                (0, 2000, 0o2770),
            )
            self.assertEqual(
                (cache / "web" / "index.html").read_bytes(),
                (self.output / "index.html").read_bytes(),
            )
            self.assertEqual(retained.read_bytes(), b"verified existing render")


if __name__ == "__main__":
    unittest.main()
