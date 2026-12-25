#!/bin/bash
# Extract BlueMap's WebGL engine and translations from the already
# checksum-verified plugin jar, remove its default Vue #app mount while keeping
# window.bluemap and window.BlueMap intact, and merge it with The Storm's
# first-party storm-livemap UI bundle.
set -euo pipefail
export LC_ALL=C

jar=$1
out=$2
ui_dist=$3
branding=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/livemap

fail() {
  echo "[build-livemap] $*" >&2
  exit 1
}

mkdir -p "$out"
[[ -z $(find "$out" -mindepth 1 -maxdepth 1 -print -quit) ]] \
  || fail "output directory must be empty"
[[ -f "$ui_dist/index.html" ]] || fail "storm-livemap UI bundle missing index.html"

webapp=$(mktemp)
trap 'rm -f -- "$webapp"' EXIT
unzip -p "$jar" de/bluecolored/bluemap/webapp.zip >"$webapp"
# Do not extract sql.php, settings, index.html, or map data into the owned frontend.
unzip -q "$webapp" 'assets/*' 'lang/*' -d "$out"

scripts=("$out"/assets/index-*.js)
manifests=("$out"/assets/manifest-*.webmanifest)
[[ ${#scripts[@]} == 1 && -f ${scripts[0]} ]] || fail "unexpected viewer entrypoints"
[[ ${#manifests[@]} == 1 && -f ${manifests[0]} ]] || fail "unexpected viewer manifests"
script=${scripts[0]}
manifest=${manifests[0]}

grep -qF 'Failed to load BlueMap webapp!' "$script" || fail "unexpected viewer error message"
grep -qF 'bluemap-screenshot.png' "$script" || fail "unexpected screenshot filename"
[[ $(grep -oF './lang/' "$script" | wc -l) -eq 2 ]] || fail "unexpected language loader"

# Remove upstream Vue stylesheet and default favicon; storm-livemap owns all styling
# (including .bm-marker-* in-world overlays) and branding icons.
rm -f -- "$out"/assets/index-*.css "$out"/assets/favicon-*.png

# Ship The Storm's owned icon and social image with hashed URLs, including the
# installed application's icon. Keep upstream images used by marker fallbacks.
favicon_hash=$(sha256sum "$branding/favicon.svg" | cut -d ' ' -f 1)
favicon_name=livemap-icon-${favicon_hash:0:16}.svg
install -m 0644 "$branding/favicon.svg" "$out/assets/$favicon_name"

preview_hash=$(sha256sum "$branding/social.png" | cut -d ' ' -f 1)
preview_name=livemap-social-${preview_hash:0:16}.png
install -m 0644 "$branding/social.png" "$out/assets/$preview_name"
preview_url="https://livemap.ts-mc.net/assets/$preview_name"

for size in 180 192 512; do
  icon_hash=$(sha256sum "$branding/icon-$size.png" | cut -d ' ' -f 1)
  icon_name=livemap-app-$size-${icon_hash:0:16}.png
  install -m 0644 "$branding/icon-$size.png" "$out/assets/$icon_name"
  case $size in
    180) touch_icon=$icon_name ;;
    192) app_icon_192=$icon_name ;;
    512) app_icon_512=$icon_name ;;
  esac
done

for locale in "$out"/lang/*.conf; do
  [[ ${locale##*/} == settings.conf ]] && continue
  grep -q 'pageTitle: "BlueMap ' "$locale" || fail "unexpected localized viewer title"
  # Keep the BlueMap credit in each locale's Info panel.
  sed 's/^\([[:space:]]*pageTitle: "\)BlueMap/\1LiveMap/' "$locale" >"$locale.branded"
  mv -- "$locale.branded" "$locale"
done

