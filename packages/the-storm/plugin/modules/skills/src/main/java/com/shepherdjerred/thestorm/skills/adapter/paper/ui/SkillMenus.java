package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.MilestoneClaimStore;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillCategory;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import com.shepherdjerred.thestorm.skills.domain.SkillTier;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/** Coordinates all five Skills Chest GUIs: Overview, Detail, Leaderboard, Gifts, Preferences. */
public final class SkillMenus {

  public static final int OVERVIEW_SIZE = 54;
  public static final int OVERVIEW_LEADERBOARD_SLOT = 47;
  public static final int OVERVIEW_GIFTS_SLOT = 49;
  public static final int OVERVIEW_TOWN_SLOT = 51;
  public static final int OVERVIEW_PREFS_SLOT = 53;

  public static final int PREFS_SIZE = 27;
  public static final int PREFS_BACK_SLOT = 0;
  public static final int PREFS_DEFAULT_VIEW_SLOT = 10;
  public static final int PREFS_ACTION_BAR_SLOT = 12;
  public static final int PREFS_BOSS_BAR_SLOT = 13;
  public static final int PREFS_SOUNDS_SLOT = 14;
  public static final int PREFS_CHAT_SLOT = 15;
  public static final int PREFS_TRIGGER_SLOT = 16;
  public static final int PREFS_SKILLS_ENABLED_SLOT = 22;

  private final SkillRuntime runtime;
  private final SkillFx fx;
  private final SkillDetailView detailView;
  private final SkillLeaderboardView leaderboardView;
  private final SkillGiftsView giftsView;

  public SkillMenus(SkillRuntime runtime, SkillFx fx) {
    this.runtime = runtime;
    this.fx = fx;
    this.detailView = new SkillDetailView(runtime, fx);
    this.leaderboardView = new SkillLeaderboardView(runtime, fx);
    this.giftsView = new SkillGiftsView(runtime, fx);
  }

  /**
   * Opens the 54-slot Overview menu, asynchronously resolving unclaimed gift count if available.
   */
  public void openOverview(Player player) {
    var storeOpt = runtime.context().services().find(MilestoneClaimStore.class);
    if (storeOpt.isEmpty()) {
      renderOverview(player, 0);
      return;
    }
    var _ =
        storeOpt
            .orElseThrow()
            .list(player.getUniqueId())
            .whenCompleteAsync(
                (claims, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  int unclaimed =
                      failure == null
                          ? (int) claims.stream().filter(giftsView.unclaimed(player)).count()
                          : 0;
                  renderOverview(player, unclaimed);
                },
                runtime.context().scheduler().mainThread());
  }

  public void openDetail(Player player, Skill skill) {
    detailView.open(player, skill);
  }

  public void openLeaderboardOverall(Player player) {
    leaderboardView.openOverall(player);
  }

  public void openLeaderboardSkill(Player player, Skill skill) {
    leaderboardView.openSkill(player, skill);
  }

  public void openLeaderboardTowns(Player player) {
    leaderboardView.openTowns(player);
  }

  public void openGifts(Player player) {
    giftsView.open(player);
  }

  void recoverGiftClaims(Player player) {
    giftsView.joined(player);
  }

