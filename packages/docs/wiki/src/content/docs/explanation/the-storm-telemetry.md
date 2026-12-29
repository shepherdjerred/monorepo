---
title: The Storm telemetry
description: Why The Storm splits game health, travel and protection telemetry across Prometheus, storm-stats, product analytics and Loki, and how that answers lag and exploit reports without asking players.
---

The Storm measures its own health and gameplay so staff can answer "was it lag?" or "how did they get there?" from data instead of from players.
Each signal goes to the store that fits its question: Prometheus for live health, storm-stats for durable gameplay history, product analytics for feature use, and Loki for the rare line a human must read.

```mermaid
flowchart LR
accTitle: The Storm telemetry flow
accDescr: The Paper plugin samples health on the main thread and serves Prometheus from its own thread. World changes and protection refusals go to the stats outbox and storm-stats, world changes also go to product analytics, and unexpected changes write a console line that Loki collects.
  Main[Main thread sample every 15 s] --> Endpoint[/metrics endpoint/]
  Counters[Core counters] --> Endpoint
  Endpoint --> Prom[(Prometheus)] --> Grafana[TSMC game health dashboard and alerts]
  Travel[World changes] --> Outbox[(Stats outbox)] --> Stats[(storm-stats)]
  Denials[Protection refusals, 5 min windows] --> Outbox
  Travel --> Analytics[(Product analytics)]
  Travel -->|unexpected only| Loki[(Loki)]
```

## Health is sampled on the main thread and served off it

