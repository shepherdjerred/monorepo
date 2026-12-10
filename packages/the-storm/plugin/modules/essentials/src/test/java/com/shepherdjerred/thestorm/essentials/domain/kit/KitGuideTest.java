package com.shepherdjerred.thestorm.essentials.domain.kit;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class KitGuideTest {

  static final KitItem SWORD =
      new KitItem("IRON_SWORD", 1, Optional.empty(), Map.of("sharpness", 2));
  static final KitItem PORK = new KitItem("COOKED_PORKCHOP", 16, Optional.empty(), Map.of());
  static final BookContent WELCOME = new BookContent("Welcome", "The Storm", List.of("Hi"));

  @Test
  void aOnceOnlyStarterKitListsItsItemsBooksAndTheMinigameKits() {
    var kit = new Kit(List.of(SWORD, PORK), List.of(WELCOME), Duration.ZERO, true);

    assertThat(KitGuide.lines(kit))
        .containsExactly(
            "Starter kit: every new player receives it once, on their first join.",
            "It holds iron sword (sharpness 2), 16 cooked porkchop and the book \"Welcome\".",
            "Reopen the welcome book any time with /guide.",
            "There are no other kits to claim. Minigames hand out their own: /arena kit <class> in"
                + " Mob Arena and /rwf kit <kit> in Search and Destroy (/rwf kits shows them).");
  }

  @Test
  void aKitWithoutABookDoesNotMentionTheGuide() {
    var kit = new Kit(List.of(PORK), List.of(), Duration.ZERO, false);

    assertThat(KitGuide.lines(kit))
        .startsWith(
            "Starter kit: every new player receives it on their first join.",
            "It holds 16 cooked porkchop.")
        .noneMatch(line -> line.contains("/guide"));
  }
}