  public void openPreferences(Player player) {
    var prefs = runtime.preferences(player.getUniqueId());
    var holder = new SkillMenuHolder.Preferences();
    var inv =
        runtime
            .context()
            .plugin()
            .getServer()
            .createInventory(
                holder, PREFS_SIZE, Component.text(SkillsCopy.menuPrefsTitle(), HouseStyle.BRAND));
    holder.bind(inv);

    inv.setItem(PREFS_BACK_SLOT, MenuItems.backButton());
    inv.setItem(
        PREFS_DEFAULT_VIEW_SLOT,
        MenuItems.of(
            prefs.defaultView() == SkillPreferences.DefaultView.GUI
                ? Material.CHEST
                : Material.BOOK,
            Component.text(
                SkillsCopy.menuPrefsDefaultView(prefs.defaultView().name()), NamedTextColor.GOLD),
            List.of(MenuItems.line(SkillsCopy.menuPrefsDefaultViewLore(), NamedTextColor.GRAY))));
    inv.setItem(
        PREFS_ACTION_BAR_SLOT,
        toggleItem(
            SkillsCopy.menuPrefsActionBarLabel(),
            prefs.actionBarXp(),
            SkillsCopy.menuPrefsActionBarLore()));
    inv.setItem(
        PREFS_BOSS_BAR_SLOT,
        toggleItem(
            SkillsCopy.menuPrefsBossBarLabel(),
            prefs.bossBarEnabled(),
            SkillsCopy.menuPrefsBossBarLore()));
    inv.setItem(
        PREFS_SOUNDS_SLOT,
        toggleItem(
            SkillsCopy.menuPrefsSoundsLabel(),
            prefs.soundsEnabled(),
            SkillsCopy.menuPrefsSoundsLore()));
    inv.setItem(
        PREFS_CHAT_SLOT,
        toggleItem(
            SkillsCopy.menuPrefsChatLabel(),
            prefs.chatNotifications(),
            SkillsCopy.menuPrefsChatLore()));
    inv.setItem(PREFS_SKILLS_ENABLED_SLOT, skillsSwitchItem(prefs.skillsEnabled()));
    inv.setItem(
        PREFS_TRIGGER_SLOT,
        MenuItems.of(
            Material.BLAZE_ROD,
            Component.text(
                SkillsCopy.menuPrefsTriggerTitle(prefs.abilityTrigger().name()),
                NamedTextColor.AQUA),
            List.of(MenuItems.line(SkillsCopy.menuPrefsTriggerLore(), NamedTextColor.GRAY))));
    player.openInventory(inv);
  }

  /** Routes a verified top-inventory click for any {@link SkillMenuHolder}. */
  public void handleClick(Player player, SkillMenuHolder holder, int rawSlot) {
    switch (holder) {
      case SkillMenuHolder.Overview overview -> handleOverviewClick(player, overview, rawSlot);
      case SkillMenuHolder.Detail detail ->
          detailView.handleClick(player, detail, rawSlot, () -> openOverview(player));
      case SkillMenuHolder.Leaderboard board ->
          leaderboardView.handleClick(player, board, rawSlot, () -> openOverview(player));
      case SkillMenuHolder.Gifts gifts ->
          giftsView.handleClick(player, gifts, rawSlot, () -> openOverview(player));
      case SkillMenuHolder.Preferences _ -> handlePreferencesClick(player, rawSlot);
    }
  }

  private void renderOverview(Player player, int unclaimedGifts) {
    var progress = runtime.progress(player.getUniqueId());
    var byCategory = groupSkillsByCategory();
    var skillSlots = new LinkedHashMap<Integer, Skill>();
    var categories = SkillCategory.values();
    for (int row = 0; row < categories.length; row++) {
      var skills = byCategory.getOrDefault(categories[row], List.of());
      for (int col = 0; col < skills.size(); col++) {
        skillSlots.put(row * 9 + 2 + col, skills.get(col));
      }
    }

    var holder = new SkillMenuHolder.Overview(skillSlots);
    var inv =
        runtime
            .context()
            .plugin()
            .getServer()
            .createInventory(
                holder,
                OVERVIEW_SIZE,
                Component.text(
                    SkillsCopy.menuOverviewTitle(progress.powerLevel()), HouseStyle.BRAND));
    holder.bind(inv);

    for (int row = 0; row < categories.length; row++) {
      var category = categories[row];
      inv.setItem(
          row * 9,
          categoryBanner(category, byCategory.getOrDefault(category, List.of()), progress));
    }
    for (var entry : skillSlots.entrySet()) {
      inv.setItem(entry.getKey(), skillCard(entry.getValue(), progress));
    }
    populateOverviewFooter(inv, progress, unclaimedGifts);
    player.openInventory(inv);
  }

