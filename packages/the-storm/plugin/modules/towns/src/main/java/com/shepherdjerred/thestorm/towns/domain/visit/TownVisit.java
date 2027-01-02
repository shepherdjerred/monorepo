package com.shepherdjerred.thestorm.towns.domain.visit;

import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.util.Set;
import java.util.UUID;

/** Someone spending time in a town they don't belong to. */
public record TownVisit(UUID town, UUID visitor) {

  /**
   * A town with fewer visitors in a week is never counted up, since it could give away who came.
   */
  public static final int MIN_VISITORS = 5;

  /**
   * The accounts storm-stats leaves out of every count: the server owner and a server-list monitor.
   * It can't do that here, because it only gets a total. {@code excludedPlayers} in its ingest
   * contract has the same list.
   */
  public static final Set<UUID> EXCLUDED_PLAYERS =
      Set.of(
          UUID.fromString("807ed616-a77d-4a4a-9a0f-b3932ed1bbee"),
          UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0"));

  private static final ZoneId PACIFIC = ZoneId.of("America/Los_Angeles");

  /** The Monday of the Pacific week {@code at} is in. */
  public static LocalDate weekOf(Instant at) {
    return at.atZone(PACIFIC)
        .toLocalDate()
        .with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
  }

  /**
   * Whether {@code player} being in {@code town} is a visit. A camp has none, since most are one
   * person's home, and nor does a historical town nobody runs.
   */
  public static boolean counts(Town town, UUID player) {
    return !town.isCamp()
        && !town.historicalCustody()
        && !town.members().containsKey(player)
        && !EXCLUDED_PLAYERS.contains(player);
  }
}
