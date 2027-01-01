#!/usr/bin/env bash
# Boot the-storm-server the way the chart runs it (uid 1000, gid 3000,
# fsGroup 2000, read-only root, no capabilities) in two scenarios, and check
# what a release depends on. Every boot must reach "Done" with every baked
# plugin enabled and none disabling itself.
#
# fresh:  a new volume.
#   1. first boot, online;
#   2. seed runtime state the image must never touch (a row in
#      plugins/TheStorm/the-storm.db, a runtime file next to it) and a stray
#      jar REMOVE_OLD_MODS must delete;
#   3. second boot with --network none: the runtime state survived, the stray
#      jar is gone, /data/plugins/*.jar is the image's jar set on this fixture,
#      and the patches applied. A separate test-only plugin prepares synthetic
#      worlds and blocks for the shipped coordinates; it never enters the image.
#
# legacy: a volume pre-filled with the config tree the old minecraft-tsmc init
#   container copied (packages/homelab/src/cdk8s/config/minecraft-tsmc from
#   the commit before it was removed, or LEGACY_REV), as the live volume has
#   it. First boot: the patch step must accept those older files, remove.list
#   must clear the stale copies, and patches must land on that boot. Then,
#   with a recreated spawn.yml and one line appended to remove.list, a second
#   boot (offline) must run only the new entry.
#
#   boot-check.sh <image> [log-dir]
#   boot-check.sh --verify-enabled-modules <config.yml> <paper-log>
set -euo pipefail

verify_enabled_modules() {
  bun -e '
    const [config, log] = process.argv.slice(1);
    const { modules } = Bun.YAML.parse(await Bun.file(config).text());
    if (typeof modules !== "object" || modules === null || Array.isArray(modules)
        || Object.keys(modules).length === 0
        || Object.values(modules).some((enabled) => typeof enabled !== "boolean")) {
      throw new Error("Expected a non-empty modules map of booleans");
    }
    const expected = Object.keys(modules).filter((key) => modules[key]).sort();
    const lines = [...(await Bun.file(log).text()).matchAll(/Enabled modules: \[([^\]\r\n]*)\]/gu)];
    if (lines.length !== 1) {
      throw new Error("Expected one enabled-modules report in " + log + ", got " + lines.length);
    }
    const actual = lines[0][1].split(",").map((name) => name.trim()).filter(Boolean).sort();
    if (actual.join(",") !== expected.join(",")) {
      throw new Error("Expected modules [" + expected.join(", ") + "]; got [" + actual.join(", ") + "]");
    }
    console.log("Verified " + expected.length + " enabled Storm modules against " + config);
  ' -- "$1" "$2"
}

if [[ $1 == --verify-enabled-modules ]]; then
  verify_enabled_modules "$2" "$3"
  exit
fi

image=$1
logs=${2:-$(mktemp -d)}
mkdir -p "$logs"
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
volume=the-storm-boot-check-$$
fixture=$(mktemp -d)
fixtures_jar=$repo/packages/the-storm/plugin/dist/build/libs/TheStormFixtures.jar
[[ -f $fixtures_jar ]] || {
  echo 'Build TheStormFixtures.jar with the package build first' >&2
  exit 1
}
manifest=$(docker run --rm --entrypoint cat "$image" /opt/the-storm/plugins.json)
mapfile -t plugins < <(jq -r '.plugins[].name' <<<"$manifest")
plugins+=(TheStorm MCBridge)
owned_config=$repo/packages/the-storm/server/owned/plugins/TheStorm/config.yml
# Non-secret fixture: MCBridge disables itself without a token of >= 32 chars.
bridge_token=storm-boot-check-bridge-fixture-token

cleanup() {
  docker volume rm -f "$volume" >/dev/null
  rm -rf -- "$fixture"
}
trap cleanup EXIT

fail() {
  echo "boot-check: $*" >&2
  exit 1
}

new_volume() {
  docker volume rm -f "$volume" >/dev/null
  docker volume create "$volume" >/dev/null
  # What the kubelet does for fsGroup 2000: the volume root belongs to the
  # group and is setgid, so uid 1000 with supplementary group 2000 can write.
  # Disable Docker copy-up on both mounts: remounting an empty volume would
  # otherwise replace its group with the image's /data group before chmod.
  docker run --rm --user 0:0 --mount "type=volume,src=$volume,dst=/data,volume-nocopy" \
    --entrypoint chown "$image" 1000:2000 /data
  docker run --rm --user 0:0 --mount "type=volume,src=$volume,dst=/data,volume-nocopy" \
    --entrypoint chmod "$image" 2775 /data
}

