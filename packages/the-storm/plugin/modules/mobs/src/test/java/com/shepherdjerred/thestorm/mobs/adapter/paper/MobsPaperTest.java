package com.shepherdjerred.thestorm.mobs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.HarmTarget;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mobs.MobsModule;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.mobs.domain.config.MobsConfig;
import com.shepherdjerred.thestorm.mobs.domain.scaling.Stat;
import com.shepherdjerred.thestorm.mobs.testing.FixedRandom;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Statistic;
import org.bukkit.attribute.Attribute;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Cow;
import org.bukkit.entity.Drowned;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Slime;
import org.bukkit.entity.Zombie;
import org.bukkit.entity.ZombieVillager;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityTransformEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.PluginDescriptionFile;
import org.bukkit.plugin.java.JavaPlugin;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/**
 * The mobs module enabled on MockBukkit with the shipped mobs.yml, the highest roll in every band,
 * and a spawn region covering |x|, |z| <= 16 around the configured anchor.
 */
final class MobsPaperTest {

  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/mobs.yml");
  private static final long HOUR = 60L * 60 * 1_000;
  private static final long FULL = 150 * HOUR;

  private static Consumer<JavaPlugin> enabling = plugin -> {};

  /** A plugin whose enable runs the module, so lifecycle registration is allowed. */
  public static class HarnessPlugin extends JavaPlugin {
    @Override
    public void onEnable() {
      enabling.accept(this);
    }
  }

  /** A spawn region at |x|, |z| <= 16 in "world"; everything else is wilderness. */
  static final class SpawnRegion
      implements Protection, com.shepherdjerred.thestorm.core.protection.HostileMobProtection {
    @Override
    public boolean allowsHostileMobHarm(org.bukkit.Location location) {
      return !SpawnRegion.inside(location);
    }

    static boolean inside(Location location) {
      return location.getWorld().getName().equals("world")
          && Math.abs(location.getBlockX()) <= 16
          && Math.abs(location.getBlockZ()) <= 16;
    }

    @Override
    public Decision check(UUID player, ProtectedAction action, Location location) {
      return inside(location) ? new Decision.Denied(Component.text("spawn")) : Decision.allowed();
    }

    @Override
    public Decision checkHarm(
        UUID attacker, Location attackerAt, HarmTarget target, Location victimAt) {
      return Decision.allowed();
    }

    @Override
    public boolean isPreserved(Location location) {
      return false;
    }

    @Override
    public boolean sameLand(Location a, Location b) {
      return inside(a) == inside(b);
    }
  }

  @TempDir Path directory;
  ServerMock server;
  WorldMock world;
  StormDatabase database;
  MobLevels levels;
  private @Nullable MobsPaper started;
  final FixedRandom random = FixedRandom.highest();
  final SealedWorlds sealed = new SealedWorlds();
  final Map<UUID, Long> playtime = new HashMap<>();
  int lootRolls;

  /** The mob's loot table, as a test double: one rotten flesh per roll. */
  final ExtraLoot loot =
      (mob, killer) -> {
        lootRolls++;
        return List.of(new ItemStack(Material.ROTTEN_FLESH));
      };

