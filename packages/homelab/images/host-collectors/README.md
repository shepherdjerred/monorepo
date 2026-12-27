# host-collectors

Pre-baked Debian Trixie runtime image for the privileged host textfile collector DaemonSets (`nvme-metrics`, `smartctl`, `zfs-snapshots`, `zfs-zpool`).

Ships `nvme-cli`, `smartmontools`, `zfsutils-linux`, `bash`, `gawk`, `python3`, and `python3-prometheus-client` pinned via `ci/scripts/apt-snapshot.sh`, eliminating all in-cluster runtime `apk add` and `pip install` calls.
