package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocksWorldTest.MemoryStore;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.Spells;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.Toolbox;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.cast.CastMode;
import com.shepherdjerred.thestorm.spells.domain.config.SeasonalSpellSettings;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.time.Duration;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Cow;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Zombie;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Behavior tests for Winter Vigil spells ({@code snowglobe} and {@code hearthglow}). */
final class WinterVigilSpellsTest {

  private static final UUID TOWN = UUID.fromString("00000000-0000-0000-0000-000000000042");

  private final Harness harness = new Harness();
  private final MemoryStore store = new MemoryStore();
  private final SpellState state = new SpellState();
  private final SpellItems items = new SpellItems(harness.plugin, harness.config);

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private record Rig(Toolbox tools, CastFlow flow, TemporaryBlocks blocks) {}

  private Rig rig(Map<UUID, UUID> towns) {
    var guard = new Guard(harness.protection);
    var targets = new Targets(SpellsPaper.immune(harness.config));
    var harm = harness.harm(guard, state, WinterVigilSpellsTest::serverDamage);
    var fx = SpellsPaper.fx(harness.config);
    var sealed = new SealedWorlds();
    var parts =
        new Lasting.Parts(harness.server, harness.clock, targets, guard, harm, fx, state, sealed);
    TownMembership membership = player -> Optional.ofNullable(towns.get(player));
    var allies = new Allies(Optional.of(membership));
    var summons = new Summons(parts, allies);
    var blocks =
        new TemporaryBlocks(
                store,
                new TemporaryBlocks.Dependencies(
                    harness.server,
                    harness.clock,
                    harness.async,
                    harness.protection,
                    harness.changes))
            .withLoader((at, key) ->
                CompletableFuture.completedFuture(at.getBlockAt(key.x(), key.y(), key.z())));
    var tools =
        new Toolbox(
            targets,
            guard,
            harm,
            new Teleports(guard),
            blocks,
            state,
            new Waypoints(store, harness.async),
            fx,
            harness.say,
            harness.server,
            harness.clock,
            RandomGenerator.of("L64X128MixRandom"),
            sealed,
            harness.changes,
            new SpellProjectiles(harm, targets, fx, new ServerClock(harness.server, harness.clock)),
            new MobControl(targets, guard, harness.server, harness.clock),
            allies,
            new WispLights(
                state.wisps(), blocks, guard, new ServerClock(harness.server, harness.clock)),
            new Lasting(parts),
            summons,
            new SpellFlight(
                new SpellFlight.Parts(
                    harness.plugin,
                    new ServerClock(harness.server, harness.clock),
                    guard,
                    sealed,
                    state,
                    summons,
                    Optional::empty,
                    harness.say)),
            new Spellbinds(parts),
            caster -> true);
    var flow =
        new CastFlow(
            Spells.create(harness.config.spells(), tools),
            harness.config.spells(),
            tools,
            new CastFlow.Dependencies(
                new PaperScheduler(harness.plugin), ProductAnalytics.disabled(), new SpellCasts()));
    state.markReady();
    return new Rig(tools, flow, blocks);
  }

  private static boolean serverDamage(LivingEntity target, double amount, Player source) {
    target.setHealth(Math.max(0, target.getHealth() - amount));
    return true;
  }

  private PlayerMock spellcaster(String name, double x, SpellKind learned) {
    var player = new SightWorld.SeeingPlayer(harness.server, name);
    harness.server.addPlayer(player);
    player.addAttachment(harness.plugin, Track.SPELLCASTER.permission(2), true);
    player.addAttachment(harness.plugin, SpellScrolls.learnedPermission(learned.id()), true);
    player.teleport(new Location(harness.world, x, 64, 0.5));
    return player;
  }

  private boolean cast(Rig rig, PlayerMock caster, SpellKind kind) {
    var focus = items.focus(kind, caster.getUniqueId(), 1);
    caster.getInventory().setItemInMainHand(focus);
    var slot = 9;
    for (var reagent : harness.config.spells().entry(kind).reagents().entrySet()) {
      caster
          .getInventory()
          .setItem(
              slot++,
              ItemStack.of(
                  PaperNames.item(reagent.getKey()).orElseThrow(), reagent.getValue() * 2));
    }
    return rig.flow().cast(caster, kind, CastMode.FOCUS, focus);
  }