  @BeforeEach
  void start() throws IOException {
    server = MockBukkit.mock();
    world = server.addSimpleWorld("world");
    world.setTime(6000);
    Files.writeString(directory.resolve("mobs.yml"), Files.readString(SHIPPED));
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("mobs", MobsModule.class.getClassLoader());
    var services = new Services();
    services.provide(Protection.class, new SpawnRegion());
    services.provide(
        com.shepherdjerred.thestorm.core.protection.HostileMobProtection.class, new SpawnRegion());
    services.provide(
        CatalogCommands.class, CatalogCommands.load(MobsPaperTest.class.getClassLoader()));
    services.provide(SealedWorlds.class, sealed);
    var afk =
        new com.shepherdjerred.thestorm.essentials.app.AfkTracker(
            InstantSource.system(),
            java.time.Duration.ofMinutes(5),
            com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled());
    services.provide(com.shepherdjerred.thestorm.essentials.app.AfkStatus.class, afk);
    services.provide(com.shepherdjerred.thestorm.essentials.app.ActivityFeed.class, afk);
    services.provide(
        ManagedGameplay.class,
        new ManagedGameplay((key, actor) -> CompletableFuture.completedFuture(false), () -> {}));
    enabling =
        plugin -> {
          var context =
              new ModuleContext(
                  plugin,
                  plugin.getLifecycleManager(),
                  new PaperScheduler(plugin),
                  new DirectComputePool(),
                  database,
                  services,
                  directory,
                  InstantSource.system(),
                  random,
                  plugin.getComponentLogger(),
                  com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled());
          var config = ConfigFiles.load(directory.resolve("mobs.yml"), MobsConfig.class);
          started =
              MobsPaper.start(
                  context,
                  config,
                  () -> services.require(Protection.class),
                  new MobsPaper.Hooks(
                      loot, (mob, name) -> name.run(), id -> playtime.getOrDefault(id, 0L)));
        };
    MockBukkit.loadWith(
        HarnessPlugin.class,
        new PluginDescriptionFile("TheStorm", "1", HarnessPlugin.class.getName()));
    levels = present(started).levels();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
    database.close();
  }

  Location at(double x) {
    return new Location(world, x, 5, 0);
  }

  static <T> T present(@Nullable T value) {
    if (value == null) {
      throw new AssertionError("expected a value");
    }
    return value;
  }

  static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  @Test
  void aSealedWorldLevelsNoMobs() {
    sealed.seal("wilds");
    var wilds = server.addSimpleWorld("wilds");
    wilds.setTime(6000);

    var zombie = wilds.spawn(new Location(wilds, 3000, 5, 0), Zombie.class, SpawnReason.NATURAL);

    assertThat(levels.levelOf(zombie)).isEmpty();
    assertThat(zombie.customName()).isNull();
  }

  @Test
  void aNaturalZombieFarFromSpawnIsLevelledWithKeyedModifiersAndANameplate() {
    playerAt(at(3000), FULL);
    var zombie = world.spawn(at(3000), Zombie.class, SpawnReason.NATURAL);

    // Band 2500 rolls 12; at y 5 the shallower depth curve adds 3.
    assertThat(levels.levelOf(zombie)).hasValue(15);
    var health = present(zombie.getAttribute(Attribute.MAX_HEALTH));
    var modifier = present(health.getModifier(MobKeys.modifier(Stat.MAX_HEALTH)));
    assertThat(modifier.getAmount()).isCloseTo(0.8 * 14 / 99, within(1e-9));
    assertThat(zombie.getHealth()).isEqualTo(health.getValue());
    var name = present(zombie.customName());
    assertThat(plain(name)).startsWith("Lv 15 ");
    assertThat(zombie.isCustomNameVisible()).isFalse();
  }

  private Player playerAt(Location at, long activeMillis) {
    var player = server.addPlayer();
    player.teleport(at);
    playtime.put(player.getUniqueId(), activeMillis);
    return player;
  }

  @Test
  void theLeastExperiencedNearbyPlayerSetsTheCeilingUntilBothReach150Hours() {
    var site = new Location(world, 11_000, -60, 0);
    playerAt(site, FULL);
    var newcomer = playerAt(site.clone().add(0, 0, 96), 75 * HOUR);
    playerAt(site.clone().add(0, 0, 150), 0);
    playerAt(site.clone().add(100, 0, 100), 0);
    playerAt(site, 0).setGameMode(GameMode.SPECTATOR);
    playerAt(site, 0).setAffectsSpawning(false);

    // Half the time on the ease-in curve is a quarter of the way: 1 + floor(0.25 * 99).
    assertThat(levels.levelOf(world.spawn(site, Zombie.class, SpawnReason.NATURAL))).hasValue(25);
    playtime.put(newcomer.getUniqueId(), 12 * HOUR);
    assertThat(levels.levelOf(world.spawn(site, Zombie.class, SpawnReason.NATURAL))).hasValue(1);
    playtime.put(newcomer.getUniqueId(), FULL - 1);
    assertThat(levels.levelOf(world.spawn(site, Zombie.class, SpawnReason.NATURAL))).hasValue(99);
    playtime.put(newcomer.getUniqueId(), FULL);
    assertThat(levels.levelOf(world.spawn(site, Zombie.class, SpawnReason.NATURAL))).hasValue(100);
  }