  private void populateOverviewFooter(Inventory inv, SkillProgress progress, int unclaimedGifts) {
    inv.setItem(
        45,
        MenuItems.of(
            Material.NETHER_STAR,
            Component.text(SkillsCopy.menuPowerTitle(progress.powerLevel()), NamedTextColor.GOLD),
            List.of(MenuItems.line(SkillsCopy.menuPowerLore(), NamedTextColor.GRAY))));
    inv.setItem(
        OVERVIEW_LEADERBOARD_SLOT,
        MenuItems.of(
            Material.GOLD_INGOT,
            Component.text(SkillsCopy.menuLeaderboardsTitle(), NamedTextColor.GOLD),
            List.of(MenuItems.line(SkillsCopy.menuLeaderboardsLore(), NamedTextColor.GRAY))));
    inv.setItem(
        OVERVIEW_GIFTS_SLOT,
        MenuItems.of(
            unclaimedGifts > 0 ? Material.ENDER_CHEST : Material.CHEST,
            Component.text(SkillsCopy.menuGiftsTitle(unclaimedGifts), NamedTextColor.GOLD),
            List.of(MenuItems.line(SkillsCopy.menuGiftsLore(), NamedTextColor.GRAY)),
            unclaimedGifts > 0));
    inv.setItem(
        OVERVIEW_TOWN_SLOT,
        MenuItems.of(
            Material.BELL,
            Component.text(SkillsCopy.menuTownRankTitle(), NamedTextColor.AQUA),
            List.of(MenuItems.line(SkillsCopy.menuTownRankLore(), NamedTextColor.GRAY))));
    inv.setItem(
        OVERVIEW_PREFS_SLOT,
        MenuItems.of(
            Material.COMPARATOR,
            Component.text(SkillsCopy.menuPreferencesTitle(), NamedTextColor.AQUA),
            List.of(MenuItems.line(SkillsCopy.menuPreferencesLore(), NamedTextColor.GRAY))));
  }

  private void handleOverviewClick(Player player, SkillMenuHolder.Overview holder, int rawSlot) {
    var skill = holder.skillSlots().get(rawSlot);
    if (skill != null) {
      fx.onMenuClick(player);
      openDetail(player, skill);
      return;
    }
    switch (rawSlot) {
      case OVERVIEW_LEADERBOARD_SLOT -> {
        fx.onMenuClick(player);
        openLeaderboardOverall(player);
      }
      case OVERVIEW_GIFTS_SLOT -> {
        fx.onMenuClick(player);
        openGifts(player);
      }
      case OVERVIEW_TOWN_SLOT -> {
        fx.onMenuClick(player);
        openLeaderboardTowns(player);
      }
      case OVERVIEW_PREFS_SLOT -> {
        fx.onMenuClick(player);
        openPreferences(player);
      }
      default -> {}
    }
  }

