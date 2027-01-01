package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalBuild;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalClass;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** Readable lobby roles and explicit, irreversible run choices. Icons never leave the menu. */
final class SurvivalClassMenus {
  private record Choice(String name, Material icon, List<String> lore, Runnable action) {}

  private static final class Menu implements InventoryHolder {
    private final UUID owner;
    private final boolean upgrades;
    private final List<Choice> choices;
    private @Nullable Inventory inventory;

    Menu(UUID owner, boolean upgrades, List<Choice> choices) {
      this.owner = owner;
      this.upgrades = upgrades;
      this.choices = List.copyOf(choices);
    }

    @Override
    public Inventory getInventory() {
      return java.util.Objects.requireNonNull(inventory);
    }
  }

  private final SurvivalRunner runner;

  SurvivalClassMenus(SurvivalRunner runner) {
    this.runner = runner;
  }

  boolean isMenu(Inventory inventory) {
    return inventory.getHolder() instanceof Menu;
  }

  boolean owns(UUID id, Inventory inventory) {
    return inventory.getHolder() instanceof Menu menu
        && menu.owner.equals(id)
        && runner.game().player(id).isPresent()
        && (!menu.upgrades || runner.isFighter(id));
  }

  void classes(Player player) {
    var choices = new ArrayList<Choice>();
    for (var profile : runner.map().content().classes()) {
      var role = profile.role();
      var lore = new ArrayList<String>();
      lore.add(profile.passive());
      lore.add(ArenaCopy.survivalClassMenuAbilityLine(profile.ability()));
      profile
          .specializations()
          .forEach(s ->
              lore.add(ArenaCopy.survivalClassMenuSpecializationLine(s.name(), s.description())));
      lore.add(ArenaCopy.survivalClassMenuMilestonesLine());
      lore.add(
          ArenaCopy.survivalClassMenuXpLine(role.requiredXp(), runner.xp(player.getUniqueId())));
      if (runner.game().player(player.getUniqueId()).orElseThrow().role() == role)
        lore.add(ArenaCopy.survivalClassMenuCurrentlySelected());
      lore.add(
          (runner.game().debug() || role.unlocked(runner.xp(player.getUniqueId())))
              ? ArenaCopy.survivalClassMenuUnlockedLobby()
              : ArenaCopy.survivalClassMenuLockedXp(
                  runner.xp(player.getUniqueId()), role.requiredXp()));
      choices.add(
          new Choice(
              role.name(),
              icon(role),
              lore,
              () -> {
                var failure =
                    runner.handle(
                        new com.shepherdjerred.thestorm.arena.domain.game.GameEvent.PickClass(
                            player.getUniqueId(), role.name(), true));
                failure.ifPresent(error -> Texts.error(player, error.name()));
                if (failure.isEmpty()) player.closeInventory();
              }));
    }
    open(
        player,
        false,
        ArenaCopy.survivalClassMenuClassesTitle(runner.xp(player.getUniqueId())),
        choices);
    runner
        .tips()
        .encounter(
            player,
            com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.of(
                com.shepherdjerred.thestorm.arena.domain.survival.TutorialKey.Topic.CLASSES));
  }