  EntityDamageByEntityEvent hit(LivingEntity cause, Player player, double damage) {
    var source =
        DamageSource.builder(DamageType.MOB_ATTACK)
            .withCausingEntity(cause)
            .withDirectEntity(cause)
            .build();
    player.setNoDamageTicks(0);
    player.setHealth(20);
    var event = ((PlayerMock) player).simulateDamage(damage, source);
    assertThat(event).isInstanceOf(EntityDamageByEntityEvent.class);
    return (EntityDamageByEntityEvent) event;
  }

  @Test
  void mobDamageToAPlayerRisesFromNormalToHardWithTheirOwnProgression() {
    var zombie = world.spawn(at(3000), Zombie.class, SpawnReason.SPAWNER);
    var newcomer = playerAt(at(3000), 0);
    var halfway = playerAt(at(3000), 75 * HOUR);
    var veteran = playerAt(at(3000), FULL);
    var longtimer = playerAt(at(3000), 2 * FULL);

    assertThat(hit(zombie, newcomer, 4).getDamage()).isEqualTo(4);
    assertThat(hit(zombie, halfway, 4).getDamage()).isCloseTo(4.5, within(1e-9));
    assertThat(hit(zombie, veteran, 4).getDamage()).isCloseTo(6, within(1e-9));
    assertThat(hit(zombie, longtimer, 4).getDamage()).isCloseTo(6, within(1e-9));
  }

  @Test
  void playerAttacksAndSealedWorldsKeepTheirDamage() {
    var veteran = playerAt(at(3000), FULL);
    var attacker = playerAt(at(3000), FULL);
    assertThat(hit(attacker, veteran, 4).getDamage()).isEqualTo(4);

    sealed.seal("arena");
    var arena = server.addSimpleWorld("arena");
    var zombie = arena.spawn(new Location(arena, 0, 5, 0), Zombie.class, SpawnReason.NATURAL);
    veteran.teleport(new Location(arena, 1, 5, 0));
    assertThat(hit(zombie, veteran, 4).getDamage()).isEqualTo(4);
  }

  @Test
  void aSpawnWithoutPlayersStartsAtLevelOne() {
    assertThat(levels.levelOf(world.spawn(at(40_000), Zombie.class, SpawnReason.NATURAL)))
        .hasValue(1);
  }

  @Test
  void loadingSavedMobsRefreshesOldModifiersWithoutHealingOrRenaming() {
    playerAt(at(3000), FULL);
    var zombie = world.spawn(at(3000), Zombie.class, SpawnReason.NATURAL);
    var health = present(zombie.getAttribute(Attribute.MAX_HEALTH));
    var key = MobKeys.modifier(Stat.MAX_HEALTH);
    var modifier = present(health.getModifier(key));
    health.removeModifier(key);
    health.addModifier(
        new org.bukkit.attribute.AttributeModifier(
            key, 1.1 * 14 / 49, modifier.getOperation(), modifier.getSlotGroup()));
    zombie.setHealth(7);
    zombie.customName(Component.text("Gerald"));

    server
        .getPluginManager()
        .callEvent(new EntitiesLoadEvent(world.getChunkAt(at(3000)), List.of(zombie)));

    assertThat(levels.levelOf(zombie)).hasValue(15);
    assertThat(present(health.getModifier(key)).getAmount()).isCloseTo(0.8 * 14 / 99, within(1e-9));
    assertThat(zombie.getHealth()).isEqualTo(7);
    assertThat(zombie.customName()).isEqualTo(Component.text("Gerald"));
  }