on_volume() { # run a command against the volume as the server's user
  docker run --rm --user 1000:3000 --group-add 2000 \
    --mount "type=volume,src=$volume,dst=/data,volume-nocopy" \
    --entrypoint "$1" "$image" "${@:2}"
}

boot() { # label [docker run args...]
  local label=$1 name=the-storm-boot-check-$1-$$
  shift
  docker run -d --name "$name" "$@" \
    --user 1000:3000 --group-add 2000 --read-only \
    --tmpfs /tmp:exec,uid=1000,gid=3000 \
    --cap-drop ALL --security-opt no-new-privileges \
    --mount "type=volume,src=$volume,dst=/data,volume-nocopy" \
    -v "$fixtures_jar:/plugins/TheStormFixtures.jar:ro" \
    -e EULA=TRUE -e ONLINE_MODE=FALSE -e MEMORY=3G \
    -e SPAWN_PROTECTION=0 -e STORM_BRAIN_BEARER_TOKEN=storm-boot-check-brain-token \
    -e DISCORD_BOT_TOKEN=invalid-storm-fixture-token -e DISCORD_CHANNEL_ID=1 \
    -e MC_BRIDGE_TOKEN="$bridge_token" -e MC_BRIDGE_BIND=127.0.0.1 \
    -e FLAGS_URL=http://127.0.0.1:9 -e FLAGS_DEPLOYMENT=the-storm/beta \
    -e RWF_RECORDING_SALT=storm-boot-check-recording-salt \
    "$image" >/dev/null
  local started=$SECONDS
  for _ in $(seq 1 600); do
    # Consume the log stream: grep -q can SIGPIPE docker logs under pipefail.
    docker logs "$name" 2>&1 | grep -E 'Done \([0-9.]+s\)!' >/dev/null && break
    [[ $(docker inspect -f '{{.State.Running}}' "$name") == true ]] || break
    sleep 1
  done
  local ready=$((SECONDS - started))
  docker stop -t 90 "$name" >/dev/null
  docker logs -t "$name" >"$logs/$label.log" 2>&1
  docker rm "$name" >/dev/null
  on_volume cmp /opt/the-storm/server-icon.png /data/server-icon.png || fail "$label: server icon differs from the image"
  local log=$logs/$label.log
  grep -qE 'Done \([0-9.]+s\)!' "$log" || fail "$label: server never reached Done (see $log)"
  echo "[$label] Done after ${ready}s ($(grep -oE 'Done \([0-9.]+s\)' "$log"))"
  for plugin in "${plugins[@]}"; do
    grep -qE "\[$plugin\] Enabling $plugin v" "$log" || fail "$label: $plugin never logged Enabling"
  done
  if grep -E 'Error occurred while enabling|Could not load plugin|Ambiguous plugin name' "$log"; then
    fail "$label: a plugin failed to load or enable"
  fi
  if grep -E 'Error occurred while disabling TheStorm' "$log"; then
    fail "$label: TheStorm threw an error while disabling"
  fi
  # No plugin may disable itself before Done. The deliberately malformed test
  # Discord token leaves its external bridge offline, but its module stays on.
  if awk '/Done \(/ { exit } { print }' "$log" \
    | grep -E '\] Disabling [A-Za-z0-9_-]+ v'; then
    fail "$label: a plugin disabled itself during startup"
  fi
  echo "[$label] all ${#plugins[@]} plugins enabled"
  # The exact enabled set, not a count: a production module swapped for a
  # scaffold, or a disabled one switched on, must fail here.
  verify_enabled_modules "$owned_config" "$log"
  if grep -E 'Could not prepare arenas|Could not validate shard altars|Spawn preparation failed' "$log"; then
    fail "$label: required world fixtures failed"
  fi
}

expect_patched() { # label: the patch step's values are in place
  on_volume grep -qx 'spawn-protection=0' /data/server.properties \
    || fail "$1: server.properties does not turn vanilla spawn protection off"
  # Vanilla parity: these differ from the Spigot and Paper defaults (or from the
  # old Storm overrides), so they prove each patch reached its file.
  on_volume grep -qx '    thunder-chance: 100000' /data/spigot.yml \
    || fail "$1: spigot.yml does not use vanilla thunder"
  on_volume grep -qx '      regen-exhaustion: 6.0' /data/spigot.yml \
    || fail "$1: spigot.yml does not use vanilla hunger"
  on_volume grep -A8 '^    entity-activation-range:' /data/spigot.yml | grep -x '      monsters: 0' >/dev/null \
    || fail "$1: spigot.yml still throttles inactive entities"
  on_volume grep -qx '  cooldown-when-full: false' /data/config/paper-world-defaults.yml \
    || fail "$1: paper-world-defaults.yml keeps the full-hopper cooldown"
  on_volume grep -qx '  disable-unloaded-chunk-enderpearl-exploit: false' /data/config/paper-world-defaults.yml \
    || fail "$1: paper-world-defaults.yml still drops pearls in unloaded chunks"
  on_volume grep -qx '  max-entity-collisions: 2147483647' /data/config/paper-world-defaults.yml \
    || fail "$1: paper-world-defaults.yml still caps entity collisions"
  on_volume grep -qx '  allow-piston-duplication: false' /data/config/paper-global.yml \
    || fail "$1: paper-global.yml allows piston duplication"
}

