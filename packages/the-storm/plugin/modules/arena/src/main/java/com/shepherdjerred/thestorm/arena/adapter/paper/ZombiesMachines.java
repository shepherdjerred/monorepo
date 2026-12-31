package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.EmeraldUse;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.arena.domain.survival.DebugPreset;
import com.shepherdjerred.thestorm.arena.domain.survival.PlaneQuest;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalContent;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalPerk;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.entity.Player;

/** Physical Zombies machines and optional, individual plane trips while combat keeps running. */
final class ZombiesMachines {
  private record Boarding(Instant due, boolean returning, org.bukkit.Location from) {}

  private static final Map<String, Integer> FOOD_PRICE = Map.of("EMERALD", 2);

  private final SurvivalRunner runner;
  private final PlaneQuest quest;
  private final ZombiesBox box;
  private final Map<UUID, Boarding> boarding = new HashMap<>();
  private Instant boardingWindow = Instant.MIN;
  private boolean departed;

  ZombiesMachines(SurvivalRunner runner) {
    this.runner = runner;
    box = new ZombiesBox(runner);
    quest =
        new PlaneQuest(
            runner.map().content().planeParts().stream()
                .map(SurvivalContent.PlanePart::id)
                .collect(Collectors.toUnmodifiableSet()));
  }

  ZombiesBox box() {
    return box;
  }

  void prepare() {
    box.beams();
  }

  void reset() {
    box.reset();
    boarding.clear();
  }

  boolean powered() {
    return quest.powered();
  }

  boolean travelling(UUID id) {
    return boarding.containsKey(id);
  }

  String status(UUID id) {
    var total = runner.map().content().planeParts().size();
    return ArenaCopy.survivalMachinePlaneStatus(
        quest.installed(),
        total,
        quest.flown() ? ArenaCopy.survivalMachinePlaneFuelSuffix(quest.fuel(), total) : "",
        quest.carried(id).map(ArenaCopy::survivalMachinePlaneCarryingSuffix).orElse(""),
        powered()
            ? ArenaCopy.survivalMachinePowerOnSuffix()
            : ArenaCopy.survivalMachinePowerOffSuffix());
  }

  void debug(int round) {
    var preset = DebugPreset.at(round);
    if (preset.powered()) quest.power();
    if (preset.assembled()) quest.debugComplete();
  }

  boolean interact(Player player, BlockPos pos) {
    var content = runner.map().content();
    if (box.interact(player, pos)) return true;
    var part = content.planeParts().stream().filter(p -> p.block().equals(pos)).findFirst();
    if (part.isPresent()) {
      if (quest.take(player.getUniqueId(), part.orElseThrow().id()))
        Texts.info(player, ArenaCopy.survivalMachineCarryingPart(part.orElseThrow().name()));
      else Texts.info(player, ArenaCopy.survivalMachinePartUnavailable());
      return true;
    }
    if (content.planeWorkbench().equals(pos)) {
      if (quest.install(player.getUniqueId())) {
        Texts.info(player, ArenaCopy.survivalMachineCargoInstalled(status(player.getUniqueId())));
      } else board(player, false);
      return true;
    }
    if (content.expedition().returnSign().equals(pos)) {
      board(player, true);
      return true;
    }
    var machine = runner.map().machine(pos);
    if (machine.isEmpty()) return false;
    use(player, machine.orElseThrow().type());
    return true;
  }