  @Test
  void connectedTimeDoesNotRaiseTheActivePlayCeiling() {
    var site = new Location(world, 11_000, -60, 0);
    playerAt(site, 0).setStatistic(Statistic.PLAY_ONE_MINUTE, 100 * 60 * 60 * 20);

    assertThat(levels.levelOf(world.spawn(site, Zombie.class, SpawnReason.NATURAL))).hasValue(1);
  }

  @Test
  void naturalMonstersCannotSpawnInTheSpawnRegion() {
    var zombie = world.spawn(at(5), Zombie.class, SpawnReason.NATURAL);

    assertThat(zombie.isValid()).isFalse();
    assertThat(levels.levelOf(zombie)).isEmpty();
  }

  @Test
  void otherSpawnsInTheSpawnRegionStayVanilla() {
    var zombie = world.spawn(at(5), Zombie.class, SpawnReason.SPAWNER_EGG);

    assertThat(zombie.isValid()).isTrue();
    assertThat(levels.levelOf(zombie)).isEmpty();
    assertThat(zombie.customName()).isNull();
  }

  @Test
  void pluginSpawnsPassiveMobsAndArenaMobsStayVanilla() {
    assertThat(levels.levelOf(world.spawn(at(3000), Zombie.class, SpawnReason.CUSTOM))).isEmpty();
    assertThat(levels.levelOf(world.spawn(at(3000), Cow.class, SpawnReason.NATURAL))).isEmpty();
    var arena =
        world.spawn(
            at(3000),
            Zombie.class,
            SpawnReason.NATURAL,
            zombie ->
                zombie
                    .getPersistentDataContainer()
                    .set(
                        new NamespacedKey("thestorm", "arena_entity"),
                        PersistentDataType.BOOLEAN,
                        true));
    assertThat(levels.levelOf(arena)).isEmpty();
  }

  @Test
  void strippingPutsAMobBackToVanilla() {
    playerAt(at(3000), FULL);
    var zombie = world.spawn(at(3000), Zombie.class, SpawnReason.NATURAL);

    levels.strip(zombie);

    assertThat(levels.levelOf(zombie)).isEmpty();
    Map.of(
            Stat.MAX_HEALTH, Attribute.MAX_HEALTH,
            Stat.ATTACK_DAMAGE, Attribute.ATTACK_DAMAGE,
            Stat.MOVEMENT_SPEED, Attribute.MOVEMENT_SPEED)
        .forEach((stat, attribute) -> {
          var instance = zombie.getAttribute(attribute);
          if (instance != null) {
            assertThat(instance.getModifier(MobKeys.modifier(stat))).isNull();
          }
        });
    assertThat(zombie.getHealth()).isEqualTo(20);
    assertThat(zombie.customName()).isNull();
    levels.strip(zombie);
  }

  @Test
  void aPlayerRenamedMobKeepsItsNameWhenStripped() {
    var zombie = world.spawn(at(3000), Zombie.class, SpawnReason.NATURAL);
    zombie.customName(Component.text("Gerald"));

    levels.strip(zombie);

    var name = present(zombie.customName());
    assertThat(plain(name)).isEqualTo("Gerald");
  }

  /** A level-100 zombie, with the lowest reward roll so every fraction rounds up. */
  Zombie capped() {
    var site = new Location(world, 40_000, -60, 0);
    playerAt(site, FULL);
    random.moveTo(0.1);
    var zombie = world.spawn(site, Zombie.class, SpawnReason.NATURAL);
    assertThat(levels.levelOf(zombie)).hasValue(100);
    return zombie;
  }

  static DamageSource hitBy(Player player) {
    return DamageSource.builder(DamageType.PLAYER_ATTACK)
        .withCausingEntity(player)
        .withDirectEntity(player)
        .build();
  }

  EntityDeathEvent die(Zombie zombie, DamageSource source, List<ItemStack> drops) {
    var death = new EntityDeathEvent(zombie, source, new ArrayList<>(drops), 10);
    server.getPluginManager().callEvent(death);
    return death;
  }

