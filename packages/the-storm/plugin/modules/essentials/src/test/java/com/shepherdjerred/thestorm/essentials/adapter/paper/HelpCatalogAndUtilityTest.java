package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.Proxy;
import java.util.Map;
import java.util.Set;
import org.bukkit.command.CommandSender;
import org.junit.jupiter.api.Test;

final class HelpCatalogAndUtilityTest {

  @Test
  void helpCatalogCoversPlayerCategoriesAndResolvesAliases() {
    var player =
        sender(
            Set.of(
                EssentialsPermissions.GUIDE,
                EssentialsPermissions.RULES,
                EssentialsPermissions.SPAWN,
                EssentialsPermissions.HOME,
                EssentialsPermissions.WARP,
                EssentialsPermissions.TPA,
                EssentialsPermissions.BACK,
                EssentialsPermissions.AFK,
                EssentialsPermissions.PING,
                EssentialsPermissions.PLAYTIME,
                EssentialsPermissions.GETPOS,
                EssentialsPermissions.COMPASS,
                EssentialsPermissions.DEPTH,
                EssentialsPermissions.TRASH));

    assertThat(HelpCatalog.categories())
        .extracting(HelpCatalog.Category::id)
        .containsExactly("start", "travel", "land", "economy", "games", "progression", "social");

    assertThat(HelpCatalog.findEntry(player, "ma", false))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("arena");
    assertThat(HelpCatalog.findEntry(player, "/mv", false))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("worlds");
    assertThat(HelpCatalog.findEntry(player, "bal", false))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("balance");
    assertThat(HelpCatalog.findEntry(player, "disposal", false))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("trash");
    assertThat(HelpCatalog.findEntry(player, "ranks", false))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("perks");

    assertThat(HelpCatalog.findEntry(player, "tpcancel", false))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("tpacancel");
    assertThat(HelpCatalog.findEntry(player, "block", false))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("ignore");
    assertThat(HelpCatalog.findEntry(player, "unblock", false))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("unignore");
    assertThat(HelpCatalog.findEntry(player, "ignorelist", false)).isPresent();
    assertThat(HelpCatalog.findEntry(sender(Set.of(EssentialsPermissions.KIT)), "kits", false))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("kit");

    assertThat(HelpCatalog.moderationCommands(player)).isEmpty();
    assertThat(HelpCatalog.findEntry(player, "nick", false)).isEmpty();
    assertThat(HelpCatalog.suggestTopics(player, false, Map.of()))
        .contains("travel", "warp", "arena", "trash", "list")
        .doesNotContain("staff", "fly", "setwarp", "invsee", "kit");
  }

  @Test
  void helpCatalogExposesModerationAndIdentityWhenPermitted() {
    var staff =
        sender(
            Set.of(
                EssentialsPermissions.SET_WARP,
                EssentialsPermissions.KICK,
                EssentialsPermissions.PREFIX + "nick"));

    assertThat(HelpCatalog.moderationCommands(staff)).containsKeys("setwarp", "kick");
    assertThat(HelpCatalog.findEntry(staff, "nickname", true))
        .isPresent()
        .get()
        .extracting(HelpCatalog.Entry::name)
        .isEqualTo("nick");
    assertThat(HelpCatalog.suggestTopics(staff, true, Map.of("fly", "fly [player]")))
        .contains("staff", "fly", "nick");
  }

  @Test
  void playtimeDurationFormatsCleanly() {
    assertThat(PlayerUtilityCommands.formatDuration(-5)).isEqualTo("0s");
    assertThat(PlayerUtilityCommands.formatDuration(42)).isEqualTo("42s");
    assertThat(PlayerUtilityCommands.formatDuration(125)).isEqualTo("2m 5s");
    assertThat(PlayerUtilityCommands.formatDuration(7384)).isEqualTo("2h 3m");
  }

  private static CommandSender sender(Set<String> permissions) {
    return (CommandSender)
        Proxy.newProxyInstance(
            CommandSender.class.getClassLoader(),
            new Class<?>[] {CommandSender.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "hasPermission" -> permissions.contains(args[0]);
                  case "toString" -> "help-catalog-test-sender";
                  default -> null;
                });
  }
}