  @Test
  void winterVigilSpellsAreTierTwoAndRequireLearnedPermission() {
    var snowglobe = harness.config.spells().entry(SpellKind.SNOWGLOBE);
    var hearthglow = harness.config.spells().entry(SpellKind.HEARTHGLOW);

    assertThat(snowglobe.tier()).isEqualTo(2);
    assertThat(snowglobe.learned()).isTrue();
    assertThat(hearthglow.tier()).isEqualTo(2);
    assertThat(hearthglow.learned()).isTrue();
  }

  @Test
  void snowglobeChillsHostilesClearsFireAndFrostAndMendsAlliesWithoutChangingBlocks() {
    var caster = spellcaster("Caster", -20.5, SpellKind.SNOWGLOBE);
    var ally = new SightWorld.SeeingPlayer(harness.server, "Ally");
    var stranger = new SightWorld.SeeingPlayer(harness.server, "Stranger");
    harness.server.addPlayer(ally);
    harness.server.addPlayer(stranger);
    ally.teleport(new Location(harness.world, -17.5, 64, 0.5));
    stranger.teleport(new Location(harness.world, -18.5, 64, 0.5));
    var rig = rig(Map.of(caster.getUniqueId(), TOWN, ally.getUniqueId(), TOWN));

    caster.setFireTicks(100);
    caster.setFreezeTicks(120);
    ally.setFireTicks(80);
    ally.setFreezeTicks(100);
    stranger.setFireTicks(80);
    stranger.setFreezeTicks(100);

    var insideZombie =
        harness.world.spawn(new Location(harness.world, -16.5, 64, 0.5), Zombie.class);
    var outsideZombie =
        harness.world.spawn(new Location(harness.world, -40.5, 64, 0.5), Zombie.class);
    var cow = harness.world.spawn(new Location(harness.world, -17.5, 64, 2.5), Cow.class);

    assertThat(cast(rig, caster, SpellKind.SNOWGLOBE)).isTrue();
    rig.tools().lasting().tick();

    assertThat(harness.recordedChanges).isEmpty();
    assertThat(store.rows).isEmpty();
    assertThat(caster.getFireTicks()).isZero();
    assertThat(caster.getFreezeTicks()).isZero();
    assertThat(ally.getFireTicks()).isZero();
    assertThat(ally.getFreezeTicks()).isZero();
    assertThat(caster.getPotionEffect(PotionEffectType.REGENERATION))
        .isNotNull()
        .satisfies(effect -> assertThat(effect.getAmplifier()).isZero());
    assertThat(ally.getPotionEffect(PotionEffectType.REGENERATION))
        .isNotNull()
        .satisfies(effect -> assertThat(effect.getAmplifier()).isZero());

    assertThat(stranger.getFireTicks()).isPositive();
    assertThat(stranger.getFreezeTicks()).isPositive();
    assertThat(stranger.hasPotionEffect(PotionEffectType.REGENERATION)).isFalse();

    var settings =
        harness
            .config
            .spells()
            .settings(SpellKind.SNOWGLOBE, SeasonalSpellSettings.Snowglobe.class);
    assertThat(insideZombie.getPotionEffect(PotionEffectType.SLOWNESS))
        .isNotNull()
        .satisfies(
            effect -> assertThat(effect.getAmplifier()).isEqualTo(settings.slownessAmplifier()));
    assertThat(outsideZombie.hasPotionEffect(PotionEffectType.SLOWNESS)).isFalse();
    assertThat(cow.hasPotionEffect(PotionEffectType.SLOWNESS)).isFalse();
  }

