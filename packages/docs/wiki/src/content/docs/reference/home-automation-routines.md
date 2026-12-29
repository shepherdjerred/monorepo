---
title: Home automation routines
description: Triggers, timings, guards, and parameters for every household routine the worker runs.
sidebar:
  order: 4
---

Parameters for the presence-driven and wall-clock routines. Source:
[`src/workflows/ha/`](https://github.com/shepherdjerred/monorepo/tree/main/packages/temporal/src/workflows/ha).

## Pet-care alerts

The event bridge signals the singleton `petCareAlerts` workflow for changes to
the raw pet-care sensors. Temporal applies these holds and delivers each
incident to Home Assistant, Jerred’s iPhone, and Alertmanager.

| Sensor condition             | Hold   |
| ---------------------------- | ------ |
| Litter-Robot problem         | 5 min  |
| Litter-Robot stalled         | 45 min |
| Either PetLibro feeder issue | 5 min  |
| Fountain water below 650 mL  | 15 min |
| Fountain operation problem   | 5 min  |

Only a confirmed `off` state resolves an incident. Unknown or unavailable
state cancels a pending hold and preserves an active incident.

## Presence routines

| Routine                    | Trigger                                 | Settle             | Presence guard                                | Actions                                                                                                |
| -------------------------- | --------------------------------------- | ------------------ | --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `welcome-home`             | any arrival                             | 90 s               | first arrival to empty house for the greeting | greeting, dock running vacuums, adaptive living-room lights, entry lights after sunset, seasonal music |
| `leaving-home`             | last departure                          | 90 s               | house must be empty                           | notification, pause playing media players, all lights off with per-light verification, vacuum run      |
| `reconcile-lock`           | every presence edge                     | rolling 90 s       | reads live occupancy                          | deadbolt, only when current ≠ desired                                                                  |
| `reconcile-climate`        | every presence edge                     | rolling 90 s       | reads live occupancy                          | bedroom, living-room, and office heat for the current clock                                            |
| `reconcile-christmas-tree` | presence edge or tree light `on -> off` | 90 s / 2 s (`off`) | reads live occupancy + feature flag           | keeps `light.festavia_string_lights_1` on 24/7 with shuffled Hue scenes when home                      |

"Away" depends on the routine. Source:
[`presence.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/shared/infra/presence.ts).

| Person state               | Vacuum, arrival, departure, and occupied-heat off | `reconcile-lock` |
| -------------------------- | ------------------------------------------------- | ---------------- |
| `home`                     | home                                              | home             |
| `not_home` or a named zone | away                                              | away             |
| `unknown` or `unavailable` | home                                              | away             |

The household resident is `person.jerred`. Presence routines do not read any other person.

`reconcile-lock`, `reconcile-climate`, and `reconcile-christmas-tree` are
singletons. Every resident presence transition does a `signalWithStart` on each
fixed workflow ID, and each signal restarts that workflow's quiet window.
Neither `welcome-home` nor `leaving-home` touches the lock or the heat.
`reconcile-christmas-tree` is gated by the `home-christmas-tree-enabled` flag
and shuffles across dynamic Hue scenes (`hue.activate_scene` with
`dynamic: true` on `scene.christmas_tree_jolly`,
`scene.christmas_tree_nutcracker`, and `scene.christmas_tree_under_the_tree`)
plus Bright warm white (`2732 K`, 100% brightness) whenever it turns the tree
back on. When `home-christmas-tree-enabled` is on, `welcome-home` (first
arrival to an empty house between `07:00` and `22:00` Pacific, when no media
player is already playing) also groups all available indoor Sonos speakers at
8% volume and starts a recency-weighted random Apple Music holiday playlist
(zero back-to-back repeats, strongly favoring unplayed playlists, using recent
`welcomeHome` workflow memos) with shuffle enabled. On departure,
`leaving-home` pauses every currently playing `media_player` (deduplicating
grouped Sonos followers to pause only the coordinator).

## Adaptive lighting and Hue controllers

Adaptive Lighting is declared in Home Assistant's
[`configuration.yaml`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/config/homeassistant/configuration.yaml)
as three disjoint bulb-only instances (no duplicate groups, Christmas tree
excluded, `brightness_mode: tanh`, `take_over_control_mode: pause_changed`,
3-hour manual-control auto-reset):

| Instance      | Bulbs                                          | Color (day → night) | Brightness (day → night) | Notes                                                                            |
| ------------- | ---------------------------------------------- | ------------------- | ------------------------ | -------------------------------------------------------------------------------- |
| `Indoors`     | Living Room (Bronze, Signe), Office (R&B, CB2) | 5500 K → 2500 K     | 100% → 35%               | Manual brightness tweaks preserve color adaptation                               |
| `TV Ambiance` | `TV Strip`, `Console light strip`              | 5500 K → 2500 K     | 100% → 35%               | Paused automatically when `binary_sensor.tv_entertainment_configuration` is `on` |
| `Bedroom`     | `Bedroom left lamp`, `Bedroom Right lamp`      | 5500 K → 2200 K     | 100% → 20%               | Sleep mode at 5% / 2000 K                                                        |

The Temporal HA event bridge
([`hue-lighting.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/event-bridge/hue-lighting.ts))
handles Hue Sync pause/resume and all Hue switches directly over HA REST:

