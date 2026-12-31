package com.shepherdjerred.thestorm.stats.app.details;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.economy.adapter.db.JooqEconomyStatsRead;
import com.shepherdjerred.thestorm.skills.adapter.db.JooqSkillLoadoutStore;
import com.shepherdjerred.thestorm.skills.adapter.db.JooqSkillStatsRead;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import com.shepherdjerred.thestorm.stats.app.DetailsWire;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class SkillDetailsTest {
  private static final UUID ALICE = new UUID(0x4000L, 1);
  private static final UUID BOB = new UUID(0x4000L, 2);
  private static final Instant NOW = Instant.parse("2026-12-31T12:00:00Z");

  @TempDir Path directory;
  private StormDatabase database;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("skills.db"));
    database.migrate("economy", JooqEconomyStatsRead.class.getClassLoader());
    database.migrate("skills", JooqSkillStatsRead.class.getClassLoader());
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void aPlayerWhoClearedEveryChoiceStillHasARow() {
    var loadouts = new JooqSkillLoadoutStore(database, () -> NOW);
    loadouts
        .save(ALICE, Skill.MINING, new SkillLoadout(null, "example_first", "example_second"))
        .join();
    loadouts
        .save(ALICE, Skill.AXES, new SkillLoadout("example_active", "example_third", null))
        .join();
    loadouts.save(BOB, Skill.MINING, new SkillLoadout(null, "example_first", null)).join();
    loadouts.save(BOB, Skill.MINING, SkillLoadout.empty()).join();

    assertThat(details().streams().getFirst().read().get().join())
        .extracting(DetailStream.Row::value)
        .isEqualTo(
            List.of(
                new DetailsWire.Specializations(
                    ALICE.toString(),
                    List.of(
                        new DetailsWire.SkillSpecialization("axes", "example_third", null),
                        new DetailsWire.SkillSpecialization(
                            "mining", "example_first", "example_second"))),
                new DetailsWire.Specializations(BOB.toString(), List.of())));
  }

  @Test
  void promotionsStartWithThePacificYear2026AndKeepOldTrackNames() {
    pay(1, ALICE, "track:mechanic:1", "2026-01-01T07:59:59.999Z");
    pay(2, ALICE, "track:engineer:2", "2026-01-01T08:00:00Z");
    pay(3, ALICE, "track-refund:engineer:2", "2026-02-01T00:00:00Z");
    pay(4, BOB, "shop:example", "2026-02-01T00:00:00Z");
    pay(5, BOB, "track:governor:1", "2026-03-01T00:00:00Z");

    assertThat(promotions())
        .containsExactly(
            promotion(
                2, ALICE, new DetailsWire.TrackLevel("engineer", 2, 200, "2026-01-01T08:00:00Z")),
            promotion(
                5, BOB, new DetailsWire.TrackLevel("governor", 1, 500, "2026-03-01T00:00:00Z")));
  }

  @Test
  void everyPageOfTheLedgerIsRead() {
    int count = SkillDetails.LEDGER_PAGE * 2 + 1;
    for (int id = 1; id <= count; id++) {
      pay(id, ALICE, "track:mechanic:1", "2026-03-01T00:00:00Z");
    }

    assertThat(promotions())
        .hasSize(count)
        .extracting(DetailsWire.TrackPromotion::ledgerId)
        .doesNotHaveDuplicates()
        .isSorted();
  }

  private SkillDetails details() {
    return new SkillDetails(
        Optional.of(new JooqSkillStatsRead(database)),
        Optional.of(new JooqEconomyStatsRead(database)));
  }

  private List<DetailsWire.TrackPromotion> promotions() {
    return details().streams().getLast().read().get().join().stream()
        .map(row -> (DetailsWire.TrackPromotion) row.value())
        .toList();
  }

  private static DetailsWire.TrackPromotion promotion(
      long id, UUID player, DetailsWire.TrackLevel reached) {
    return new DetailsWire.TrackPromotion(id, player.toString(), reached);
  }

  /** A payment of a hundred crystals per ledger id. */
  private void pay(long id, UUID player, String reason, String at) {
    database
        .write(dsl ->
            dsl.execute(
                "INSERT INTO economy_ledger (id, from_kind, from_id, to_kind, to_id, currency, amount, reason, at) VALUES (?, 'player', ?, 'server', 'server', 'crystals', ?, ?, ?)",
                id,
                player.toString(),
                id * 100,
                reason,
                Instant.parse(at).toEpochMilli()))
        .join();
  }
}
