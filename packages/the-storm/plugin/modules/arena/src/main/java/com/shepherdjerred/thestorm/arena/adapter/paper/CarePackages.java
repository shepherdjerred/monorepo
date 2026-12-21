package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackagePerk;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackageState;
import com.shepherdjerred.thestorm.arena.domain.upgrade.CarePackageTier;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/**
 * Per-arena coordinator for Colosseum Care Packages and Boss Heart Containers. Every state, item
 * and transient attribute lives only for the current run and is wiped before snapshot restore.
 */
final class CarePackages {

  private final PaperContext context;
  private final Keys keys;
  private final CarePackageAttributes attributes;
  private final CarePackageMenu menu;
  private final CarePackageCombat combat;
  private final Map<UUID, CarePackageState> states = new HashMap<>();

  CarePackages(ArenaWorld world, PaperContext context, Keys keys) {
    this.context = context;
    this.keys = keys;
    this.attributes = new CarePackageAttributes(context.plugin());
    this.menu = new CarePackageMenu(context.server());
    this.combat = new CarePackageCombat(world, context, keys, attributes);
  }

  CarePackageCombat combat() {
    return combat;
  }

  boolean isMenu(Inventory inventory) {
    return menu.isMenu(inventory);
  }

  boolean ownsMenu(UUID player, Inventory inventory) {
    return menu.owns(player, inventory);
  }

  CarePackageState state(UUID player) {
    return states.computeIfAbsent(player, _ -> new CarePackageState());
  }

  /** Awards a boss Heart Container (+1 full max heart, full heal and +1 reroll token). */
  void grantHeartContainer(Player player, int wave) {
    var state = state(player.getUniqueId());
    state.grantBossHeart();
    attributes.sync(player, state);
    var max = player.getAttribute(Attribute.MAX_HEALTH);
    if (max != null) {
      player.setHealth(max.getValue());
    }
    player.getWorld().playSound(Places.at(player), Sound.ENTITY_PLAYER_LEVELUP, 1.0f, 1.15f);
    player
        .getWorld()
        .spawnParticle(Particle.HEART, Places.at(player).add(0, 1.4, 0), 14, 0.5, 0.4, 0.5, 0.05);
    Texts.info(
        player,
        "Boss Heart Container! +1 Max Heart ("
            + (int) (state.targetMaxHealth() / 2)
            + " hearts), full heal, and +1 Care Package reroll (wave "
            + wave
            + ").");
  }

  /**
   * Drops a combat-safe Care Package crate and clickable prompt without forcing a GUI mid-fight.
   */
  void grantCarePackage(Player player, int wave, boolean boss) {
    var state = state(player.getUniqueId());
    var draft = state.enqueue(wave, boss, context.random());
    var crate = crateItem(draft.tier());
    player.getInventory().addItem(crate);
    player.getWorld().playSound(Places.at(player), Sound.BLOCK_BEACON_ACTIVATE, 0.9f, 1.35f);
    player
        .getWorld()
        .spawnParticle(
            Particle.TOTEM_OF_UNDYING, Places.at(player).add(0, 1.2, 0), 18, 0.5, 0.5, 0.5, 0.1);
    var prompt =
        Component.text(
                draft.tier().title() + " Care Package ready! Right-click your crate or ",
                NamedTextColor.WHITE)
            .append(
                Component.text("[Open Draft]", NamedTextColor.GOLD)
                    .decorate(TextDecoration.BOLD)
                    .clickEvent(ClickEvent.runCommand("/arena pick")));
    Texts.info(player, prompt);
  }

  /** Opens the oldest pending Care Package draft for {@code player}, if any is waiting. */
  boolean open(Player player) {
    var state = states.get(player.getUniqueId());
    if (state == null || state.current().isEmpty()) {
      Texts.info(player, "You have no Care Package ready to open right now.");
      return false;
    }
    menu.open(player, state.current().orElseThrow(), state);
    return true;
  }