  @Test
  void anEarnedKillPaysMoreExperienceAndExtraLootTableRolls() {
    var zombie = capped();
    var player = server.addPlayer();
    KillLedger.record(zombie, true, 20);

    var death = die(zombie, hitBy(player), List.of(new ItemStack(Material.ROTTEN_FLESH)));

    // At the cap: XP x(1 + 1.0), and ITEM_DROPS 0.5 is one extra roll (the roll draws 0.1).
    assertThat(death.getDroppedExp()).isEqualTo(20);
    assertThat(lootRolls).isEqualTo(1);
    assertThat(death.getDrops())
        .containsExactly(
            new ItemStack(Material.ROTTEN_FLESH), new ItemStack(Material.ROTTEN_FLESH));
  }

  @Test
  void whatAMobPickedUpIsNeverMultiplied() {
    var zombie = capped();
    var diamonds = new ItemStack(Material.DIAMOND, 32);
    zombie.getEquipment().setItemInMainHand(diamonds);
    var player = server.addPlayer();
    KillLedger.record(zombie, true, 20);

    var death = die(zombie, hitBy(player), List.of(diamonds));

    var diamondsDropped =
        death.getDrops().stream()
            .filter(stack -> stack.getType() == Material.DIAMOND)
            .mapToInt(ItemStack::getAmount)
            .sum();
    assertThat(diamondsDropped).isEqualTo(32);
    assertThat(death.getDrops())
        .filteredOn(stack -> stack.getType() != Material.DIAMOND)
        .containsOnly(new ItemStack(Material.ROTTEN_FLESH));
  }

  @Test
  void killsWithoutAPlayersFinalBlowPayVanilla() {
    var zombie = capped();
    KillLedger.record(zombie, true, 20);

    var lava = die(zombie, DamageSource.builder(DamageType.LAVA).build(), List.of());

    assertThat(lava.getDroppedExp()).isEqualTo(10);
    assertThat(lootRolls).isZero();
  }

  @Test
  void killsMostlyDoneByTrapsOrPetsPayVanilla() {
    var zombie = capped();
    var player = server.addPlayer();
    KillLedger.record(zombie, false, 18);
    KillLedger.record(zombie, true, 2);

    var death = die(zombie, hitBy(player), List.of());

    assertThat(death.getDroppedExp()).isEqualTo(10);
    assertThat(lootRolls).isZero();
  }

  @Test
  void theLedgerKeepsPlayerAndOtherDamageApart() {
    var zombie = capped();
    var player = server.addPlayer();

    KillLedger.record(zombie, true, 4);
    KillLedger.record(zombie, true, 1.5);
    KillLedger.record(zombie, false, 3);
    KillLedger.record(zombie, false, 0);

    assertThat(KillLedger.playerDamage(zombie)).isEqualTo(5.5);
    assertThat(KillLedger.otherDamage(zombie)).isEqualTo(3);
    assertThat(KillLedger.playerHit(player)).contains(player);
    assertThat(KillLedger.playerHit(zombie)).isEmpty();
    assertThat(KillLedger.finalBlow(hitBy(player))).contains(player);
    assertThat(KillLedger.finalBlow(DamageSource.builder(DamageType.FALL).build())).isEmpty();
  }

  @Test
  void onlyTheWorldsOwnSpawnsAreLevelled() {
    assertThat(levels.levelOf(world.spawn(at(3000), Zombie.class, SpawnReason.JOCKEY))).isPresent();
    for (var reason :
        List.of(
            SpawnReason.REINFORCEMENTS,
            SpawnReason.SLIME_SPLIT,
            SpawnReason.RAID,
            SpawnReason.NETHER_PORTAL,
            SpawnReason.SPAWNER,
            SpawnReason.DISPENSE_EGG)) {
      assertThat(levels.levelOf(world.spawn(at(3000), Zombie.class, reason))).isEmpty();
    }
  }

