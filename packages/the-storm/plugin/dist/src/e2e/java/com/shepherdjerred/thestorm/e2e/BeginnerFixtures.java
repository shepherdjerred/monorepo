package com.shepherdjerred.thestorm.e2e;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.TheStormPlugin;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import io.papermc.paper.command.brigadier.BasicCommand;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.plugin.lifecycle.event.types.LifecycleEvents;
import java.util.Map;
import org.bukkit.Difficulty;
import org.bukkit.NamespacedKey;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.command.RemoteConsoleCommandSender;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.Drowned;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Stray;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.potion.PotionEffectType;
import org.jspecify.annotations.Nullable;
import tools.jackson.databind.json.JsonMapper;

/** Native damage and shared-level probes, only in the disposable offline fixtures jar. */
final class BeginnerFixtures implements BasicCommand {
  private static final String PACK_TAG = "storm-progression-fixture";
  private final JavaPlugin plugin;
  private @Nullable Difficulty previousFixtureDifficulty;

  BeginnerFixtures(JavaPlugin plugin) {
    this.plugin = plugin;
  }

  void register() {
    plugin
        .getLifecycleManager()
        .registerEventHandler(
            LifecycleEvents.COMMANDS,
            event -> {
              event.registrar().register("storm-fixture-beginners", this);
              event.registrar().register("storm-fixture-mob-pack", this::mobPack);
            });
  }

  @Override
  public void execute(CommandSourceStack source, String[] args) {
    if (!(source.getSender() instanceof ConsoleCommandSender)
        && !(source.getSender() instanceof RemoteConsoleCommandSender)) {
      throw new IllegalArgumentException("beginner fixture requires the disposable console");
    }
    if (args.length != 2)
      throw new IllegalArgumentException("expected beginner and control player names");
    var player = requireNonNull(plugin.getServer().getPlayerExact(args[0]));
    var control = requireNonNull(plugin.getServer().getPlayerExact(args[1]));
    if (!player.getWorld().getName().equals("frontier"))
      throw new IllegalArgumentException("probe requires frontier");
    if (!control.getWorld().equals(player.getWorld())
        || control.getLocation().distanceSquared(player.getLocation()) > 100)
      throw new IllegalArgumentException("control player must be nearby in frontier");
    var storm =
        (TheStormPlugin)
            requireNonNull(plugin.getServer().getPluginManager().getPlugin("TheStorm"));
    var levels = storm.service(MobLevels.class);
    var originalDifficulty = player.getWorld().getDifficulty();
    player.getWorld().setDifficulty(Difficulty.HARD);
    try {
      probe(source, player, control, levels);
    } finally {
      player.getWorld().setDifficulty(originalDifficulty);
    }
  }

  private static void probe(
      CommandSourceStack source, Player player, Player control, MobLevels levels) {
    var at = requireNonNull(player.getLocation());
    // Natural spawn initialization can choose a baby, which the real level policy excludes.
    // Set the intended adult body before CreatureSpawnEvent runs through that policy.
    var zombie =
        at.getWorld()
            .spawn(at.clone().add(2, 0, 0), Zombie.class, SpawnReason.NATURAL, Zombie::setAdult);
    zombie.setAI(false);
    zombie.setSilent(true);
    var creeper = at.getWorld().spawn(at.clone().add(3, 0, 0), Creeper.class, SpawnReason.NATURAL);
    creeper.setAI(false);
    var arrow = at.getWorld().spawn(at.clone().add(0, 2, 0), Arrow.class);
    arrow.setShooter(zombie);
    try {
      var projectile =
          DamageSource.builder(DamageType.ARROW)
              .withCausingEntity(zombie)
              .withDirectEntity(arrow)
              .build();
      var explosion =
          DamageSource.builder(DamageType.EXPLOSION)
              .withCausingEntity(creeper)
              .withDirectEntity(creeper)
              .build();
      var melee = damage(player, () -> zombie.attack(player));
      var normalMelee = damage(control, () -> zombie.attack(control));
      var ranged = damage(player, () -> player.damage(10, projectile));
      var normalRanged = damage(control, () -> control.damage(10, projectile));
      var blast = damage(player, () -> player.damage(10, explosion));
      var normalBlast = damage(control, () -> control.damage(10, explosion));
      var result =
          Map.of(
              "zombieAdult",
              zombie.isAdult(),
              "zombieLevel",
              levels.levelOf(zombie).orElseThrow(),
              "creeperLevel",
              levels.levelOf(creeper).orElseThrow(),
              "melee",
              melee,
              "ranged",
              ranged,
              "blast",
              blast,
              "normalMelee",
              normalMelee,
              "normalRanged",
              normalRanged,
              "normalBlast",
              normalBlast);
      source.getSender().sendMessage(JsonMapper.builder().build().writeValueAsString(result));
    } finally {
      zombie.remove();
      creeper.remove();
      arrow.remove();
      player.setHealth(20);
      control.setHealth(20);
    }
  }

