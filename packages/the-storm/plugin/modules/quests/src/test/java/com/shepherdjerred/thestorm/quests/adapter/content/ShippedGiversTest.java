package com.shepherdjerred.thestorm.quests.adapter.content;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import java.util.HashSet;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

/** The shipped quest givers are names the visit counter can store. */
final class ShippedGiversTest {

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void everyShippedQuestGiverCanBeCounted() {
    MockBukkit.mock();
    var givers = new HashSet<String>();
    ShippedContent.load().quests().values().forEach(quest -> givers.add(quest.giver()));
    givers.add(ShippedContent.config().board().npc());

    assertThat(givers)
        .hasSizeLessThanOrEqualTo(GameCounter.QUEST_GIVER_VISITS.maxSubkeys())
        .allSatisfy(giver -> assertThat(giver).matches(GameCounters.SUBKEY));
  }
}
