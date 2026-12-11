/**
 * The Azure Front Door block that serves `textures.minecraft.net`. Two
 * workloads reach it, each on its own port:
 *
 * - BlueMap on `minecraft-tsmc-0` (`skin-download: true`) fetches the player's
 *   skin from the plain-HTTP texture URL in the Mojang profile on each join and
 *   draws it as the LiveMap marker (TCP 80, `createMinecraftTsmcEgress`).
 * - storm-stats fetches each skin PNG once over HTTPS to serve player heads
 *   same-origin (TCP 443, the `storm-stats-app-netpol` egress rule).
 *
 * Front Door moves the name between addresses in this /24; between 2026-11-25
 * and 2026-11-28 it resolved to .145, .148 and .149, and on 2026-12-09 HTTPS
 * answered from .151 and .152. The range is shared: other Mojang hosts and
 * other Front Door customers sit behind it too, so each rule opens its port to
 * more than the texture host.
 *
 * Microsoft can move the name to another block at any time, and public
 * resolvers do not agree today: some answer from 150.171.109.0/24 instead.
 * To refresh it, run `dig +short A textures.minecraft.net` a few times and
 * replace this value with the block that holds the answers.
 *
 * A stale block shows up first as an egress denial to an `external` address in
 * `bun run netpol:check minecraft-tsmc` (port 80, seconds after a player
 * joins; BlueMap then logs a failed skin download, writes no new
 * `playerheads/<uuid>.png`, and LiveMap shows the default head for that
 * player) or `bun run netpol:check storm-stats` (port 443; the head route
 * answers 502 and the stats site shows an empty head box).
 */
export const MOJANG_TEXTURES_CIDR = "150.171.110.0/24";