  @Test
  void snowglobeWorksSafelyInsideProtectedClaim() {
    var caster = spellcaster("Caster", 20.5, SpellKind.SNOWGLOBE);
    var rig = rig(Map.of());
    caster.setFireTicks(60);
    caster.setFreezeTicks(90);
    var claimZombie = harness.world.spawn(new Location(harness.world, 22.5, 64, 0.5), Zombie.class);

    assertThat(cast(rig, caster, SpellKind.SNOWGLOBE)).isTrue();
    rig.tools().lasting().tick();

    assertThat(harness.recordedChanges).isEmpty();
    assertThat(caster.getFireTicks()).isZero();
    assertThat(caster.getFreezeTicks()).isZero();
    assertThat(caster.hasPotionEffect(PotionEffectType.REGENERATION)).isTrue();
    assertThat(claimZombie.hasPotionEffect(PotionEffectType.SLOWNESS)).isFalse();
  }

  @Test
  void hearthglowPlacesAndRevertsTemporaryLightClearsFrostPulsesRegenAndPushesHostiles() {
    var caster = spellcaster("Caster", -20.5, SpellKind.HEARTHGLOW);
    var ally = new SightWorld.SeeingPlayer(harness.server, "Ally");
    harness.server.addPlayer(ally);
    ally.teleport(new Location(harness.world, -17.5, 64, 0.5));
    var rig = rig(Map.of(caster.getUniqueId(), TOWN, ally.getUniqueId(), TOWN));

    var lightBlock = caster.getEyeLocation().getBlock();
    lightBlock.setType(Material.AIR);

    caster.setFreezeTicks(100);
    ally.setFreezeTicks(100);
    var zombie = harness.world.spawn(new Location(harness.world, -17.5, 64, 0.5), Zombie.class);
    zombie.setVelocity(new Vector(0, 0, 0));
    var cow = harness.world.spawn(new Location(harness.world, -17.5, 64, 2.5), Cow.class);
    cow.setVelocity(new Vector(0, 0, 0));

    assertThat(cast(rig, caster, SpellKind.HEARTHGLOW)).isTrue();
    assertThat(lightBlock.getType()).isEqualTo(Material.LIGHT);
    assertThat(rig.blocks().holds(lightBlock)).isTrue();

    rig.tools().lasting().tick();

    assertThat(caster.getFreezeTicks()).isZero();
    assertThat(ally.getFreezeTicks()).isZero();
    assertThat(caster.getPotionEffect(PotionEffectType.REGENERATION))
        .isNotNull()
        .satisfies(effect -> assertThat(effect.getAmplifier()).isZero());
    assertThat(ally.getPotionEffect(PotionEffectType.REGENERATION))
        .isNotNull()
        .satisfies(effect -> assertThat(effect.getAmplifier()).isZero());
    assertThat(zombie.getVelocity().getX()).isPositive();
    assertThat(cow.getVelocity()).isEqualTo(new Vector(0, 0, 0));

    var settings =
        harness
            .config
            .spells()
            .settings(SpellKind.HEARTHGLOW, SeasonalSpellSettings.Hearthglow.class);
    harness.clock.advance(Duration.ofSeconds(settings.durationSeconds()));
    rig.blocks().sweep();

    assertThat(lightBlock.getType()).isEqualTo(Material.AIR);
    assertThat(rig.blocks().holds(lightBlock)).isFalse();
  }

  @Test
  void hearthglowSkipsLightBlockInProtectedClaimWhileStillWarmingCaster() {
    var caster = spellcaster("Caster", 20.5, SpellKind.HEARTHGLOW);
    var rig = rig(Map.of());
    var lightBlock = caster.getEyeLocation().getBlock();
    lightBlock.setType(Material.AIR);
    caster.setFreezeTicks(100);
    var claimZombie = harness.world.spawn(new Location(harness.world, 22.5, 64, 0.5), Zombie.class);
    claimZombie.setVelocity(new Vector(0, 0, 0));

    assertThat(cast(rig, caster, SpellKind.HEARTHGLOW)).isTrue();
    rig.tools().lasting().tick();

    assertThat(lightBlock.getType()).isEqualTo(Material.AIR);
    assertThat(harness.recordedChanges).isEmpty();
    assertThat(store.rows).isEmpty();
    assertThat(caster.getFreezeTicks()).isZero();
    assertThat(caster.hasPotionEffect(PotionEffectType.REGENERATION)).isTrue();
    assertThat(claimZombie.getVelocity()).isEqualTo(new Vector(0, 0, 0));
  }
}
