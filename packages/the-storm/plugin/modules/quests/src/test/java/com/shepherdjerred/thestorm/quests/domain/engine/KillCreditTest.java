package com.shepherdjerred.thestorm.quests.domain.engine;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Set;
import org.junit.jupiter.api.Test;

final class KillCreditTest {

  @Test
  void naturalCreaturesCountButFarmedAndScriptedOnesDoNot() {
    assertThat(KillCredit.eligible("NATURAL", "ZOMBIE", Set.of())).isTrue();
    assertThat(KillCredit.eligible("RAID", "ZOMBIE", Set.of())).isTrue();
    for (var reason :
        Set.of("SPAWNER", "TRIAL_SPAWNER", "SPAWNER_EGG", "DISPENSE_EGG", "COMMAND", "CUSTOM")) {
      assertThat(KillCredit.eligible(reason, "ZOMBIE", Set.of())).as(reason).isFalse();
    }
    assertThat(KillCredit.eligible("NATURAL", "ZOMBIE", Set.of(KillCredit.QUEST_SPAWNED)))
        .isFalse();
    assertThat(KillCredit.eligible("NATURAL", "ZOMBIE", Set.of(KillCredit.ARENA_ENTITY))).isFalse();
  }

  @Test
  void caveSpidersCountFromSpawnersBecauseThatIsTheirOnlySource() {
    assertThat(KillCredit.eligible("SPAWNER", "CAVE_SPIDER", Set.of())).isTrue();
    assertThat(KillCredit.eligible("TRIAL_SPAWNER", "CAVE_SPIDER", Set.of())).isTrue();
    assertThat(KillCredit.eligible("SPAWNER_EGG", "CAVE_SPIDER", Set.of())).isFalse();
    assertThat(KillCredit.eligible("SPAWNER", "CAVE_SPIDER", Set.of(KillCredit.QUEST_SPAWNED)))
        .isFalse();
  }
}