  private static double damage(Player player, Runnable attack) {
    player.getInventory().clear();
    player.setHealth(20);
    player.setAbsorptionAmount(0);
    player.setNoDamageTicks(0);
    attack.run();
    return 20 - player.getHealth();
  }

  private void mobPack(CommandSourceStack source, String[] args) {
    if (!(source.getSender() instanceof RemoteConsoleCommandSender)) {
      throw new IllegalArgumentException("combat fixture requires the disposable RCON console");
    }
    var player = requireNonNull(plugin.getServer().getPlayerExact(args[0]));
    if (!player.getWorld().getName().equals("frontier")) {
      throw new IllegalArgumentException("combat fixture requires Frontier");
    }
    switch (args[1]) {
      case "inspect" ->
          source
              .getSender()
              .sendMessage(player.hasPotionEffect(PotionEffectType.SLOWNESS) ? "slowed" : "clear");
      case "diagnose" -> {
        source
            .getSender()
            .sendMessage(
                "Frontier difficulty="
                    + player.getWorld().getDifficulty()
                    + ", player mode="
                    + player.getGameMode());
        for (var mob : player.getWorld().getEntitiesByClass(Mob.class)) {
          if (mob.getScoreboardTags().contains(PACK_TAG)) {
            source
                .getSender()
                .sendMessage(
                    "target="
                        + player.equals(mob.getTarget())
                        + ", los="
                        + mob.hasLineOfSight(player)
                        + ", level="
                        + mob.getPersistentDataContainer()
                            .get(
                                new NamespacedKey("thestorm", "mob_level"),
                                PersistentDataType.INTEGER)
                        + ", health="
                        + mob.getHealth());
          }
        }
      }
      case "exchange" -> {
        for (var mob : player.getWorld().getEntitiesByClass(Mob.class)) {
          if (mob.getScoreboardTags().contains(PACK_TAG)) {
            tradeHit(mob, player);
          }
        }
      }
      case "spawn" -> {
        var count = Integer.parseInt(args[2]);
        Class<? extends Mob> type =
            switch (args[3]) {
              case "stray" -> Stray.class;
              case "zombie" -> Zombie.class;
              case "drowned" -> Drowned.class;
              case "creeper" -> Creeper.class;
              default -> throw new IllegalArgumentException("unknown combat fixture species");
            };
        var at = requireNonNull(player.getLocation());
        previousFixtureDifficulty = at.getWorld().getDifficulty();
        at.getWorld().setDifficulty(Difficulty.NORMAL);
        for (var index = 0; index < count; index++) {
          var mob = at.getWorld().spawn(at.clone().add(2.5, 0, index - count / 2), type);
          mob.addScoreboardTag(PACK_TAG);
          mob.setAware(false);
          if (mob instanceof Stray stray) stray.setShouldBurnInDay(false);
          if (mob instanceof Zombie zombie) zombie.setShouldBurnInDay(false);
          mob.setPersistenceRequired(true);
          mob.setGravity(false);
          mob.getEquipment().clear();
          for (var key : new String[] {"mob_level", "mob_natural_level", "mob_reward_level"}) {
            mob.getPersistentDataContainer()
                .set(new NamespacedKey("thestorm", key), PersistentDataType.INTEGER, 50);
          }
          mob.setTarget(player);
          tradeHit(mob, player);
        }
        source.getSender().sendMessage("engaged");
      }
      case "cleanup" -> {
        for (var mob : player.getWorld().getEntitiesByClass(Mob.class)) {
          if (mob.getScoreboardTags().contains(PACK_TAG)) mob.remove();
        }
        if (previousFixtureDifficulty != null) {
          player.getWorld().setDifficulty(previousFixtureDifficulty);
          previousFixtureDifficulty = null;
        }
      }
      default -> throw new IllegalArgumentException("expected inspect, diagnose, spawn or cleanup");
    }
  }

  private static void tradeHit(Mob mob, Player player) {
    player.setNoDamageTicks(0);
    var attack =
        DamageSource.builder(DamageType.MOB_ATTACK)
            .withCausingEntity(mob)
            .withDirectEntity(mob)
            .build();
    player.damage(1, attack);
  }
}