  /** Handles a click inside a player's Care Package menu. */
  void click(Player player, Inventory inventory, int rawSlot) {
    if (!menu.owns(player.getUniqueId(), inventory)) {
      player.closeInventory();
      return;
    }
    var state = states.get(player.getUniqueId());
    if (state == null || state.current().isEmpty()) {
      player.closeInventory();
      return;
    }
    if (rawSlot == CarePackageMenu.REROLL_SLOT) {
      var rerolled = state.reroll(context.random());
      if (rerolled.isPresent()) {
        menu.populate(inventory, rerolled.orElseThrow(), state);
        player
            .getWorld()
            .playSound(Places.at(player), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.9f, 1.2f);
      } else {
        Texts.info(player, "No rerolls remaining — defeat a boss to earn another.");
      }
      return;
    }
    var choice = CarePackageMenu.choiceIndex(rawSlot);
    if (choice < 0) {
      return;
    }
    var claimed = state.claim(choice);
    if (claimed.isEmpty()) {
      return;
    }
    consumeOneCrate(player);
    player.closeInventory();
    applyClaim(player, state, claimed.orElseThrow().perk());
  }

  void tick(Collection<Player> fighters) {
    combat.tick(fighters, states);
  }

  /** Cleans up all transient attributes and per-fighter state BEFORE snapshot restoration. */
  void leave(UUID id) {
    states.remove(id);
    combat.leave(id);
    var player = context.server().getPlayer(id);
    if (player != null) {
      if (menu.owns(id, player.getOpenInventory().getTopInventory())) {
        player.closeInventory();
      }
      attributes.clear(player);
    }
  }

  /** Clears every fighter's attributes and combat objects when an arena resets. */
  void reset() {
    for (var id : List.copyOf(states.keySet())) {
      leave(id);
    }
    combat.reset();
  }

  private void applyClaim(Player player, CarePackageState state, CarePackagePerk perk) {
    var beforeMax = maxHealth(player);
    attributes.sync(player, state);
    var afterMax = maxHealth(player);
    if (afterMax > beforeMax) {
      player.setHealth(Math.min(afterMax, player.getHealth() + (afterMax - beforeMax)));
    }
    if (perk == CarePackagePerk.GLADIATORS_SATCHEL) {
      combat.grantSatchel(player);
    } else {
      player.getWorld().playSound(Places.at(player), Sound.ENTITY_PLAYER_LEVELUP, 0.9f, 1.3f);
      player
          .getWorld()
          .spawnParticle(
              Particle.END_ROD, Places.at(player).add(0, 1.2, 0), 16, 0.4, 0.5, 0.4, 0.05);
    }
    Texts.info(player, "Claimed " + perk.title() + ": " + perk.description());
  }

  private static double maxHealth(Player player) {
    var attr = player.getAttribute(Attribute.MAX_HEALTH);
    return attr == null ? CarePackageState.BASE_MAX_HEALTH : attr.getValue();
  }

  private ItemStack crateItem(CarePackageTier tier) {
    var material =
        switch (tier) {
          case IRON -> Material.CHEST;
          case DIAMOND -> Material.ENDER_CHEST;
          case NETHERITE -> Material.NETHER_STAR;
        };
    var stack = ItemStack.of(material, 1);
    keys.tagCarePackage(stack);
    stack.editMeta(meta -> {
      meta.displayName(
          Component.text(tier.title() + " Care Package", NamedTextColor.GOLD)
              .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE)
              .decoration(TextDecoration.BOLD, TextDecoration.State.TRUE));
      meta.lore(
          List.of(
              Component.text("Right-click to choose 1 of 3 perks.", NamedTextColor.GRAY)
                  .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE)));
      meta.setEnchantmentGlintOverride(true);
    });
    return stack;
  }

  private void consumeOneCrate(Player player) {
    var inv = player.getInventory();
    for (var slot = 0; slot < inv.getSize(); slot++) {
      var item = inv.getItem(slot);
      if (item != null && keys.isCarePackage(item)) {
        item.subtract(1);
        return;
      }
    }
  }
}
