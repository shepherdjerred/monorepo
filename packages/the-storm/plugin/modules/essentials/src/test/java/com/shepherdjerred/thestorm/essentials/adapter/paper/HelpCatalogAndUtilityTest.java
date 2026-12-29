package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.commands.CommandAudience;
import com.shepherdjerred.thestorm.core.commands.CommandCatalog;
import com.shepherdjerred.thestorm.core.commands.CommandEntry;
import com.shepherdjerred.thestorm.essentials.app.ConnectionLatency;
import java.util.List;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

final class HelpCatalogAndUtilityTest {

  private final CommandCatalog catalog =
      CatalogCommands.load(getClass().getClassLoader()).catalog();

  /** A player without the identity rollout: player commands only. */
  private static boolean player(CommandEntry entry) {
    return entry.audience() == CommandAudience.PLAYER
        && !HelpCatalog.IDENTITY.contains(entry.name());
  }

  private static List<String> plain(List<Component> lines) {
    return lines.stream().map(PlainTextComponentSerializer.plainText()::serialize).toList();
  }

  @Test
  void overviewListsCategoriesWithDocsAndTheAllCommandsPage() {
    var lines = HelpCatalog.render(catalog, HelpCatalogAndUtilityTest::player, "", 1);

    assertThat(plain(lines)).first().asString().contains("The Storm Command Guide");
    assertThat(plain(lines))
        .anySatisfy(line -> assertThat(line).startsWith("  /help travel — ").endsWith("[docs]"))
        .noneSatisfy(line -> assertThat(line).contains("/help staff"))
        .last()
        .asString()
        .isEqualTo("[Help]: Every command: https://docs.ts-mc.net/commands/all/");
    var travel =
        lines.stream()
            .filter(line ->
                PlainTextComponentSerializer.plainText().serialize(line).contains("/help travel"))
            .findFirst()
            .orElseThrow();
    assertThat(travel.children())
        .extracting(Component::clickEvent)
        .contains(ClickEvent.openUrl("https://docs.ts-mc.net/commands/travel/"));
  }

  @Test
  void aCategoryListsItsCommandsAndLinksItsPage() {
    assertThat(plain(HelpCatalog.render(catalog, HelpCatalogAndUtilityTest::player, "travel", 1)))
        .contains("  /spawn — Return to spawn. (/hub, /lobby)")
        .last()
        .asString()
        .isEqualTo("  More: https://docs.ts-mc.net/commands/travel/");
  }

  @Test
  void aCommandOrAliasShowsItsGuideAndSearchLink() {
    var lines = plain(HelpCatalog.render(catalog, HelpCatalogAndUtilityTest::player, "/lobby", 1));

    assertThat(lines.getFirst()).isEqualTo("[Help]: /spawn — Return to spawn.");
    assertThat(lines.getLast()).isEqualTo("  More: https://docs.ts-mc.net/commands/all/?q=spawn");
    assertThat(
            plain(HelpCatalog.render(catalog, HelpCatalogAndUtilityTest::player, "?", 1))
                .getFirst())
        .startsWith("[Help]: /help — ");
  }

  @Test
  void hiddenCommandsAndStaffStayHidden() {
    assertThat(
            plain(HelpCatalog.render(catalog, HelpCatalogAndUtilityTest::player, "fly", 1))
                .getFirst())
        .startsWith("[Help]: Unknown topic 'fly'");
    assertThat(
            plain(HelpCatalog.render(catalog, HelpCatalogAndUtilityTest::player, "staff", 1))
                .getFirst())
        .startsWith("[Help]: Unknown topic 'staff'");
    assertThat(HelpCatalog.topics(catalog, HelpCatalogAndUtilityTest::player))
        .contains("travel", "warp", "trash", "afk")
        .doesNotContain("staff", "fly", "setwarp", "invsee");
  }

  @Test
  void staffSeeAPagedStaffCategory() {
    Predicate<CommandEntry> staff = entry -> true;

    var first = plain(HelpCatalog.render(catalog, staff, "staff", 1));
    assertThat(first.getFirst()).startsWith("[Help]: Staff & Moderation (page 1/");
    assertThat(first).hasSize(HelpCatalog.STAFF_PAGE_SIZE + 2).last().asString().contains("[Next]");
    assertThat(plain(HelpCatalog.render(catalog, staff, "", 1)))
        .anySatisfy(line -> assertThat(line).startsWith("  /help staff — "));
    assertThat(plain(HelpCatalog.render(catalog, staff, "kick", 1)))
        .first()
        .asString()
        .startsWith("[Help]: /kick — ");
    assertThat(HelpCatalog.topics(catalog, staff)).contains("staff", "fly", "setwarp");
  }

  @Test
  void pingDistinguishesWaitingFreshAndOldRepliesAndShowsTheRecentTimeoutCode() {
    assertThat(PlayerUtilityCommands.pingDetail(new ConnectionLatency.Reading(null, null)))
        .isEqualTo("Waiting for the first reply");
    assertThat(
            PlayerUtilityCommands.pingDetail(
                new ConnectionLatency.Reading(new ConnectionLatency.Reply(111, 250), null)))
        .isEqualTo("111 ms · reply 250 ms ago");
    assertThat(
            PlayerUtilityCommands.pingDetail(
                new ConnectionLatency.Reading(
                    new ConnectionLatency.Reply(111, 3_000), "012345ABCDEF")))
        .isEqualTo("Last reply 3s ago · then 111 ms · Recent timeout report 012345ABCDEF");
  }

  @Test
  void playtimeDurationFormatsCleanly() {
    assertThat(PlayerUtilityCommands.formatDuration(-5)).isEqualTo("0s");
    assertThat(PlayerUtilityCommands.formatDuration(42)).isEqualTo("42s");
    assertThat(PlayerUtilityCommands.formatDuration(125)).isEqualTo("2m 5s");
    assertThat(PlayerUtilityCommands.formatDuration(7384)).isEqualTo("2h 3m");
  }
}