- **3 Hue Dimmer Switches** (`Office`, `Bedroom wall`, `Bedroom bedside`): Btn 1 short = Adaptive On (clears manual control), Btn 1 long = Full Bright (`100% / 4000 K`), Btn 2/3 = ±15% brightness (with hold repeat), Btn 4 = Off.
- **Living Room Tap Dial**: Btn 1 = Adaptive On, Btn 2 = Cozy Dim (`25% / 2400 K`), Btn 3 = Full Bright (`100% / 4000 K`), Btn 4 = Off (leaves Christmas Tree alone), Rotary = proportional brightness step; skips TV strips while Hue Sync is active.
- **Hue Smart Buttons 1–2**: Toggle Bedroom (`1`) and Living Room (`2`, Hue-Sync-aware, excludes Christmas Tree) with Adaptive On / Off (long press on `1` toggles Bedroom sleep mode).
- **Hue Smart Button 3**: Short press starts the Audi, hold stops it, and the result is sent as a notification.

Buttons act on press, because Hue delivers the release about a second later.
Smart Buttons 1 and 3 wait for release, so that a hold toggles sleep mode or
stops the car without also triggering the short press.

## Good morning

One clock every day. Weekday and weekend schedules share it.

| Phase   | Time  | Guard                                                 | Actions                                                       |
| ------- | ----- | ----------------------------------------------------- | ------------------------------------------------------------- |
| Preheat | 07:00 | nobody home → skip; indoor ≤ 20 °C or outdoor ≤ 15 °C | bathroom floor to 30 °C, in presence-checked 15-minute chunks |
| Wake    | 08:00 | nobody home → skip                                    | notification, bedroom music with volume ramp, dim scene       |
| Get-up  | 08:15 | nobody home → skip                                    | brighten room, join bathroom speaker to the music group       |

The floor turns off at 09:00. Wake re-asserts floor heat, so it still runs if
preheat was skipped. Outdoor temperature comes from Open-Meteo; Home Assistant
has no weather integration.

## Occupied heat

The occupied heat schedule controls `climate.bedroom`, `climate.living_room`, and
`climate.office`. Guest room, guest bath, and the main bathroom floor stay on
their own controls. See [`climate-policy.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/workflows/ha/climate-policy.ts).

Setpoints apply when Jerred is home. Times are Pacific.

| Time        | Bedroom    | Living room | Office     |
| ----------- | ---------- | ----------- | ---------- |
| 00:00–07:00 | 19 °C heat | heat off    | heat off   |
| 07:00–12:00 | 21 °C heat | 21 °C heat  | heat off   |
| 12:00–24:00 | 21 °C heat | 21 °C heat  | 23 °C heat |

| Condition                             | Action                      |
| ------------------------------------- | --------------------------- |
| Jerred confirmed away                 | heat off in all three rooms |
| Mode is `cool`                        | leave mode as-is            |
| Already in heat at the phase setpoint | no service call             |

Bedroom and living-room units enter heat when the room is below its setpoint
or the outdoor temperature is at or below 18 °C. A unit in heat follows the
clock even if the outdoor reading from Open-Meteo at `zone.home` is unavailable.
The office thermostat uses the scheduled setpoint regardless of outdoor temperature.

| Schedule id             | Time  | Workflow               |
| ----------------------- | ----- | ---------------------- |
| `climate-sleep-setback` | 00:00 | `applyClimateSchedule` |
| `climate-day-start`     | 07:00 | `applyClimateSchedule` |
| `climate-wake-reassert` | 08:00 | `applyClimateSchedule` |
| `climate-office-start`  | 12:00 | `applyClimateSchedule` |

`climate-wake-reassert` repeats the 07:00 decision when midnight or the day
start was skipped. The noon schedule updates the office alone. Presence edges
use `reconcile-climate` in the table above.

## Vacuum

| Routine                  | Times               | Guard         |
| ------------------------ | ------------------- | ------------- |
| `run-vacuum-if-not-home` | 08:00, 11:00, 16:00 | everyone away |

Starts idle or docked units, then verifies concurrently that they began
cleaning. An anomalous unit state throws non-retryably.

## Sleep routines

Started by the authenticated Temporal sleep webhook, not Home Assistant.

| Routine       | Default | Range        | Actions                                                         |
| ------------- | ------- | ------------ | --------------------------------------------------------------- |
| `good-night`  | —       | once per day | dim bedroom if lit, sleep playlist with a nine-step volume ramp |
| `sleep-music` | 180 min | 1–1440 min   | bedroom speaker to 10%, play sleep favorite, stop at deadline   |
| `sleep-ac`    | 120 min | 1–1440 min   | `climate.bedroom` to 24 °C cooling, off at deadline             |

`good-night` has no presence guard: an explicit user action is its own
authorization.

### Sleep webhook

| Endpoint                                           | Body                             |
| -------------------------------------------------- | -------------------------------- |
| `POST https://temporal-sleep.sjer.red/sleep/music` | `{ "duration_hours": <number> }` |
| `POST https://temporal-sleep.sjer.red/sleep/ac`    | `{ "duration_hours": <number> }` |

Headers: `Authorization: Bearer <SleepWebhookToken>` and
`Content-Type: application/json`.

The webhook converts hours to minutes and rounds, then restarts the fixed
workflow ID when a new invocation arrives.

## Audi remote start

Home Assistant runs `audiconnect` with a checked-in patch that adds pairing and
signs engine-start requests.

| Action                          | Effect                                                                    |
| ------------------------------- | ------------------------------------------------------------------------- |
| `audiconnect.pair_remote_start` | returns a six-digit number to confirm on the car's screen, once per car   |
| `audiconnect.start_engine`      | starts the engine; needs the pairing and the S-PIN set in the integration |
| `audiconnect.stop_engine`       | stops an engine that was started remotely                                 |

The car must be locked with its parking brake set. On the S4, a start with the
brake off fails with `shifterNotinPositionP`, even in Park.

The pairing key and device ID live in Home Assistant's private storage. Nothing
starts the engine on a schedule.

## Related

- [How to build the sleep Shortcut](/how-to/build-the-sleep-shortcut/)
- [Event-driven surfaces](/explanation/temporal/event-surfaces/) — how presence
  events reach the worker