expect_bedrock() { # label: first-boot config and generated Floodgate key exist
  on_volume grep -qx 'enforce-secure-profile=false' /data/server.properties \
    || fail "$1: server.properties still requires signed chat profiles Bedrock players cannot provide"
  on_volume grep -qx '  auth-type: floodgate' /data/plugins/Geyser-Spigot/config.yml \
    || fail "$1: Geyser did not use Floodgate authentication"
  on_volume grep -qx '  port: 19132' /data/plugins/Geyser-Spigot/config.yml \
    || fail "$1: Geyser did not bind its Bedrock UDP port"
  on_volume grep -qx '    broadcast-port: 19132' /data/plugins/Geyser-Spigot/config.yml \
    || fail "$1: Geyser did not advertise the default Bedrock port"
  on_volume grep -qx '  transport: both' /data/plugins/Geyser-Spigot/config.yml \
    || fail "$1: Geyser is not speaking NetherNet beside RakNet"
  on_volume grep -qx '  webrtc-port: 19133' /data/plugins/Geyser-Spigot/config.yml \
    || fail "$1: Geyser NetherNet gameplay is not on UDP 19133"
  on_volume grep -qx '      - ipv4.ddns.sjer.red:19133' /data/plugins/Geyser-Spigot/config.yml \
    || fail "$1: Geyser is not advertising the public NetherNet address"
  on_volume test -s /data/plugins/floodgate/key.pem \
    || fail "$1: Floodgate did not create its runtime key"
}

expect_via() { # label: repository-owned ViaVersion and ViaBackwards configs are active
  on_volume grep -qx 'check-for-updates: false' /data/plugins/ViaVersion/config.yml \
    || fail "$1: ViaVersion update checks were not disabled"
  on_volume grep -qx 'send-supported-versions: true' /data/plugins/ViaVersion/config.yml \
    || fail "$1: ViaVersion is not sending supported versions in status responses"
  on_volume grep -qx '  log-blocked-joins: true' /data/plugins/ViaVersion/config.yml \
    || fail "$1: ViaVersion is not logging blocked joins"
  on_volume grep -qx '  log-text-component-conversion-errors: true' /data/plugins/ViaVersion/config.yml \
    || fail "$1: ViaVersion is not logging text component conversion errors"
  on_volume grep -qx 'ignore-1_20_5-1_21_4-click-items: true' /data/plugins/ViaVersion/config.yml \
    || fail "$1: ViaVersion is not ignoring 1.20.5-1.21.4 click items"
  on_volume grep -qx 'dialogs-via-chests: true' /data/plugins/ViaBackwards/config.yml \
    || fail "$1: ViaBackwards chest dialog fallback is not enabled"
  on_volume grep -qx 'code-of-conduct-as-dialog: true' /data/plugins/ViaBackwards/config.yml \
    || fail "$1: ViaBackwards code-of-conduct dialog is not enabled"
  on_volume grep -qx 'suppress-emulation-warnings: false' /data/plugins/ViaBackwards/config.yml \
    || fail "$1: ViaBackwards emulation warnings are suppressed"
}

expect_voicechat() { # label: repository-owned Simple Voice Chat config is active
  local props=/data/plugins/voicechat/voicechat-server.properties
  on_volume grep -qx 'port=24454' "$props" \
    || fail "$1: Simple Voice Chat did not bind UDP 24454"
  on_volume grep -qx 'voice_host=mc.ts-mc.net' "$props" \
    || fail "$1: Simple Voice Chat is not advertising mc.ts-mc.net"
  on_volume grep -qx 'enable_groups=true' "$props" \
    || fail "$1: Simple Voice Chat groups are not enabled"
  on_volume grep -qx 'force_voice_chat=false' "$props" \
    || fail "$1: Simple Voice Chat must remain optional"
  on_volume grep -qx 'allow_recording=false' "$props" \
    || fail "$1: Simple Voice Chat recording must stay disabled"
}

# ── fresh ────────────────────────────────────────────────────────────────────
new_volume
boot fresh-first
expect_bedrock fresh-first
expect_via fresh-first
expect_voicechat fresh-first