  void upgrades(Player player) {
    if (!runner.isFighter(player.getUniqueId())) {
      Texts.info(player, ArenaCopy.survivalClassMenuUpgradesInRunOnly());
      return;
    }
    var build = runner.talents().build(player.getUniqueId());
    var choices = new ArrayList<Choice>();
    if (build.pending() > 0 && build.specialization().isEmpty()) {
      var profile =
          runner.map().content().classes().stream()
              .filter(p -> p.role() == build.role())
              .findFirst()
              .orElseThrow();
      profile
          .specializations()
          .forEach(s ->
              choices.add(
                  new Choice(
                      s.name(),
                      icon(build.role()),
                      List.of(
                          s.description(),
                          ArenaCopy.survivalClassMenuSpecReplacesAbility(),
                          ArenaCopy.survivalClassMenuSpecNoRespec()),
                      () -> {
                        if (runner.talents().build(player.getUniqueId()).select(s.id()))
                          selected(player);
                      })));
    } else if (build.pending() > 0) {
      choices.add(
          new Choice(
              ArenaCopy.survivalClassMenuPotencyName(),
              Material.GLOWSTONE_DUST,
              List.of(
                  ArenaCopy.survivalClassMenuPotencyDescDamage(),
                  ArenaCopy.survivalClassMenuPotencyDescUtility(),
                  ArenaCopy.survivalClassMenuPotencyCurrent(build.potency())),
              () -> upgrade(player, SurvivalBuild.Upgrade.POTENCY)));
      choices.add(
          new Choice(
              ArenaCopy.survivalClassMenuTempoName(),
              Material.CLOCK,
              List.of(
                  ArenaCopy.survivalClassMenuTempoDescRecharge(),
                  ArenaCopy.survivalClassMenuTempoCurrentRecharge(build.cooldownSeconds()),
                  ArenaCopy.survivalClassMenuTempoCurrent(build.tempo())),
              () -> upgrade(player, SurvivalBuild.Upgrade.TEMPO)));
    } else {
      choices.add(
          new Choice(
              ArenaCopy.survivalClassMenuYourBuild(),
              Material.BOOK,
              List.of(
                  build.role().name(),
                  build
                      .specialization()
                      .map(Enum::name)
                      .orElseGet(ArenaCopy::survivalClassMenuSpecAfterRound),
                  ArenaCopy.survivalClassMenuBuildSummary(build.potency(), build.tempo()),
                  build.nextMilestone() == 0
                      ? ArenaCopy.survivalClassMenuBuildComplete()
                      : ArenaCopy.survivalClassMenuNextChoice(build.nextMilestone())),
              () -> {}));
    }
    open(player, true, ArenaCopy.survivalClassMenuUpgradesTitle(build.pending()), choices);
  }

  private void upgrade(Player player, SurvivalBuild.Upgrade upgrade) {
    if (runner.talents().build(player.getUniqueId()).upgrade(upgrade)) selected(player);
  }

  private void selected(Player player) {
    runner.count().talent(player.getUniqueId());
    runner.feedback().play(player, SurvivalFeedback.Cue.UPGRADE);
    upgrades(player);
  }

  private void open(Player player, boolean upgrades, String title, List<Choice> choices) {
    var menu = new Menu(player.getUniqueId(), upgrades, choices);
    var inventory = runner.context().server().createInventory(menu, 27, Component.text(title));
    menu.inventory = inventory;
    for (var i = 0; i < choices.size(); i++) {
      var choice = choices.get(i);
      var icon = ItemStack.of(choice.icon());
      icon.editMeta(meta -> {
        meta.displayName(Component.text(choice.name()));
        meta.lore(
            choice.lore().stream()
                .flatMap(line -> wrap(line).stream())
                .map(Component::text)
                .toList());
      });
      inventory.setItem(i, icon);
    }
    player.openInventory(inventory);
  }

  private static List<String> wrap(String text) {
    var lines = new ArrayList<String>();
    var line = new StringBuilder();
    for (var word : com.google.common.base.Splitter.on(' ').split(text)) {
      if (line.length() + word.length() > 46) {
        lines.add(line.toString());
        line.setLength(0);
      }
      if (!line.isEmpty()) line.append(' ');
      line.append(word);
    }
    if (!line.isEmpty()) lines.add(line.toString());
    return lines;
  }

  void click(Player player, Inventory inventory, int slot) {
    if (!owns(player.getUniqueId(), inventory)) {
      player.closeInventory();
      return;
    }
    var menu = (Menu) java.util.Objects.requireNonNull(inventory.getHolder());
    if (slot >= 0 && slot < menu.choices.size()) menu.choices.get(slot).action().run();
  }

  private static Material icon(SurvivalClass role) {
    return switch (role) {
      case FIGHTER -> Material.SHIELD;
      case RANGER -> Material.BOW;
      case MEDIC -> Material.GOLDEN_APPLE;
      case ENGINEER -> Material.ANVIL;
      case ALCHEMIST -> Material.BREWING_STAND;
      case BEASTMASTER -> Material.BONE;
    };
  }
}
