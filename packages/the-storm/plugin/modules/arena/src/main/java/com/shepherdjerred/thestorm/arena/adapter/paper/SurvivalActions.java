package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.EmeraldUse;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.survival.PurchaseConfirmation;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalClass;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalContent;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalPerk;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** Purchases, explicitly donated resources and modest class abilities. Main thread only. */
final class SurvivalActions {

  private final SurvivalRunner runner;
  private final PurchaseConfirmation purchases = new PurchaseConfirmation();
  private final Map<UUID, Integer> selfPurchases = new HashMap<>();
  private final Map<UUID, com.shepherdjerred.thestorm.arena.domain.survival.BoonLoadout> perks =
      new HashMap<>();

  SurvivalActions(SurvivalRunner runner) {
    this.runner = runner;
  }

  void craft(Player player, SurvivalContent.Recipe recipe) {
    if (runner.items().craft(player, recipe)) {
      runner.count().bought(player.getUniqueId(), EmeraldUse.CRAFTING, recipe.ingredients());
      Texts.info(player, ArenaCopy.survivalActionCrafted(recipe.name()));
      runner.feedback().play(player, SurvivalFeedback.Cue.CRAFT);
      runner
          .feedback()
          .animate(player, Places.point(Places.at(player)).block(), SurvivalFeedback.Cue.CRAFT);
    }
  }

  void unlock(
      Player player,
      SurvivalContent.Zone zone,
      com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos sign) {
    if (!runner.map().state().unlockable(zone)) {
      Texts.error(player, routeRequirement(zone));
      return;
    }
    if (!purchases.confirm(
        player.getUniqueId(), sign.toString(), runner.context().time().instant())) {
      runner.feedback().play(player, SurvivalFeedback.Cue.CONFIRM);
      Texts.info(player, ArenaCopy.survivalActionZoneConfirm(zone.name(), zone.emeralds()));
      return;
    }
    var price = Map.of("EMERALD", zone.emeralds());
    if (runner.items().spend(player, price)) {
      runner.count().bought(player.getUniqueId(), EmeraldUse.DISTRICTS, price);
      runner.count().opened(zone.id());
      runner.map().unlock(zone);
      runner.feedback().play(player, SurvivalFeedback.Cue.UNLOCK);
      runner.feedback().animate(player, sign, SurvivalFeedback.Cue.UNLOCK);
      runner
          .online()
          .forEach(p ->
              Texts.info(p, ArenaCopy.survivalActionZoneOpened(player.getName(), zone.name())));
    }
  }

  String routeRequirement(SurvivalContent.Zone zone) {
    if (runner.map().state().accessible(zone.id()))
      return ArenaCopy.survivalActionZoneAlreadyOpen(zone.name());
    var missing =
        zone.requires().stream()
            .filter(id -> !runner.map().state().accessible(id))
            .sorted()
            .map(id ->
                runner.map().content().zones().stream()
                    .filter(z -> z.id().equals(id))
                    .findFirst()
                    .orElseThrow()
                    .name())
            .collect(java.util.stream.Collectors.joining(" + "));
    return ArenaCopy.survivalActionZoneRequires(missing, zone.name());
  }

  void repair(Player player, SurvivalContent.Defense defense) {
    var barricade = defense.type() == SurvivalContent.DefenseType.BARRICADE;
    if (runner.map().state().strength(defense.id()) >= (barricade ? 5 : 1)) {
      Texts.info(player, ArenaCopy.survivalActionDefenseReady());
      return;
    }
    var role = runner.game().player(player.getUniqueId()).orElseThrow().role();
    var cost =
        barricade
            ? Map.of("OAK_PLANKS", role == SurvivalClass.ENGINEER ? 2 : 4)
            : Map.of("IRON_INGOT", 2, "REDSTONE", 2);
    if (!runner.items().spend(player, cost)) {
      return;
    }
    if (barricade) {
      runner.map().state().repair(defense.id());
      runner.map().barricade(defense, Material.OAK_FENCE);
    } else {
      runner.map().arm(defense, player.getUniqueId());
    }
    runner.feedback().play(player, SurvivalFeedback.Cue.CRAFT);
    Texts.info(
        player,
        barricade
            ? ArenaCopy.survivalActionBarricadeRepaired()
            : ArenaCopy.survivalActionTrapCharged());
  }

  void gather(Player player, SurvivalContent.Resource resource) {
    var items = runner.items();
    var material = SurvivalItems.material(resource.material());
    var amount = runner.map().state().harvestAmount(resource);
    if (!items.fits(player, material, amount)) {
      Texts.error(player, ArenaCopy.survivalActionMakeRoomShort());
      return;
    }
    if (!runner.map().state().harvest(player.getUniqueId(), resource)) {
      Texts.info(player, ArenaCopy.survivalActionNodeDepleted());
      runner.feedback().play(player, SurvivalFeedback.Cue.FAILURE);
      return;
    }
    items.give(player, material, amount);
    runner.feedback().play(player, SurvivalFeedback.Cue.GATHER);
    runner
        .hud()
        .hint(
            player, ArenaCopy.survivalActionGatheredHint(amount, SurvivalItems.name(material)), 2);
  }