# Hash both the branded translations and the patched engine entrypoint so an
# existing browser never combines cached default branding with the current frontend.
language_hash=$(cd "$out/lang" && sha256sum ./*.conf | sha256sum | cut -d ' ' -f 1)
language_dir=livemap-lang-${language_hash:0:16}
mv -- "$out/lang" "$out/$language_dir"

# Replace only BlueMap's Vue #app mount inside load() so BlueMapApp initializes
# #map-container, exposes window.bluemap/window.BlueMap, and notifies storm-livemap.
vue_boot='const e=createApp(App,{i18nModule,render:n=>n(App)});e.config.globalProperties.'"$"'bluemap=i,e.use(i18nModule),await loadLanguageSettings(),await e.mount("#app").'"$"'nextTick(),await i.load()'
storm_boot='await loadLanguageSettings();window.dispatchEvent(new CustomEvent("storm:livemap-engine-ready",{detail:{bluemap:i,BlueMap}}));await i.load();window.dispatchEvent(new CustomEvent("storm:livemap-engine-loaded",{detail:{bluemap:i,BlueMap}}))'
grep -qF "$vue_boot" "$script" || fail "unexpected viewer Vue bootstrap"

sed -e 's/Failed to load BlueMap webapp!/Failed to load LiveMap!/g' \
  -e 's/bluemap logo/LiveMap logo/g' \
  -e 's/bluemap-screenshot.png/livemap-screenshot.png/g' \
  -e "s|\./lang/|./$language_dir/|g" \
  "$script" >"$script.step1"

# Use awk for literal fixed-string replacement of the Vue bootstrap block.
awk -v target="$vue_boot" -v replacement="$storm_boot" '
  BEGIN { replaced = 0 }
  {
    idx = index($0, target)
    if (idx > 0) {
      $0 = substr($0, 1, idx - 1) replacement substr($0, idx + length(target))
      replaced++
    }
    print
  }
  END { if (replaced != 1) exit 42 }
' "$script.step1" >"$script.branded" || fail "failed to patch viewer Vue bootstrap"
rm -- "$script.step1"

! grep -qF 'mount("#app")' "$script.branded" || fail "unexpected residual Vue mount"
grep -qF 'storm:livemap-engine-ready' "$script.branded" || fail "missing storm:livemap-engine-ready dispatch"

engine_hash=$(sha256sum "$script.branded" | cut -d ' ' -f 1)
engine_name=livemap-engine-${engine_hash:0:16}.js
mv -- "$script.branded" "$out/assets/$engine_name"
rm -- "$script"

sed 's/BlueMap/LiveMap/g' "$manifest" \
  | jq --arg small "$app_icon_192" --arg large "$app_icon_512" \
    '.icons = [{src: $small, sizes: "192x192", type: "image/png"}, {src: $large, sizes: "512x512", type: "image/png"}]' >"$manifest.branded"
manifest_hash=$(sha256sum "$manifest.branded" | cut -d ' ' -f 1)
manifest_name=livemap-${manifest_hash:0:16}.webmanifest
mv -- "$manifest.branded" "$out/assets/$manifest_name"
rm -- "$manifest"

# Copy compiled storm-livemap UI bundle (excluding source maps).
(
  cd "$ui_dist"
  while IFS= read -r -d '' rel; do
    rel=${rel#./}
    [[ $rel == *.map || $rel == index.html ]] && continue
    install -d -m 0755 "$out/$(dirname "$rel")"
    install -m 0644 "$rel" "$out/$rel"
  done < <(find . -type f -print0 | LC_ALL=C sort -z)
)

ui_scripts=("$out"/assets/storm-livemap-*.js)
[[ ${#ui_scripts[@]} -ge 1 && -f ${ui_scripts[0]} ]] || fail "missing storm-livemap JS bundle"
grep -qF '<title>LiveMap</title>' "$ui_dist/index.html" || fail "unexpected storm-livemap title"
grep -qF 'id="map-container"' "$ui_dist/index.html" || fail "missing #map-container in storm-livemap index.html"
grep -qF 'id="app"' "$ui_dist/index.html" || fail "missing #app in storm-livemap index.html"
grep -qF '</head>' "$ui_dist/index.html" || fail "missing </head> in storm-livemap index.html"

head_inject="<link rel=\"manifest\" href=\"./assets/$manifest_name\"><link rel=\"apple-touch-icon\" sizes=\"180x180\" href=\"./assets/$touch_icon\"><meta property=\"og:site_name\" content=\"The Storm LiveMap\"><meta property=\"og:title\" content=\"LiveMap — The Storm\"><meta property=\"og:description\" content=\"Explore The Storm Minecraft worlds in interactive 3D and 2D.\"><meta property=\"og:type\" content=\"website\"><meta property=\"og:image\" content=\"$preview_url\"><meta property=\"og:image:width\" content=\"1200\"><meta property=\"og:image:height\" content=\"630\"><meta property=\"og:image:alt\" content=\"The Storm LiveMap, with its original wordmark and archived spawn\"><meta name=\"twitter:card\" content=\"summary_large_image\"><meta name=\"twitter:image\" content=\"$preview_url\"><script type=\"module\" crossorigin src=\"./assets/$engine_name\"></script></head>"

sed -e "s|href=\"\./storm/brand/favicon\.svg\"|href=\"./assets/$favicon_name\"|g" \
  -e "s|</head>|$head_inject|" \
  "$ui_dist/index.html" >"$out/index.html"
chmod 0644 "$out/index.html"
