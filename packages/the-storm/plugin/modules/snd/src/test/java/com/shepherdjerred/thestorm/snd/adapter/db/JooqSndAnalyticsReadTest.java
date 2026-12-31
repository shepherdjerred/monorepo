package com.shepherdjerred.thestorm.snd.adapter.db;

import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_KIT_OWNED;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_PLAYER_STATS;
import static com.shepherdjerred.thestorm.snd.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.players.RecordedNames.RecordedName;
import com.shepherdjerred.thestorm.snd.app.PayoutService;
import com.shepherdjerred.thestorm.snd.app.store.MatchStats;
import com.shepherdjerred.thestorm.snd.app.store.MatchStore;
import com.shepherdjerred.thestorm.snd.app.store.MatchStore.Outcome;
import com.shepherdjerred.thestorm.snd.app.store.MatchStore.PayoutStatus;
import com.shepherdjerred.thestorm.snd.app.store.MatchStore.PlayerRow;
import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead;
import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead.KitStatsRow;
import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead.MapSummaryRow;
import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead.MatchPlayerSummary;
import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead.PlayerRwfExtras;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.testing.Samples;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Verifies {@link JooqSndAnalyticsRead} against a real temporary SQLite database. */
final class JooqSndAnalyticsReadTest {

  private static final UUID ALICE = Samples.ALICE.uuid();
  private static final UUID BOB = Samples.BOB.uuid();
  private static final UUID CAROL = Samples.CAROL.uuid();

  @TempDir Path directory;
  private StormDatabase database;
  private JooqMatchStore matches;
  private JooqSndAnalyticsRead analytics;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("rwf", getClass().getClassLoader());
    matches = new JooqMatchStore(database);
    analytics = new JooqSndAnalyticsRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static PlayerRow playerRow(UUID matchId, UUID player, TeamColor team, String kit) {
    return new PlayerRow(
        matchId,
        player,
        team,
        kit,
        player.equals(ALICE) ? 4 : 2,
        1,
        team == TeamColor.RED ? Outcome.WIN : Outcome.LOSE,
        PayoutService.CURRENCY,
        100,
        PayoutStatus.PAID,
        100);
  }

  private static MatchStats.PlayerLine aliceLine(String kit, MatchStats.Result result, int arms) {
    return new MatchStats.PlayerLine(
        ALICE,
        "Alice",
        kit,
        result,
        4,
        2,
        1,
        false,
        3,
        42.6,
        18.2,
        arms,
        1,
        1,
        5,
        12,
        7,
        2,
        Duration.ofMinutes(2),
        200.0,
        0,
        false);
  }

  private static MatchStats.PlayerLine bobLine(String kit, MatchStats.Result result, int defuses) {
    return new MatchStats.PlayerLine(
        BOB,
        "Bob",
        kit,
        result,
        2,
        1,
        1,
        false,
        1,
        19.4,
        35.8,
        0,
        defuses,
        0,
        3,
        8,
        3,
        1,
        Duration.ofSeconds(95),
        140.0,
        0,
        false);
  }

  private void grantKit(UUID player, String kit) {
    database
        .write(dsl ->
            dsl.insertInto(SND_KIT_OWNED)
                .set(SND_KIT_OWNED.PLAYER, player.toString())
                .set(SND_KIT_OWNED.KIT, kit)
                .set(SND_KIT_OWNED.ACQUIRED_AT, T0.toEpochMilli())
                .set(SND_KIT_OWNED.SOURCE, "PURCHASE")
                .execute())
        .join();
  }

  private UUID recordMatch(String mapId, int offsetSec, Optional<TeamColor> winner) {
    var id = UUID.randomUUID();
    var started = T0.plusSeconds(offsetSec);
    var ended = started.plusSeconds(180);
    var aliceWon = winner.filter(color -> color == TeamColor.RED).isPresent();
    var aliceResult =
        winner.isEmpty()
            ? MatchStats.Result.NONE
            : (aliceWon ? MatchStats.Result.WIN : MatchStats.Result.LOSS);
    var bobResult =
        winner.isEmpty()
            ? MatchStats.Result.NONE
            : (aliceWon ? MatchStats.Result.LOSS : MatchStats.Result.WIN);
    var aliceKit = offsetSec == 0 ? "longbow" : "trooper";
    var endReason = winner.isEmpty() ? "DRAW" : "LAST_TEAM_STANDING";
    matches
        .record(
            new MatchStore.MatchRow(id, mapId, started, ended, winner, 2, 4),
            List.of(
                playerRow(id, ALICE, TeamColor.RED, aliceKit),
                playerRow(id, BOB, TeamColor.BLUE, "trooper")),
            Optional.of(
                new MatchStats(
                    new MatchStats.Details(
                        7L, Duration.ofMinutes(3), endReason, Optional.empty(), "hash"),
                    List.of(aliceLine(aliceKit, aliceResult, 2), bobLine("trooper", bobResult, 1)),
                    List.of())))
        .join();
    return id;
  }

  @Test
  void emptyDatabaseReturnsZeroExtrasEmptyListsAndEmptyKnownPlayers() {
    assertThat(analytics.playerExtras(ALICE).join())
        .isEqualTo(new PlayerRwfExtras(0, 0, 0, 0L, 0, 0, 0));
    assertThat(analytics.kitStats(ALICE).join()).isEmpty();
    assertThat(analytics.mapSummaries().join()).isEmpty();
    assertThat(analytics.recentMatches(10).join()).isEmpty();
    assertThat(analytics.matchDetail(UUID.randomUUID()).join()).isEmpty();
    assertThat(analytics.knownPlayers().join()).isEmpty();
  }

