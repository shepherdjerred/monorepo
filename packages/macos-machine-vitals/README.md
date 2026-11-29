# Machine Vitals

Machine Vitals is a native macOS 15+ menu bar app for MacBook, Karpathy, Jobs,
Windows, Torvalds, and Liskov. The menu shows current readings and puts
machines that need attention first. Open the dashboard for fleet trends, or
select a machine for current findings and CPU, memory, storage, and network detail.
Findings link to the device or live process or workload ranking that helps
investigate the reading.

## Build and install

```sh
bun run --cwd packages/macos-machine-vitals verify:macos
bun run --cwd packages/macos-machine-vitals install:macos
```

The build produces a locally signed `dist/Machine Vitals.app`. The install
command verifies, installs, and opens `~/Applications/Machine Vitals.app`.
Enable **Launch at Login** from its menu bar panel if desired.

## Data sources

- **MacBook** uses local system tools. **Karpathy** and **Jobs** use the
  corresponding SSH aliases with noninteractive authentication and pinned host keys.
- **Windows** uses the existing `desktop` OpenSSH alias on Karpathy. It needs
  both SSH hops. Handle counts and I/O rates come from Windows performance counters.
- **Torvalds and Liskov** use the tailnet Prometheus read API and existing node
  exporter and Kubernetes workload metrics. CPU I/O wait and pressure stalls
  are Linux metrics. macOS shows uninterruptible sleep counts, and Windows
  shows disk queue depth and disk busy time.

CPU in the overview represents the whole machine. macOS process CPU uses one
logical core as 100%. Windows process CPU is normalized across the machine,
and pod CPU is reported in logical cores. Network totals exclude tunnel and
virtual interfaces when the collector can identify them.

The menu bar icon flags unavailable or stale readings, a volume at 90%, and
three consecutive CPU samples at 90% or higher. It also flags elevated macOS
memory pressure, less than 5% available Windows memory, or Linux full memory
stalls of at least 1% over the sampling window. Storage I/O findings use three
distinct fresh samples of Linux full I/O stalls of at least 5%, Windows disks
at least 90% busy with queue depth of at least two, or macOS disk mean request
latency of at least 20 ms during active transfers. Device and process readings
carry separate timestamps so you can judge whether they describe the same moment.

History lives in `~/Library/Application Support/Machine Vitals/history.sqlite3`.
Host and device samples expire after 24 hours and tracked process samples after
one hour. Device history starts with the dashboard upgrade. SSH history
accumulates while the app is running and the host is reachable. Prometheus
supplies historical node summary readings when the inspector opens. Hover
over a chart or focus it and use the arrow keys for exact readings. A process
needs a start time before it can be tracked. Process tracking is read-only.