  private void handlePreferencesClick(Player player, int rawSlot) {
    if (rawSlot == PREFS_BACK_SLOT) {
      fx.onMenuClick(player);
      openOverview(player);
      return;
    }
    var current = runtime.preferences(player.getUniqueId());
    var updated = nextPreferences(current, rawSlot);
    if (updated == null) {
      return;
    }
    fx.onMenuClick(player);
    var _ =
        runtime
            .updatePreferences(
                player.getUniqueId(),
                prefs -> java.util.Objects.requireNonNull(nextPreferences(prefs, rawSlot)))
            .whenCompleteAsync(
                (_, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error(SkillsCopy.menuPrefsSaveFailed()));
                    return;
                  }
                  openPreferences(player);
                },
                runtime.context().scheduler().mainThread());
  }

  static @org.jspecify.annotations.Nullable SkillPreferences nextPreferences(
      SkillPreferences current, int rawSlot) {
    return switch (rawSlot) {
      case PREFS_DEFAULT_VIEW_SLOT ->
          current.withDefaultView(
              current.defaultView() == SkillPreferences.DefaultView.GUI
                  ? SkillPreferences.DefaultView.CHAT
                  : SkillPreferences.DefaultView.GUI);
      case PREFS_ACTION_BAR_SLOT -> current.withActionBarXp(!current.actionBarXp());
      case PREFS_BOSS_BAR_SLOT -> current.withBossBarEnabled(!current.bossBarEnabled());
      case PREFS_SOUNDS_SLOT -> current.withSoundsEnabled(!current.soundsEnabled());
      case PREFS_CHAT_SLOT -> current.withChatNotifications(!current.chatNotifications());
      case PREFS_TRIGGER_SLOT -> current.withAbilityTrigger(cycleTrigger(current.abilityTrigger()));
      case PREFS_SKILLS_ENABLED_SLOT -> current.withSkillsEnabled(!current.skillsEnabled());
      default -> null;
    };
  }

  private static SkillPreferences.AbilityTrigger cycleTrigger(
      SkillPreferences.AbilityTrigger trigger) {
    return switch (trigger) {
      case RIGHT_CLICK -> SkillPreferences.AbilityTrigger.SNEAK_RIGHT_CLICK;
      case SNEAK_RIGHT_CLICK -> SkillPreferences.AbilityTrigger.DISABLED;
      case DISABLED -> SkillPreferences.AbilityTrigger.RIGHT_CLICK;
    };
  }

  private static ItemStack categoryBanner(
      SkillCategory category, List<Skill> skills, SkillProgress progress) {
    int sum = 0;
    for (var skill : skills) {
      sum += progress.level(skill);
    }
    return MenuItems.of(
        SkillSay.categoryIcon(category),
        Component.text(category.displayName(), SkillSay.categoryColor(category)),
        List.of(MenuItems.line(SkillsCopy.menuCategoryPower(sum), NamedTextColor.GRAY)));
  }

  private static ItemStack skillCard(Skill skill, SkillProgress progress) {
    int level = progress.level(skill);
    long xp = progress.experience().getOrDefault(skill, 0L);
    var tier = SkillTier.forLevel(level);
    var color = SkillSay.categoryColor(skill.category());
    var lore = new ArrayList<Component>();
    lore.add(MenuItems.line(SkillsCopy.menuCardTier(tier.displayName()), SkillSay.tierColor(tier)));
    lore.add(
        MenuItems.line(
            SkillsCopy.menuCardLevel(level, Experience.MAX_LEVEL), NamedTextColor.WHITE));
    lore.add(
        SkillSay.progressBarComponent(
            Experience.progressFraction(xp), SkillSay.DEFAULT_BAR_WIDTH, color));
    lore.add(MenuItems.line(SkillsCopy.menuCardClick(), NamedTextColor.YELLOW));
    return MenuItems.of(
        SkillSay.skillIcon(skill),
        Component.text(skill.displayName(), color),
        lore,
        tier == SkillTier.GRANDMASTER);
  }

  private static ItemStack skillsSwitchItem(boolean enabled) {
    var state = enabled ? SkillsCopy.menuPrefsStateOn() : SkillsCopy.menuPrefsStateOff();
    return MenuItems.of(
        enabled ? Material.NETHER_STAR : Material.BARRIER,
        Component.text(
            SkillsCopy.menuPrefsSkillsTitle(state),
            enabled ? NamedTextColor.GREEN : NamedTextColor.RED),
        List.of(
            MenuItems.line(
                enabled ? SkillsCopy.menuPrefsSkillsOnLore() : SkillsCopy.menuPrefsSkillsOffLore(),
                NamedTextColor.GRAY),
            MenuItems.line(SkillsCopy.menuPrefsSkillsXpLore(), NamedTextColor.GRAY),
            MenuItems.line(SkillsCopy.menuPrefsSkillsToggleLore(), NamedTextColor.YELLOW)));
  }

  private static ItemStack toggleItem(String label, boolean enabled, String description) {
    var state = enabled ? SkillsCopy.menuPrefsStateOn() : SkillsCopy.menuPrefsStateOff();
    return MenuItems.of(
        enabled ? Material.LIME_DYE : Material.GRAY_DYE,
        Component.text(
            SkillsCopy.menuPrefsToggleTitle(label, state),
            enabled ? NamedTextColor.GREEN : NamedTextColor.RED),
        List.of(
            MenuItems.line(description, NamedTextColor.GRAY),
            MenuItems.line(SkillsCopy.menuPrefsToggleLore(), NamedTextColor.YELLOW)));
  }

  private static Map<SkillCategory, List<Skill>> groupSkillsByCategory() {
    var map = new EnumMap<SkillCategory, List<Skill>>(SkillCategory.class);
    for (var skill : Skill.values()) {
      map.computeIfAbsent(skill.category(), _ -> new ArrayList<>()).add(skill);
    }
    return map;
  }
}
