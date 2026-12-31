package com.shepherdjerred.thestorm.skills.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.players.RecordedNames.RecordedName;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.nio.file.Path;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqSkillStatsReadTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  @TempDir Path directory;
  private StormDatabase database;
  private JooqSkillLevels store;
  private JooqSkillStatsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("skills.db"));
    database.migrate("skills", getClass().getClassLoader());
    store = new JooqSkillLevels(database);
    stats = new JooqSkillStatsRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void unknownPlayerHasZeroPowerLevelAndAllSkillsZero() {
    var detail = stats.detailedProgress(ALICE).join();
    assertThat(detail.powerLevel()).isZero();
    assertThat(detail.levels()).hasSize(Skill.values().length);
    assertThat(detail.levels().values()).containsOnly(0);
    assertThat(detail.experience()).hasSize(Skill.values().length);
    assertThat(detail.experience().values()).containsOnly(0L);
    assertThat(stats.knownPlayers().join()).isEmpty();
  }

  @Test
  void readsDetailedLevelsExperienceAndKnownPlayers() {
    store.award(ALICE, "Alice", Skill.MINING, 120).join();
    store.award(ALICE, "Alice", Skill.FISHING, 100).join();
    store.award(BOB, "Bob", Skill.SWORDS, 100).join();

    int miningLevel = Experience.level(120);
    int fishingLevel = Experience.level(100);
    var alice = stats.detailedProgress(ALICE).join();
    assertThat(alice.powerLevel()).isEqualTo(miningLevel + fishingLevel);
    assertThat(alice.levels())
        .containsEntry("mining", miningLevel)
        .containsEntry("fishing", fishingLevel);
    assertThat(alice.levels()).containsEntry("swords", 0);
    assertThat(alice.experience()).containsEntry("mining", 120L).containsEntry("fishing", 100L);
    assertThat(alice.experience()).containsEntry("swords", 0L);

    assertThat(stats.knownPlayers().join()).containsExactlyInAnyOrder(ALICE, BOB);
  }

  @Test
  void recordedNamesAreUndated() {
    store.award(ALICE, "Alice", Skill.MINING, 1).join();
    store.award(BOB, " ", Skill.MINING, 1).join();

    assertThat(stats.recordedNames().join())
        .containsExactlyInAnyOrder(
            new RecordedName(ALICE, "Alice", null), new RecordedName(BOB, " ", null));
  }
}