on_volume python3 -c '
import sqlite3
db = sqlite3.connect("/data/plugins/TheStorm/the-storm.db")
db.execute("CREATE TABLE boot_check (marker TEXT)")
db.execute("INSERT INTO boot_check VALUES (?)", ("survives",))
db.commit()
'
on_volume bash -c 'echo runtime >/data/plugins/TheStorm/runtime-state.txt && echo stray >/data/plugins/Stray-1.0.jar && echo stale >/data/server-icon.png'

boot fresh-offline --network none

on_volume python3 -c '
import sqlite3
row = sqlite3.connect("/data/plugins/TheStorm/the-storm.db").execute("SELECT marker FROM boot_check").fetchone()
assert row == ("survives",), row
' || fail "the-storm.db lost its data across a boot"
on_volume test -f /data/plugins/TheStorm/runtime-state.txt || fail "runtime file in plugins/TheStorm was deleted"
on_volume test ! -e /data/plugins/Stray-1.0.jar || fail "REMOVE_OLD_MODS left a stray jar"
expected=$( (
  jq -r '.plugins[].file' <<<"$manifest"
  echo TheStorm.jar
  echo MCBridge.jar
  echo TheStormFixtures.jar
) | sort)
actual=$(on_volume find /data/plugins -maxdepth 1 -name '*.jar' -printf '%f\n' | sort)
[[ $expected == "$actual" ]] || fail "/data/plugins jars differ from the image: $(diff <(echo "$expected") <(echo "$actual"))"
expect_patched fresh
expect_bedrock fresh
expect_via fresh
expect_voicechat fresh

# ── legacy ───────────────────────────────────────────────────────────────────
old=packages/homelab/src/cdk8s/config/minecraft-tsmc
rev=${LEGACY_REV:-$(git -C "$repo" log -1 --format=%H -- "$old/server.properties")^}
git -C "$repo" archive "$rev" "$old" packages/homelab/src/cdk8s/src/misc/discordsrv-config.yml \
  | tar -x -C "$fixture"
# Map it the way the old init container and itzg's /config sync did.
mkdir -p "$fixture/data"
cp -R "$fixture/$old/." "$fixture/data/"
cp "$fixture/packages/homelab/src/cdk8s/src/misc/discordsrv-config.yml" \
  "$fixture/data/plugins/DiscordSRV/config.yml"
# A retired jar placed by hand, outside the image.
echo hand-placed >"$fixture/data/plugins/HandPlaced-1.0.jar"
new_volume
docker run --rm --user 1000:3000 --group-add 2000 \
  --mount "type=volume,src=$volume,dst=/data,volume-nocopy" \
  -v "$fixture/data:/legacy:ro" --entrypoint cp "$image" -R /legacy/. /data/

boot legacy

for stale in plugins/Essentials/spawn.yml plugins/Chunky/tasks/world.properties \
  plugins/HandPlaced-1.0.jar; do
  on_volume test ! -e "/data/$stale" || fail "legacy: stale $stale is still there"
done
on_volume grep -qxF plugins/Essentials/spawn.yml /data/.the-storm-removed \
  || fail "legacy: remove.list did not record its entries in the ledger"
on_volume test -f /data/plugins/DynamicShop/Shop/SampleShop.yml \
  || fail "legacy: runtime shop data outside remove.list was deleted"
on_volume grep -q '^_version: 31$' /data/config/paper-global.yml \
  || fail "legacy: paper-global.yml was not regenerated from the 26.3 defaults"
expect_patched legacy
expect_bedrock legacy
expect_via legacy
expect_voicechat legacy

# A later release appends to remove.list: only the new entry may run. The
# spawn an admin set after the first release must survive.
on_volume bash -c 'echo "spawns: {}" >/data/plugins/Essentials/spawn.yml &&
  mkdir -p /data/plugins/BootCheck && echo stale >/data/plugins/BootCheck/stale.yml'
docker run --rm --entrypoint cat "$image" /bundle/remove.list >"$fixture/remove.list"
echo plugins/BootCheck/stale.yml >>"$fixture/remove.list"
boot legacy-relist --network none -v "$fixture/remove.list:/bundle/remove.list:ro"
on_volume test -f /data/plugins/Essentials/spawn.yml \
  || fail "legacy-relist: an entry that already ran deleted a recreated file"
on_volume test ! -e /data/plugins/BootCheck || fail "legacy-relist: the new remove.list entry did not run"
on_volume grep -qxF plugins/BootCheck/stale.yml /data/.the-storm-removed \
  || fail "legacy-relist: the new entry is missing from the ledger"
echo "boot-check passed; logs in $logs"