  @Test
  void aConvertedMobKeepsItsLevelUnderItsOwnName() {
    playerAt(at(3000), FULL);
    var zombie = world.spawn(at(3000), Zombie.class, SpawnReason.NATURAL);
    var drowned = world.spawn(at(3000), Drowned.class, SpawnReason.DROWNED);
    // Conversion copies the zombie's name and data onto the drowned.
    drowned.customName(zombie.customName());
    drowned.getPersistentDataContainer().set(MobKeys.LEVEL, PersistentDataType.INTEGER, 15);

    server
        .getPluginManager()
        .callEvent(
            new EntityTransformEvent(
                zombie, List.of(drowned), EntityTransformEvent.TransformReason.DROWNED));

    assertThat(levels.levelOf(drowned)).hasValue(15);
    assertThat(drowned.customName()).isEqualTo(((LevelApplier) levels).nameplate(drowned, 15));
    assertThat(drowned.customName()).isNotEqualTo(zombie.customName());
  }

  @Test
  void splitSlimesDropTheirInheritedLevel() {
    playerAt(at(3000), FULL);
    var zombie = world.spawn(at(3000), Zombie.class, SpawnReason.NATURAL);
    var slime = world.spawn(at(3000), Slime.class, SpawnReason.SLIME_SPLIT);
    slime.customName(zombie.customName());
    slime.getPersistentDataContainer().set(MobKeys.LEVEL, PersistentDataType.INTEGER, 15);

    server
        .getPluginManager()
        .callEvent(
            new EntityTransformEvent(
                zombie, List.of(slime), EntityTransformEvent.TransformReason.SPLIT));

    assertThat(levels.levelOf(slime)).isEmpty();
    assertThat(slime.customName()).isNull();
  }

  @Test
  void aConversionToAnExcludedTypeClearsTheInheritedLevel() {
    playerAt(at(3000), FULL);
    var zombie = world.spawn(at(3000), Zombie.class, SpawnReason.NATURAL);
    var converted = world.spawn(at(3000), ZombieVillager.class, SpawnReason.CUSTOM);
    converted.customName(zombie.customName());
    converted.getPersistentDataContainer().set(MobKeys.LEVEL, PersistentDataType.INTEGER, 15);

    server
        .getPluginManager()
        .callEvent(
            new EntityTransformEvent(
                zombie, List.of(converted), EntityTransformEvent.TransformReason.INFECTION));

    assertThat(levels.levelOf(converted)).isEmpty();
    assertThat(converted.customName()).isNull();
  }

  @Test
  void levelsSurviveAsModifiersNotBaseValues() {
    playerAt(at(3000), FULL);
    var zombie = world.spawn(at(3000), Zombie.class, SpawnReason.NATURAL);
    var health = present(zombie.getAttribute(Attribute.MAX_HEALTH));

    assertThat(health.getBaseValue()).isEqualTo(20);
    assertThat(health.getValue()).isGreaterThan(20);
  }

  @Test
  void unknownNamesInTheConfigStopTheModule() throws IOException {
    MockBukkit.unmock();
    database.close();
    server = MockBukkit.mock();
    world = server.addSimpleWorld("world");
    Files.writeString(
        directory.resolve("mobs.yml"), Files.readString(SHIPPED).replace("[warden,", "[wardenn,"));
    database = StormDatabase.open(directory.resolve("t.db"));
    var services = new Services();
    services.provide(Protection.class, new SpawnRegion());
    services.provide(SealedWorlds.class, new SealedWorlds());
    var plugin = MockBukkit.createMockPlugin("TheStorm");
    var context =
        new ModuleContext(
            plugin,
            plugin.getLifecycleManager(),
            new PaperScheduler(plugin),
            new DirectComputePool(),
            database,
            services,
            directory,
            InstantSource.system(),
            FixedRandom.highest(),
            plugin.getComponentLogger(),
            com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled());

    assertThatThrownBy(() -> new MobsModule().enable(context)).hasMessageContaining("wardenn");
  }
}