  private void use(Player player, SurvivalContent.MachineType type) {
    if (type == SurvivalContent.MachineType.FOOD) {
      buyFood(player);
      return;
    }
    if (type == SurvivalContent.MachineType.POWER) {
      if (powered()) {
        Texts.info(player, ArenaCopy.survivalMachinePowerAlreadyOn());
        return;
      }
      if (runner.items().spend(player, Map.of("IRON_INGOT", 4, "REDSTONE", 4))) {
        quest.power();
        runner.feedback().play(player, SurvivalFeedback.Cue.POWER);
        runner
            .feedback()
            .animate(
                player,
                runner.map().content().machines().stream()
                    .filter(m -> m.type() == SurvivalContent.MachineType.POWER)
                    .findFirst()
                    .orElseThrow()
                    .block(),
                SurvivalFeedback.Cue.POWER);
        runner.online().forEach(p -> Texts.info(p, ArenaCopy.survivalMachinePowerRestored()));
      }
      return;
    }
    if (!powered()) {
      Texts.error(player, ArenaCopy.survivalMachinePowerRequired(runner.map().powerDistrict()));
      return;
    }
    switch (type) {
      case STONEWARD, GALESTRIDE, EMBERWEAVE, SOULBOND ->
          runner.actions().perk(player, SurvivalPerk.valueOf(type.name()));
      case MYSTERY_BOX ->
          throw new IllegalStateException("Mystery site interaction was not handled");
      case RUNEFORGE -> runner.menus().augment(player);
      case FOOD, POWER -> throw new IllegalStateException("Machine already handled");
    }
  }

  private void buyFood(Player player) {
    if (runner.items().fits(player, Material.BREAD, 3)
        && runner.items().spend(player, FOOD_PRICE)) {
      runner.count().bought(player.getUniqueId(), EmeraldUse.FOOD, FOOD_PRICE);
      runner.items().give(player, Material.BREAD, 3);
      Texts.info(player, ArenaCopy.survivalMachineBoughtBread());
      runner.feedback().play(player, SurvivalFeedback.Cue.PURCHASE);
    }
  }

  private void board(Player player, boolean returning) {
    var now = runner.context().time().instant();
    var id = player.getUniqueId();
    if (travelling(id)) return;
    var onIsland =
        runner.map().content().expedition().area().contains(Places.point(Places.at(player)));
    if (returning != onIsland) {
      Texts.error(player, ArenaCopy.survivalMachineWrongShore());
      return;
    }
    if (!returning && !now.isBefore(boardingWindow)) {
      if (!quest.ready(runner.game().round())) {
        Texts.info(player, ArenaCopy.survivalMachinePlaneNotReady());
        return;
      }
      boardingWindow = now.plusSeconds(5);
      departed = false;
    }
    boarding.put(id, new Boarding(now.plusSeconds(5), returning, Places.at(player).clone()));
    Texts.info(player, ArenaCopy.survivalMachineBoardingStarted());
  }

  void tick() {
    box.tick();
    var now = runner.context().time().instant();
    for (var entry : java.util.List.copyOf(boarding.entrySet())) {
      var player = runner.context().server().getPlayer(entry.getKey());
      var trip = entry.getValue();
      if (player == null
          || runner.downed(entry.getKey())
          || trip.from().distanceSquared(Places.at(player)) > 16) {
        boarding.remove(entry.getKey());
        continue;
      }
      player
          .getWorld()
          .spawnParticle(Particle.CLOUD, Places.at(player).add(0, 1, 0), 12, .4, .2, .4, .02);
      runner
          .hud()
          .hint(
              player,
              ArenaCopy.survivalMachineBoardingHint(
                  Math.max(0, java.time.Duration.between(now, trip.due()).toSeconds())),
              2);
      if (now.isBefore(trip.due())) continue;
      arrive(entry.getKey(), trip, player);
    }
  }

  private void arrive(UUID id, Boarding trip, Player player) {
    if (!trip.returning() && !departed) {
      if (!quest.depart(runner.game().round()))
        throw new IllegalStateException("Plane departure lost its completed requirements");
      departed = true;
    }
    boarding.remove(id);
    runner.map().visit(id, !trip.returning());
    var destination =
        trip.returning()
            ? runner.map().content().expedition().returnTo()
            : runner.map().content().expedition().arrival();
    player.teleport(Places.location(runner.world().world(), destination));
    player.setFallDistance(0);
    player.setVelocity(new org.bukkit.util.Vector());
    player.setNoDamageTicks(40);
    Texts.info(
        player,
        trip.returning()
            ? ArenaCopy.survivalMachineArrivedFortress()
            : ArenaCopy.survivalMachineArrivedOffshore());
  }

  void interrupt(UUID id) {
    boarding.remove(id);
  }

  void leave(UUID id) {
    box.leave(id);
    boarding.remove(id);
    quest.leave(id);
    runner.map().visit(id, false);
  }
}
