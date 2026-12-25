package com.shepherdjerred.thestorm.snd.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.hud.TabFrameOwner;
import com.shepherdjerred.thestorm.snd.SndHarness;
import java.nio.file.Path;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** The match's tab list: every team's numbers, but only the viewer's own team's kits. */
final class MatchTabTest {

  @TempDir Path directory;

  private static String plain(Component text) {
    return PlainTextComponentSerializer.plainText().serialize(text);
  }

  @Test
  void theHeaderCountsTheTeamsAndTheFooterListsOnlyTheViewersTeam() {
    try (var harness = SndHarness.start(directory)) {
      var alice = harness.loadedPlayer("Alice");
      var frames = harness.services.require(TabFrameOwner.class);
      harness.enter(alice);
      assertThat(frames.owns(alice.getUniqueId())).as("no teams in the lobby").isFalse();

      harness.goLive(alice);

      assertThat(frames.owns(alice.getUniqueId())).isTrue();
      assertThat(plain(MatchTab.header(harness.snapshot())))
          .isEqualTo(
              "Search and Destroy\nRed Team  4/4 alive  0 kills\nBlue Team  4/4 alive  0 kills");
      var team = harness.combatant(alice).team().orElseThrow();
      var footer = plain(MatchTab.footer(harness.snapshot(), team));
      assertThat(footer).startsWith(team.displayName() + "\n");
      for (var member : harness.snapshot().combatants()) {
        assertThat(footer.contains(member.name() + "  "))
            .isEqualTo(member.team().filter(team::equals).isPresent());
      }

      alice.setHealth(0);
      harness.until(() -> !harness.combatant(alice).alive());
      assertThat(plain(MatchTab.header(harness.snapshot())))
          .contains(team.displayName() + "  3/4 alive");
      assertThat(plain(MatchTab.footer(harness.snapshot(), team)).lines().toList().getLast())
          .as("the dead come last")
          .startsWith("Alice  ");
    }
  }
}