  void upgradeNode(Player player, SurvivalContent.Resource resource) {
    var state = runner.map().state();
    if (!state.canUpgrade(resource)) {
      Texts.error(
          player,
          state.resourceTier(resource) == 3
              ? ArenaCopy.survivalActionNodeFullyUpgraded()
              : ArenaCopy.survivalActionNodeOpenWorkshop());
      return;
    }
    var price = Map.of("EMERALD", state.resourceTier(resource) * 8);
    if (!runner.items().spend(player, price)) return;
    runner.count().bought(player.getUniqueId(), EmeraldUse.NODES, price);
    state.upgrade(resource);
    runner.feedback().play(player, SurvivalFeedback.Cue.UPGRADE);
    runner.feedback().animate(player, resource.block(), SurvivalFeedback.Cue.UPGRADE);
    runner
        .hud()
        .hint(player, ArenaCopy.survivalActionNodeUpgradedHint(state.harvestAmount(resource)), 3);
  }

  boolean has(Player player, SurvivalPerk perk) {
    return runner.isFighter(player.getUniqueId()) && loadout(player).has(perk);
  }

  String perks(Player player) {
    return loadout(player).equipped().stream()
        .map(SurvivalPerk::title)
        .sorted()
        .collect(java.util.stream.Collectors.joining(", "));
  }

  com.shepherdjerred.thestorm.arena.domain.survival.BoonLoadout loadout(Player player) {
    return perks.computeIfAbsent(
        player.getUniqueId(),
        _ -> new com.shepherdjerred.thestorm.arena.domain.survival.BoonLoadout());
  }

  void perk(Player player, SurvivalPerk perk) {
    runner.menus().boon(player, perk);
  }

  void equip(Player player, SurvivalPerk perk, Optional<SurvivalPerk> replace) {
    var loadout = loadout(player);
    if (!runner.machines().powered() || !loadout.canEquip(perk, replace)) return;
    if (!loadout.purchased(perk)) {
      var price = Map.of("EMERALD", perk.price());
      if (!runner.items().spend(player, price)) return;
      runner.count().bought(player.getUniqueId(), EmeraldUse.BOONS, price);
    }
    loadout.equip(perk, replace);
    runner.feedback().perk(player, perk);
    Texts.info(player, ArenaCopy.survivalActionPerkEquipped(perk.title(), perk.description()));
    player.closeInventory();
  }

  void echoTotem(Player player) {
    var id = player.getUniqueId();
    if (runner.game().participants().size() != 1
        || selfPurchases.getOrDefault(id, 0) >= 2
        || runner.game().player(id).orElseThrow().selfRevive()) {
      Texts.info(player, ArenaCopy.survivalActionEchoTotemUnavailable());
      return;
    }
    var price = Map.of("EMERALD", 16, "BONE", 4);
    if (!runner.items().spend(player, price)) return;
    runner.count().bought(id, EmeraldUse.TOTEMS, price);
    if (!runner.game().purchaseSelfRevive(id))
      throw new IllegalStateException("Echo Totem purchase rejected");
    selfPurchases.merge(id, 1, Integer::sum);
    runner.feedback().play(player, SurvivalFeedback.Cue.PURCHASE);
    Texts.info(player, ArenaCopy.survivalActionEchoTotemReady());
  }

  void leave(UUID id) {
    perks.remove(id);
    purchases.remove(id);
    selfPurchases.remove(id);
  }

  void donate(Player source, Player target, Material material, int amount) {
    if (!runner.isFighter(source.getUniqueId())
        || !runner.isFighter(target.getUniqueId())
        || source.equals(target)
        || amount < 1
        || amount > 64
        || Places.at(source).distanceSquared(Places.at(target)) > 64) {
      Texts.error(source, ArenaCopy.survivalActionDonateRules());
      return;
    }
    if (!runner.items().fits(target, material, amount)) {
      Texts.error(source, ArenaCopy.survivalActionDonateTargetFull());
      return;
    }
    if (runner.items().count(source, material) < amount) {
      Texts.error(source, ArenaCopy.survivalActionDonateCarryFirst());
      return;
    }
    if (runner.items().spend(source, Map.of(material.name(), amount))) {
      runner.items().give(target, material, amount);
      Texts.info(source, ArenaCopy.survivalActionDonateSent(amount, material, target.getName()));
      Texts.info(
          target, ArenaCopy.survivalActionDonateReceived(source.getName(), amount, material));
    }
  }

  void ability(Player player) {
    runner.talents().ability(player);
  }
}