Paper's tick loop is one thread, and a lag report is exactly the moment it is busy.
A scrape that waited on the main thread would fail when it matters most.
So a 15-second main-thread task copies TPS, tick times, players, pings and per-world load into an immutable snapshot.
When the survival load governor is on, that sample also records its level and the simulation distance and monster and animal caps it is applying, including each world's live values, and Prometheus exports those four numbers.
A JDK HTTP server on virtual threads renders that snapshot and the core counters ([`StatsModule`](https://github.com/shepherdjerred/monorepo/tree/main/packages/the-storm/plugin/modules/stats/src/main/java/com/shepherdjerred/thestorm/stats/StatsModule.java), [`MetricsServer`](https://github.com/shepherdjerred/monorepo/tree/main/packages/the-storm/plugin/modules/stats/src/main/java/com/shepherdjerred/thestorm/stats/adapter/http/MetricsServer.java)).
Any module can register a counter there; Flags evaluation failures and delivered-chat moderation outcomes are counted the same way, so a Flags rollout or a screening outage shows on the same scrape.

The snapshot's age is itself a metric.
When the main thread stalls, the endpoint keeps answering and the age climbs, which no tick-time gauge can show.
Most freezes end, or Paper's watchdog kills the server, before a climbing age is worth paging on.
So a one-second task also counts every gap over five seconds once the server thaws ([`MainThreadStalls`](packages/the-storm/plugin/modules/stats/src/main/java/com/shepherdjerred/thestorm/stats/app/MainThreadStalls.java)), and the alert fires on that count.
Errors holds the stack the thread was stuck on, captured when the watchdog first warns.

Counters that alerts depend on start at zero when the plugin enables, because Prometheus cannot see the first increase of a series that did not exist.

The tick-duration histogram counts completed ticks, so Grafana can show how often a tick exceeds its 50 ms budget even between health samples.
Tick-thread CPU time and node pressure put slow ticks in context. A busy tick thread points to work on that thread. High pressure can indicate competition for host resources.
New and existing chunk loads show different kinds of exploration load. Tickable block entities give another signal for farm-heavy sessions. These measurements help choose when to capture a Spark profile, which identifies the work taking time inside a tick.

## One outage is one report

The plugin calls storm-stats, Storm Account and Discord, and retries when they fail.
Logging every retry buried the outage and never reached Errors, which only takes errors.
[`DependencyHealth`](packages/the-storm/plugin/core/src/main/java/com/shepherdjerred/thestorm/core/metrics/DependencyHealth.java) counts each request by outcome and logs a warning when an outage starts, one error if it lasts, and a line when it ends.
A fault that no retry can fix, such as a missing Discord permission, is an error at once.

The exporter has no dependency beyond the JDK.
It writes the text format directly rather than shading a metrics client into the plugin jar.
The endpoint is off unless the deployment sets its bind address, because sandboxes and tests run several servers on one host.
Every game-health alert depends on that scrape, so one more alert fires when a ready server's `/metrics` target is down or missing.
Like the others, it stays quiet while the server is starting or scaled to zero.

## Server lag and network lag look different

A keepalive timeout means the client did not answer in time.
That happens when the server stops ticking or when the path to one player stalls.
The two leave different evidence:

- **Server-side:** TPS falls, tick time spikes, the sample age grows, and every online player's ping rises together.
- **Network-side:** tick health stays flat, and only some players' pings spike, often players far from the server.

The kick counter keeps Paper's kick cause, and the ping histogram covers every online player.
Together they let the [dashboard and alerts](https://github.com/shepherdjerred/monorepo/tree/main/packages/homelab/src/cdk8s/grafana) separate the two cases.
Per-player ping history also stays in storm-stats session intervals for incidents older than Prometheus retention.

## Every world change records how it happened

Paper reports almost every plugin teleport as cause `PLUGIN`.
That cannot distinguish `/spawn` from a Stargate or from a third-party command.
So travel features declare a route just before they teleport ([`TravelIntents`](https://github.com/shepherdjerred/monorepo/tree/main/packages/the-storm/plugin/core/src/main/java/com/shepherdjerred/thestorm/core/world/TravelIntents.java)).
The stats module takes that declaration when the world actually changes.

A declaration lives for 30 seconds and is consumed once.
A refused trip therefore cannot label a later one.
Essentials only declares its own route when nothing more specific already did, so a Stargate trip that runs through Essentials still reads as a Stargate.

The verdict lives in a pure classifier ([`WorldChanges`](https://github.com/shepherdjerred/monorepo/tree/main/packages/the-storm/plugin/modules/stats/src/main/java/com/shepherdjerred/thestorm/stats/domain/WorldChanges.java)).
It knows the routes the server offers into a survival overworld: a declared travel feature, a respawn, leaving the End, or a Nether portal back to the overworld the player entered from.
Anything else from survival play is unexpected.
Leaving a minigame or creative world is that world's own exit, so it is never judged.

The Nether check uses the origin the world module already saves for portal routing ([`NetherReturns`](https://github.com/shepherdjerred/monorepo/tree/main/packages/the-storm/plugin/modules/world/src/main/java/com/shepherdjerred/thestorm/world/adapter/paper/NetherReturns.java)).
Telemetry reads it before the change, so it sees the route the portal should have taken.

Unexpected changes are rare and need a place to look, so only they write a console line with both positions.
Expected travel stays counts and rows without coordinates.

## Protection refusals are counts, not events

Claims refuse thousands of actions a day, and most are the same player retrying.
Storing each refusal would bury the signal and record where players stand.
Instead, core keeps one counter keyed by action, reason and land kind ([`ProtectionDenials`](https://github.com/shepherdjerred/monorepo/tree/main/packages/the-storm/plugin/core/src/main/java/com/shepherdjerred/thestorm/core/protection/ProtectionDenials.java)).
Prometheus reads it live, and storm-stats receives the gain every five minutes.

Each refusal is counted once, by the module whose rule made it, with that rule as its reason.
Towns counts a refusal a player acts out once, such as a block they could not break, each time it happens.
Item pickups and hopper transfers are different: the server retries them every tick.
Towns therefore counts a refused pickup once per message cooldown for each player and block the item lies on.
It counts a stopped item move once per five minutes for each pair of containers and reason.
The reason names the rule, such as a claim's `private_pickup` flag, a claim `border`, or a lock's `no_placer`, `other_placer` or `other_owner`.
Earlier builds also counted every cancelled pickup and transfer in the stats module, under reason `cancelled`.
That counted each towns refusal twice and labelled other modules' item guards as protection.
Storm-stats still accepts `cancelled` so those builds' batches and stored rows stay valid.

## Public aggregates, private rows

The storm-stats site is public.
Its travel and protection views therefore show aggregates only.
Rows naming a player who took an unexpected route are served only on the staff listener, beside the other moderation evidence ([storm-stats README](https://github.com/shepherdjerred/monorepo/tree/main/packages/storm-stats/README.md)).
Product analytics receives world changes with bucketed worlds and causes, never positions.

## Related

- [The Storm AI staff](/explanation/the-storm-ai-staff/)
- [Analytics](/explanation/homelab/analytics/)
