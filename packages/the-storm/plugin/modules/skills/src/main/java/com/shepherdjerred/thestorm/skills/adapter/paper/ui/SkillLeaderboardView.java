package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.skills.adapter.integrations.TownSkillRankings;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.RankedSkillPlayer;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** Renders and handles clicks for the 54-slot Leaderboards Chest GUI. */
final class SkillLeaderboardView {

  static final int SIZE = 54;
  static final int BACK_SLOT = 0;
  static final int OVERALL_TAB = 3;
  static final int TOWNS_TAB = 5;
  private static final int ENTRY_START = 9;
  private static final int SKILL_SELECTOR_START = 27;
  private static final int MAX_ENTRIES = 10;

  private final SkillRuntime runtime;
  private final SkillFx fx;

  SkillLeaderboardView(SkillRuntime runtime, SkillFx fx) {
    this.runtime = runtime;
    this.fx = fx;
  }

  void openOverall(Player player) {
    var _ =
        runtime
            .levels()
            .top(MAX_ENTRIES)
            .whenCompleteAsync(
                (entries, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error("Could not load leaderboard."));
                    return;
                  }
                  renderPlayers(player, SkillMenuHolder.LeaderboardMode.OVERALL, null, entries);
                },
                runtime.context().scheduler().mainThread());
  }

  void openSkill(Player player, Skill skill) {
    var _ =
        runtime
            .levels()
            .topBySkill(skill, MAX_ENTRIES)
            .whenCompleteAsync(
                (entries, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error("Could not load skill leaderboard."));
                    return;
                  }
                  renderPlayers(player, SkillMenuHolder.LeaderboardMode.SKILL, skill, entries);
                },
                runtime.context().scheduler().mainThread());
  }

  void openTowns(Player player) {
    var rankings = runtime.context().services().find(TownSkillRankings.class);
    if (rankings.isEmpty()) {
      renderTowns(player, List.of());
      return;
    }
    var _ =
        rankings
            .orElseThrow()
            .topTowns(MAX_ENTRIES)
            .whenCompleteAsync(
                (entries, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error("Could not load town rankings."));
                    return;
                  }
                  renderTowns(player, entries);
                },
                runtime.context().scheduler().mainThread());
  }

  void handleClick(
      Player player, SkillMenuHolder.Leaderboard holder, int rawSlot, Runnable openOverview) {
    if (rawSlot == BACK_SLOT) {
      fx.onMenuClick(player);
      openOverview.run();
      return;
    }
    if (rawSlot == OVERALL_TAB) {
      fx.onMenuClick(player);
      openOverall(player);
      return;
    }
    if (rawSlot == TOWNS_TAB) {
      fx.onMenuClick(player);
      openTowns(player);
      return;
    }
    var skill = holder.skillSelectorSlots().get(rawSlot);
    if (skill != null) {
      fx.onMenuClick(player);
      openSkill(player, skill);
    }
  }

  private void renderPlayers(
      Player player,
      SkillMenuHolder.LeaderboardMode mode,
      @Nullable Skill skill,
      List<RankedSkillPlayer> entries) {
    var selectorSlots = skillSelectorSlots();
    var holder = new SkillMenuHolder.Leaderboard(mode, skill, selectorSlots);
    String titleText =
        skill == null ? "Skills • Power Leaderboard" : "Skills • " + skill.displayName() + " Top";
    var inv = createBase(holder, titleText, mode, skill);
    if (entries.isEmpty()) {
      inv.setItem(
          13,
          MenuItems.of(
              Material.PAPER,
              Component.text("No rankings yet", NamedTextColor.GRAY),
              List.of(MenuItems.line("Train skills to claim a spot!", NamedTextColor.DARK_GRAY))));
    } else {
      for (int i = 0; i < Math.min(entries.size(), MAX_ENTRIES); i++) {
        inv.setItem(ENTRY_START + i, playerEntryItem(i + 1, entries.get(i), skill));
      }
    }
    player.openInventory(inv);
  }

  private void renderTowns(Player player, List<TownSkillRankings.TownSkillSummary> towns) {
    var selectorSlots = skillSelectorSlots();
    var holder =
        new SkillMenuHolder.Leaderboard(SkillMenuHolder.LeaderboardMode.TOWNS, null, selectorSlots);
    var inv =
        createBase(holder, "Skills • Town Rankings", SkillMenuHolder.LeaderboardMode.TOWNS, null);
    if (towns.isEmpty()) {
      inv.setItem(
          13,
          MenuItems.of(
              Material.PAPER,
              Component.text("No town rankings available", NamedTextColor.GRAY),
              List.of(
                  MenuItems.line("Join or found a town to compete!", NamedTextColor.DARK_GRAY))));
    } else {
      for (int i = 0; i < Math.min(towns.size(), MAX_ENTRIES); i++) {
        inv.setItem(ENTRY_START + i, townEntryItem(i + 1, towns.get(i)));
      }
    }
    player.openInventory(inv);
  }

  private Inventory createBase(
      SkillMenuHolder.Leaderboard holder,
      String title,
      SkillMenuHolder.LeaderboardMode mode,
      @Nullable Skill selectedSkill) {
    var inv =
        runtime
            .context()
            .plugin()
            .getServer()
            .createInventory(holder, SIZE, Component.text(title, NamedTextColor.GOLD));
    holder.bind(inv);
    inv.setItem(BACK_SLOT, MenuItems.backButton());
    inv.setItem(
        OVERALL_TAB,
        MenuItems.of(
            Material.NETHER_STAR,
            Component.text("Overall Power", NamedTextColor.GOLD),
            List.of(MenuItems.line("Top players by total Power Level", NamedTextColor.GRAY)),
            mode == SkillMenuHolder.LeaderboardMode.OVERALL));
    inv.setItem(
        TOWNS_TAB,
        MenuItems.of(
            Material.BELL,
            Component.text("Town Rankings", NamedTextColor.AQUA),
            List.of(MenuItems.line("Top towns by combined Power Level", NamedTextColor.GRAY)),
            mode == SkillMenuHolder.LeaderboardMode.TOWNS));
    for (var entry : holder.skillSelectorSlots().entrySet()) {
      var skill = entry.getValue();
      boolean active = skill == selectedSkill;
      inv.setItem(
          entry.getKey(),
          MenuItems.of(
              SkillSay.skillIcon(skill),
              Component.text(skill.displayName(), SkillSay.categoryColor(skill.category())),
              List.of(
                  MenuItems.line(
                      "Click to view " + skill.displayName() + " top 10", NamedTextColor.GRAY)),
              active));
    }
    return inv;
  }

  private static ItemStack playerEntryItem(
      int rank, RankedSkillPlayer entry, @Nullable Skill skill) {
    var material =
        rank == 1 ? Material.GOLD_BLOCK : (rank == 2 ? Material.IRON_BLOCK : Material.PLAYER_HEAD);
    String metric =
        skill == null
            ? "Power Level: " + entry.powerLevel()
            : skill.displayName() + " Level: " + entry.powerLevel();
    return MenuItems.of(
        material,
        Component.text(
            "#" + rank + " " + entry.name(),
            rank <= 3 ? NamedTextColor.GOLD : NamedTextColor.WHITE),
        List.of(MenuItems.line(metric, NamedTextColor.AQUA)));
  }

  private static ItemStack townEntryItem(int rank, TownSkillRankings.TownSkillSummary town) {
    var material =
        rank == 1 ? Material.GOLD_BLOCK : (rank == 2 ? Material.IRON_BLOCK : Material.WHITE_BANNER);
    var lore = new ArrayList<Component>();
    lore.add(MenuItems.line("Total Power: " + town.totalPowerLevel(), NamedTextColor.GOLD));
    lore.add(
        MenuItems.line(
            String.format(
                Locale.ROOT,
                "Members: %d • Avg: %.1f",
                town.memberCount(),
                town.averagePowerLevel()),
            NamedTextColor.GRAY));
    town.topSkill()
        .ifPresent(top ->
            lore.add(MenuItems.line("Top Skill: " + top.displayName(), NamedTextColor.AQUA)));
    return MenuItems.of(
        material,
        Component.text(
            "#" + rank + " " + town.townName(),
            rank <= 3 ? NamedTextColor.GOLD : NamedTextColor.WHITE),
        lore);
  }

  private static Map<Integer, Skill> skillSelectorSlots() {
    var map = new LinkedHashMap<Integer, Skill>();
    var skills = Skill.values();
    for (int i = 0; i < skills.length; i++) {
      map.put(SKILL_SELECTOR_START + i, skills[i]);
    }
    return map;
  }
}