  @Test
  void playerExtrasAndKitStatsAggregateAcrossMatchesAndOwnedKits() {
    recordMatch("training-yard", 0, Optional.of(TeamColor.RED));
    recordMatch("training-yard", 300, Optional.of(TeamColor.BLUE));
    recordMatch("castle", 600, Optional.of(TeamColor.RED));
    grantKit(ALICE, "longbow");
    grantKit(ALICE, "pyro");

    assertThat(analytics.playerExtras(ALICE).join())
        .isEqualTo(new PlayerRwfExtras(6, 3, 3, 128L, 36, 21, 2));

    assertThat(analytics.kitStats(ALICE).join())
        .containsExactly(
            new KitStatsRow("trooper", 2, 1, 1, 8, 4, 2, 3, 240_000L),
            new KitStatsRow("longbow", 1, 1, 0, 4, 2, 1, 3, 120_000L));

    assertThat(analytics.knownPlayers().join()).containsExactlyInAnyOrder(ALICE, BOB);
  }

  @Test
  void mapSummariesAvoidJoinFanOutAndHandleLegacyNullDuration() {
    recordMatch("training-yard", 0, Optional.of(TeamColor.RED));
    recordMatch("training-yard", 300, Optional.of(TeamColor.BLUE));
    var legacyMatchId = UUID.randomUUID();
    matches
        .record(
            new MatchStore.MatchRow(
                legacyMatchId,
                "training-yard",
                T0.plusSeconds(600),
                T0.plusSeconds(720),
                Optional.empty(),
                1,
                0),
            List.of(
                new PlayerRow(
                    legacyMatchId,
                    CAROL,
                    TeamColor.RED,
                    "trooper",
                    3,
                    0,
                    Outcome.STOPPED,
                    PayoutService.CURRENCY,
                    0,
                    PayoutStatus.NONE,
                    0)))
        .join();
    recordMatch("castle", 900, Optional.of(TeamColor.RED));

    assertThat(analytics.mapSummaries().join())
        .containsExactly(
            new MapSummaryRow("training-yard", 3, 1, 1, 1, 160_000L, 15, 4, 4),
            new MapSummaryRow("castle", 1, 1, 0, 0, 180_000L, 6, 2, 2));
  }

  @Test
  void recentMatchesAndMatchDetailResolveNamesAndFallbackToUuid() {
    var older = recordMatch("training-yard", 0, Optional.of(TeamColor.RED));
    var newer = UUID.randomUUID();
    matches
        .record(
            new MatchStore.MatchRow(
                newer, "castle", T0.plusSeconds(500), T0.plusSeconds(620), Optional.empty(), 1, 2),
            List.of(
                new PlayerRow(
                    newer,
                    CAROL,
                    TeamColor.BLUE,
                    "pyro",
                    1,
                    1,
                    Outcome.LEFT,
                    PayoutService.CURRENCY,
                    0,
                    PayoutStatus.NONE,
                    0)))
        .join();

    assertThatIllegalArgumentException().isThrownBy(() -> analytics.recentMatches(0));

    var recent = analytics.recentMatches(2).join();
    assertThat(recent)
        .extracting(SndAnalyticsRead.MatchSummary::matchId)
        .containsExactly(newer, older);

    var legacySummary = recent.getFirst();
    assertThat(legacySummary.durationMs()).isEqualTo(120_000L);
    assertThat(legacySummary.winnerTeam()).isNull();
    assertThat(legacySummary.endReason()).isNull();
    assertThat(legacySummary.players())
        .containsExactly(
            new MatchPlayerSummary(
                CAROL,
                CAROL.toString(),
                "BLUE",
                "pyro",
                "LEFT",
                1,
                1,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                0L,
                0L));

    var detail = analytics.matchDetail(older).join().orElseThrow();
    assertThat(detail.mapId()).isEqualTo("training-yard");
    assertThat(detail.winnerTeam()).isEqualTo("RED");
    assertThat(detail.endReason()).isEqualTo("LAST_TEAM_STANDING");
    assertThat(detail.humansCount()).isEqualTo(2);
    assertThat(detail.botsCount()).isEqualTo(4);
    assertThat(detail.players())
        .containsExactly(
            new MatchPlayerSummary(
                BOB, "Bob", "BLUE", "trooper", "LOSE", 2, 1, 1, 19, 36, 0, 1, 0, 1, 3, 8, 3, 1,
                95_000L, 100L),
            new MatchPlayerSummary(
                ALICE, "Alice", "RED", "longbow", "WIN", 4, 1, 2, 43, 18, 2, 1, 1, 3, 5, 12, 7, 2,
                120_000L, 100L));
  }

  @Test
  void recordedNamesComeFromPlayerStatsAndAreUndated() {
    recordMatch("training-yard", 0, Optional.of(TeamColor.RED));
    database
        .write(dsl ->
            dsl.update(SND_PLAYER_STATS)
                .set(SND_PLAYER_STATS.NAME, " ")
                .where(SND_PLAYER_STATS.PLAYER.eq(BOB.toString()))
                .execute())
        .join();

    assertThat(analytics.recordedNames().join())
        .containsExactlyInAnyOrder(
            new RecordedName(ALICE, "Alice", null), new RecordedName(BOB, " ", null));
  }
}
