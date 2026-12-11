package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.fail;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocksWorldTest.MemoryStore;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.Spells;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.Toolbox;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.Waypoint;
import com.shepherdjerred.thestorm.spells.domain.cast.CastMode;
import com.shepherdjerred.thestorm.spells.domain.cast.CooldownKey;
import com.shepherdjerred.thestorm.spells.domain.cast.ReagentPlan;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.temporary.TemporaryBlock;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.attribute.Attribute;
import org.bukkit.block.data.Ageable;
import org.bukkit.block.data.Lightable;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Snowball;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.MenuType;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.BoundingBox;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockbukkit.mockbukkit.entity.EntityMock;
import org.mockbukkit.mockbukkit.entity.HorseMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * The safety net every spell, old or new, must pass: cast through the real cast flow by a
 * Spellcaster V who knows every spell and carries its reagents, in a scene with monsters, another
 * player, an animal, a wall, fire, crops, ore and water. In the wilderness the cast must not throw.
 * Inside a claim where the caster is an outsider with PvP off, it must not throw either, and it
 * must leave the claim's blocks, the other player and the animal exactly as they were.
 *
 * <p>MockBukkit lacks the server's ray traces, so the scene is a {@link SightWorld}.
 */
final class SpellGuardTest {

  /** Wilderness: west of x = 0 in {@link FakeProtection}. */
  private static final int WILDERNESS = -100;

  /** Aegis's claim: east of x = 0, where the caster is not a resident. */
  private static final int CLAIM = 100;

  private static final int FLOOR = 63;

  /** The first backpack slot. */
  private static final int REAGENT_SLOTS = 9;

  /**
   * Spells the scene cannot set off, and why. Every other spell must go off in the wilderness, so a
   * new spell either works in this scene or says here why it cannot.
   */
  private static final Map<SpellKind, String> REFUSED_IN_THE_SCENE =
      Map.of(
          SpellKind.CARPET,
          "the caster stands on the floor; Carpet weaves its cloud in the open air under a fall",
          // Spells batch 2
          SpellKind.CHARM,
          "the other player, not a monster, stands in the caster's sight",
          SpellKind.TRANSFUSE,
          "the other player is unhurt; Transfusion refuses to give health to a full body",
          SpellKind.HARVEST,
          "the scene's wheat is freshly planted; Harvest reaps only ripe crops",
          SpellKind.ECHO,
          "the scene runs no ticker, so the caster has no position trail to return along",
          // Spells batch 4
          SpellKind.BANISH,
          "the other player, not a monster, stands in the caster's sight",
          // Spells batch 1
          SpellKind.WHISTLE,
          "the scene has no tamed animals");

  private final Harness harness = new Harness();
  private final SightWorld world = world();
  private final MemoryStore store = new MemoryStore();
  private final SpellState state = new SpellState();
  private final SpellItems items = new SpellItems(harness.plugin, harness.config);
  private final Toolbox tools = tools();
  private final CastFlow flow =
      new CastFlow(
          Spells.create(harness.config.spells(), tools),
          harness.config.spells(),
          tools,
          new CastFlow.Dependencies(
              new PaperScheduler(harness.plugin), ProductAnalytics.disabled(), new SpellCasts()));

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private SightWorld world() {
    var sight = new SightWorld(harness.server, "guard");
    harness.server.addWorld(sight);
    return sight;
  }

  private Toolbox tools() {
    var guard = new Guard(harness.protection);
    var async = harness.async;
    var targets = new Targets(SpellsPaper.immune(harness.config));
    var harm = new Harm(guard, state, harness.clock, Optional.of(SpellGuardTest::serverDamage));
    var fx = SpellsPaper.fx(harness.config);
    var sealed = new SealedWorlds();
    // Spells batch 4
    var parts =
        new Lasting.Parts(harness.server, harness.clock, targets, guard, harm, fx, state, sealed);
    var summons = new Summons(parts, new Allies(Optional.empty()));
    var blocks =
        new TemporaryBlocks(
                store,
                new TemporaryBlocks.Dependencies(
                    harness.server, harness.clock, async, harness.protection, harness.changes))
            .withLoader((at, key) ->
                CompletableFuture.completedFuture(at.getBlockAt(key.x(), key.y(), key.z())));
    return new Toolbox(
        targets,
        guard,
        harm,
        new Teleports(guard),
        blocks,
        state,
        new Waypoints(store, async),
        fx,
        new Say(harness.config.label()),
        harness.server,
        harness.clock,
        RandomGenerator.of("L64X128MixRandom"),
        sealed,
        harness.changes,
        // Spells batch 2
        new SpellProjectiles(harm, targets, fx, new ServerClock(harness.server, harness.clock)),
        new MobControl(targets, guard, harness.server, harness.clock),
        new Allies(Optional.empty()),
        new WispLights(
            state.wisps(), blocks, guard, new ServerClock(harness.server, harness.clock)),
        // Spells batch 3
        new Lasting(parts),
        // Spells batch 4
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
                new Say(harness.config.label()))),
        // Spells batch 5
        new Spellbinds(parts),
        // MockBukkit can open the native menu but does not implement the builder's location.
        caster -> {
          MenuType.CRAFTING.create(caster, InventoryType.WORKBENCH.defaultTitle()).open();
          return caster.getOpenInventory().getType() == InventoryType.WORKBENCH;
        });
  }

  /** What the server does for magic damage, which MockBukkit cannot deal from a source itself. */
  private static boolean serverDamage(LivingEntity target, double amount, Player source) {
    target.setHealth(Math.max(0, target.getHealth() - amount));
    return true;
  }

  /** Everything a spell might act on, around a caster at {@code x} looking east. */
  private record Scene(PlayerMock caster, PlayerMock other, LivingEntity cow) {}

  private Scene scene(int x) {
    for (var dx = -8; dx <= 16; dx++) {
      for (var dz = -8; dz <= 8; dz++) {
        world.getBlockAt(x + dx, FLOOR, dz).setType(Material.STONE);
      }
    }
    // A wall to look at, pass through and build against.
    for (var y = FLOOR + 1; y <= FLOOR + 3; y++) {
      for (var dz = -2; dz <= 2; dz++) {
        world.getBlockAt(x + 5, y, dz).setType(Material.STONE);
      }
    }
    // Fire to dowse, a crop to grow, ore to divine and water to freeze.
    world.getBlockAt(x - 2, FLOOR + 1, 2).setType(Material.FIRE);
    world.getBlockAt(x - 1, FLOOR, -2).setType(Material.FARMLAND);
    var wheat = world.getBlockAt(x - 1, FLOOR + 1, -2);
    wheat.setType(Material.WHEAT);
    if (wheat.getBlockData() instanceof Ageable crop) {
      crop.setAge(0);
      wheat.setBlockData(crop);
    }
    world.getBlockAt(x - 3, FLOOR, -3).setType(Material.DIAMOND_ORE);
    world.getBlockAt(x + 4, FLOOR, 1).setType(Material.WATER);
    // A storm, so Storm Call strikes as well as flashes.
    world.setStorm(true);

    var caster = new SightWorld.SeeingPlayer(harness.server, "Caster");
    harness.server.addPlayer(caster);
    for (var level = 1; level <= Track.MAX_LEVEL; level++) {
      caster.addAttachment(harness.plugin, Track.SPELLCASTER.permission(level), true);
    }
    for (var kind : SpellKind.values()) {
      caster.addAttachment(harness.plugin, SpellScrolls.learnedPermission(kind.id()), true);
    }
    caster.teleport(new Location(world, x + 0.5, FLOOR + 1, 0.5, -90, 0));
    caster.addPotionEffect(new PotionEffect(PotionEffectType.POISON, 200, 0));
    // The other player stands in the caster's sight with a sword; monsters and a cow stand aside.
    var other = new SightWorld.SeeingPlayer(harness.server, "Other");
    harness.server.addPlayer(other);
    other.teleport(new Location(world, x + 3.5, FLOOR + 1, 0.5, 90, 0));
    other.getInventory().setItemInMainHand(ItemStack.of(Material.IRON_SWORD));
    var cow = new SightWorld.SeeingCow(harness.server);
    place(cow, new Location(world, x + 3.5, FLOOR + 1, -2.5));
    place(
        new SightWorld.SeeingZombie(harness.server), new Location(world, x + 4.5, FLOOR + 1, 3.5));
    place(
        new SightWorld.SeeingSkeleton(harness.server),
        new Location(world, x + 3.5, FLOOR + 1, -4.5));
    tools.waypoints().restore(Map.of(caster.getUniqueId(), mark(x)));
    state.markReady();
    return new Scene(caster, other, cow);
  }

  private void place(EntityMock entity, Location at) {
    entity.setLocation(at);
    harness.server.registerEntity(entity);
  }

  /** A Mark a few blocks behind the caster, on the same land. */
  private Waypoint mark(int x) {
    return new Waypoint(world.getKey().toString(), x - 5.5, FLOOR + 1, -4.5, 0, 0);
  }

  /** Casts {@code kind} from a fresh focus with its reagents in hand; true when it went off. */
  private boolean cast(Scene scene, SpellKind kind) {
    var caster = scene.caster();
    var focus = items.focus(kind, caster.getUniqueId(), 1);
    caster.getInventory().setItemInMainHand(focus);
    // The backpack, clear of the hand, holds twice the cost.
    var slot = REAGENT_SLOTS;
    for (var reagent : harness.config.spells().entry(kind).reagents().entrySet()) {
      caster
          .getInventory()
          .setItem(
              slot++,
              ItemStack.of(
                  PaperNames.item(reagent.getKey()).orElseThrow(), reagent.getValue() * 2));
    }
    return flow.cast(caster, kind, CastMode.FOCUS, focus);
  }

  /** Every block of the scene, as block data strings by position. */
  private Map<String, String> blocks(int x) {
    var blocks = new LinkedHashMap<String, String>();
    for (var dx = -8; dx <= 16; dx++) {
      for (var dz = -8; dz <= 8; dz++) {
        for (var y = FLOOR; y <= FLOOR + 8; y++) {
          blocks.put(
              (x + dx) + "," + y + "," + dz,
              world.getBlockAt(x + dx, y, dz).getBlockData().getAsString());
        }
      }
    }
    return blocks;
  }

  /** What a spell could change about a creature it may not touch. */
  private static List<Object> condition(LivingEntity creature) {
    var location = creature.getLocation();
    return List.of(
        creature.getHealth(),
        creature.getFireTicks(),
        creature.getFreezeTicks(),
        creature.getVelocity(),
        new ArrayList<>(creature.getActivePotionEffects()),
        List.of(location.getX(), location.getY(), location.getZ()));
  }

  /** What the caster heard, for a failure message. */
  private static List<String> heard(PlayerMock player) {
    var lines = new ArrayList<String>();
    for (var line = player.nextComponentMessage();
        line != null;
        line = player.nextComponentMessage()) {
      lines.add(PlainTextComponentSerializer.plainText().serialize(line));
    }
    return lines;
  }

  @EnumSource(SpellKind.class)
  @ParameterizedTest
  void goesOffInTheWilderness(SpellKind kind) {
    var scene = sceneFor(kind, WILDERNESS);
    var wentOff = new boolean[1];

    assertThatCode(() -> wentOff[0] = cast(scene, kind)).doesNotThrowAnyException();

    assertThat(wentOff[0])
        .as("%s went off (refused: %s)", kind, heard(scene.caster()))
        .isEqualTo(!REFUSED_IN_THE_SCENE.containsKey(kind));
  }

  @EnumSource(
      value = SpellKind.class,
      names = {"INFERNO", "YGGDRASIL"})
  @ParameterizedTest
  void delayedConstructionRefundsWhenBuildAccessWasRevoked(SpellKind kind) {
    var scene = scene(CLAIM);
    var before = blocks(CLAIM);
    harness.protection.residents.add(scene.caster().getUniqueId());
    store.gate = new CompletableFuture<>();
    assertThat(cast(scene, kind)).isTrue();
    assertThat(harness.recordedChanges).isEmpty();

    harness.protection.residents.remove(scene.caster().getUniqueId());
    store.gate.complete(true);

    assertThat(blocks(CLAIM)).isEqualTo(before);
    assertThat(harness.recordedChanges).isEmpty();
    assertThat(store.rows).isEmpty();
    assertThat(
            state
                .cooldowns()
                .remaining(
                    new CooldownKey(scene.caster().getUniqueId(), kind.id()),
                    harness.clock.instant()))
        .isZero();
  }

  @Test
  void colossusRefusesWhenItsGrowingBodyWouldIntersectAnAdjacentWall() {
    var scene = scene(WILDERNESS);
    var feet = scene.caster().getLocation().getBlock();
    feet.getRelative(0, 0, 1).setType(Material.STONE);

    assertThat(cast(scene, SpellKind.COLOSSUS)).isFalse();
  }

  @Test
  void timeStopRefusesWhenOnlyTheCastersOwnShotCanBeSeen() {
    var scene = scene(CLAIM);
    var caster = scene.caster();
    var projectile = world.spawn(caster.getEyeLocation(), Snowball.class);
    projectile.setShooter(caster);

    assertThat(cast(scene, SpellKind.TIMESTOP)).isFalse();
    assertThat(projectile.hasGravity()).isTrue();
  }

  @EnumSource(SpellKind.class)
  @ParameterizedTest
  void anOutsiderInAClaimChangesNoBlockAndHarmsNoPlayerOrAnimal(SpellKind kind) {
    var scene = sceneFor(kind, CLAIM);
    var before = blocks(CLAIM);
    var other = condition(scene.other());
    var cow = condition(scene.cow());

    assertThatCode(() -> cast(scene, kind)).doesNotThrowAnyException();

    assertThat(blocks(CLAIM)).isEqualTo(before);
    assertThat(harness.recordedChanges).isEmpty();
    assertThat(store.rows).isEmpty();
    assertThat(condition(scene.other())).as("the other player").isEqualTo(other);
    assertThat(condition(scene.cow())).as("the cow").isEqualTo(cow);
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void riftFindsAnotherSafeLandingAtEitherEnd(boolean returning) {
    var scene = scene(WILDERNESS);
    var caster = scene.caster();
    var near = caster.getLocation();
    var far = Waypoints.locate(harness.server, mark(WILDERNESS)).orElseThrow();
    assertThat(cast(scene, SpellKind.RIFT)).isTrue();
    var from = returning ? far : near;
    var to = returning ? near : far;
    caster.teleport(from);

    var settings = (SpellSettings.Rift) harness.config.spells().entry(SpellKind.RIFT).settings();
    var radius = settings.searchRadius();
    for (var dx = -radius; dx <= radius; dx++) {
      for (var dz = -radius; dz <= radius; dz++) {
        world.getBlockAt(to.getBlockX() + dx, FLOOR, to.getBlockZ() + dz).setType(Material.AIR);
      }
    }
    to.getBlock().setType(Material.LAVA);

    tools.lasting().tick();
    assertThat(caster.getLocation()).isEqualTo(from);

    var alternative = to.clone().add(0, 0, -2);
    alternative.clone().subtract(0, 1, 0).getBlock().setType(Material.STONE);
    harness.clock.advance(Duration.ofMillis(250));
    tools.lasting().tick();

    assertThat(caster.getLocation()).isEqualTo(alternative);
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void riftWaitsForRoomToFitTheCrossingPlayerAtEitherEnd(boolean returning) {
    var scene = scene(WILDERNESS);
    var caster = scene.caster();
    var near = caster.getLocation();
    var far = Waypoints.locate(harness.server, mark(WILDERNESS)).orElseThrow();
    assertThat(cast(scene, SpellKind.RIFT)).isTrue();
    var from = returning ? far : near;
    var to = returning ? near : far;
    caster.teleport(from);
    Objects.requireNonNull(caster.getAttribute(Attribute.SCALE)).setBaseValue(2);

    var settings = (SpellSettings.Rift) harness.config.spells().entry(SpellKind.RIFT).settings();
    var radius = settings.searchRadius();
    for (var dx = -radius; dx <= radius; dx++) {
      for (var dz = -radius; dz <= radius; dz++) {
        world.getBlockAt(to.getBlockX() + dx, FLOOR, to.getBlockZ() + dz).setType(Material.AIR);
      }
    }
    to.getBlock().getRelative(0, -1, 0).setType(Material.STONE);
    // The marked column is open but the grown player's body extends into the next column.
    for (var up = 0; up <= radius; up++) {
      to.getBlock().getRelative(1, up, 0).setType(Material.STONE);
    }

    tools.lasting().tick();
    assertThat(caster.getLocation()).isEqualTo(from);

    var alternative = to.clone().add(-2, 0, 0);
    alternative.getBlock().getRelative(0, -1, 0).setType(Material.STONE);
    harness.clock.advance(Duration.ofMillis(250));
    tools.lasting().tick();

    assertThat(caster.getLocation()).isEqualTo(alternative);
  }

  @Test
  void riftRechecksLandAccessAfterOpening() {
    var scene = scene(-5);
    var caster = scene.caster();
    var id = caster.getUniqueId();
    var from = caster.getLocation();
    var mark = new Waypoint(world.getKey().asString(), 6.5, FLOOR + 1, 0.5, 0, 0);
    tools.waypoints().restore(Map.of(id, mark));
    harness.protection.residents.add(id);
    assertThat(cast(scene, SpellKind.RIFT)).isTrue();

    harness.protection.residents.remove(id);
    tools.lasting().tick();
    assertThat(caster.getLocation()).isEqualTo(from);

    harness.protection.residents.add(id);
    harness.clock.advance(Duration.ofMillis(250));
    tools.lasting().tick();
    assertThat(caster.getLocation())
        .isEqualTo(Waypoints.locate(harness.server, mark).orElseThrow());
  }

  @Test
  void recastingSoulLinkKeepsItsNewShareAndSilenceRemovesIt() {
    var scene = scene(WILDERNESS);
    var caster = scene.caster();
    var id = caster.getUniqueId();
    var now = harness.clock.instant();
    assertThat(cast(scene, SpellKind.SOULLINK)).isTrue();
    var first = state.buffs().active(id, now).getFirst();

    // Test equal-valued consecutive grants at one instant, regardless of the cast cooldown.
    var link =
        Objects.requireNonNull(
            Spells.create(harness.config.spells(), tools).get(SpellKind.SOULLINK));
    link.prepare(caster)
        .fold(effect -> effect, refusal -> fail("Soul Link refused: %s", refusal))
        .apply();
    assertThat(state.buffs().active(id, now))
        .singleElement()
        .satisfies(share -> assertThat(share).isEqualTo(first).isNotSameAs(first));

    state.silences().start(id, Duration.ofSeconds(10), now);
    tools.lasting().tick();

    assertThat(tools.lasting().auras().active(caster, SpellKind.SOULLINK)).isFalse();
    assertThat(state.buffs().active(id, now)).isEmpty();
  }

  @Test
  void scaffoldDoesNotLiftWhenAnotherCastAlreadyOwnsARecoveryRow() {
    var scene = scene(WILDERNESS);
    var start = scene.caster().getLocation();
    var obstructed = world.getBlockAt(WILDERNESS, FLOOR + 3, 0);
    var key = TemporaryBlocks.key(obstructed);
    var existing =
        new TemporaryBlock(
            key,
            "minecraft:air",
            "minecraft:stone",
            harness.clock.instant().plus(Duration.ofSeconds(30)));
    store.rows.put(key, new MemoryStore.Row(existing, false));

    cast(scene, SpellKind.SCAFFOLD);

    assertThat(scene.caster().getLocation()).isEqualTo(start);
    assertThat(store.pending()).containsExactly(existing);
    assertThat(harness.recordedChanges).isEmpty();
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void scaffoldRefusesAnAdjacentBlockThatOverlapsTheOffCentreLanding(boolean duringSave) {
    var scene = scene(WILDERNESS);
    var caster = scene.caster();
    var start = caster.getLocation().add(0.4, 0, 0);
    caster.teleport(start);
    var kind = SpellKind.SCAFFOLD;
    var entry = harness.config.spells().entry(kind);
    var length = ((SpellSettings.TemporaryRun) entry.settings()).length();
    var top = start.clone().add(0, length, 0);
    var obstruction = top.getBlock().getRelative(1, 0, 0);
    if (duringSave) {
      store.gate = new CompletableFuture<>();
      assertThat(cast(scene, kind)).isTrue();
    }

    obstruction.setType(Material.STONE);
    if (duringSave) {
      store.gate.complete(true);
    } else {
      assertThat(cast(scene, kind)).isFalse();
    }

    assertThat(caster.getLocation()).isEqualTo(start);
    assertThat(harness.recordedChanges).isEmpty();
    assertThat(store.rows).isEmpty();
    var cost = entry.terms().cost();
    var held = ReagentPlan.held(Reagents.stacks(caster.getInventory(), cost));
    cost.amounts()
        .forEach((material, amount) -> assertThat(held).containsEntry(material, amount * 2));
    assertThat(
            state
                .cooldowns()
                .remaining(
                    new CooldownKey(caster.getUniqueId(), entry.terms().cooldownGroup()),
                    harness.clock.instant()))
        .isZero();

    obstruction.setType(Material.AIR);
    assertThat(cast(scene, kind)).isTrue();
    assertThat(caster.getLocation()).isEqualTo(top);
  }

  @Test
  void dashRefusesAnAdjacentLavaBlockThatTouchesTheLandingBody() {
    var scene = sceneFor(SpellKind.DASH, WILDERNESS);
    var caster = scene.caster();
    var start = caster.getLocation().add(0, 0, 0.4);
    caster.teleport(start);
    var settings = (SpellSettings.Range) harness.config.spells().entry(SpellKind.DASH).settings();
    var target = start.clone().subtract(settings.range(), 0, 0);
    var hazard = target.getBlock().getRelative(0, 0, 1);
    hazard.setType(Material.LAVA);

    assertThat(cast(scene, SpellKind.DASH)).isFalse();
    assertThat(caster.getLocation()).isEqualTo(start);

    hazard.setType(Material.AIR);
    assertThat(cast(scene, SpellKind.DASH)).isTrue();
    assertThat(caster.getLocation().distance(target)).isLessThan(1.0e-6);
  }

  @EnumSource(
      value = SpellKind.class,
      names = {"BRIDGE", "SCAFFOLD"})
  @ParameterizedTest
  void delayedConstructionRefundsWhenTheCasterDies(SpellKind kind) {
    var scene = sceneFor(kind, WILDERNESS);
    var caster = scene.caster();
    var before = blocks(WILDERNESS);
    var terms = harness.config.spells().entry(kind).terms();
    var cost = terms.cost();
    store.gate = new CompletableFuture<>();

    assertThat(cast(scene, kind)).isTrue();
    assertThat(ReagentPlan.held(Reagents.stacks(caster.getInventory(), cost)))
        .isEqualTo(cost.amounts());
    caster.setHealth(0);
    assertThat(caster.isDead()).isTrue();
    var feet = caster.getLocation();
    var afterDeath = ReagentPlan.held(Reagents.stacks(caster.getInventory(), cost));

    store.gate.complete(true);

    assertThat(caster.getLocation()).isEqualTo(feet);
    assertThat(blocks(WILDERNESS)).isEqualTo(before);
    assertThat(harness.recordedChanges).isEmpty();
    assertThat(store.rows).isEmpty();
    assertThat(
            state
                .cooldowns()
                .remaining(
                    new CooldownKey(caster.getUniqueId(), terms.cooldownGroup()),
                    harness.clock.instant()))
        .isZero();
    var refunded = ReagentPlan.held(Reagents.stacks(caster.getInventory(), cost));
    cost.amounts()
        .forEach((material, amount) ->
            assertThat(refunded)
                .containsEntry(material, afterDeath.getOrDefault(material, 0) + amount));
  }

  @Test
  void whistleSkipsAnOpenLandingWhoseAdjacentLavaTouchesTheHorse() {
    var scene = scene(WILDERNESS);
    var caster = scene.caster();
    var start = caster.getLocation().add(-5, 0, 0);
    var horse =
        new HorseMock(harness.server, UUID.randomUUID()) {
          @Override
          public BoundingBox getBoundingBox() {
            var at = getLocation();
            return new BoundingBox(
                at.getX() - 0.7,
                at.getY(),
                at.getZ() - 0.7,
                at.getX() + 0.7,
                at.getY() + 1.6,
                at.getZ() + 0.7);
          }

          @Override
          public boolean wouldCollideUsing(BoundingBox box) {
            // These candidate bodies meet no collision shape, even where they touch the lava.
            return false;
          }
        };
    place(horse, start);
    horse.setOwner(caster);
    horse.setTamed(true);
    var centre = caster.getLocation();
    var unsafe = centre.clone().add(-2, 0, 0);
    var safe = centre.clone().add(0, 0, 2);
    for (var dx = -3; dx <= 3; dx++) {
      for (var dz = -3; dz <= 3; dz++) {
        world.getBlockAt(WILDERNESS + dx, FLOOR, dz).setType(Material.AIR);
      }
    }
    centre.getBlock().getRelative(0, -1, 0).setType(Material.STONE);
    unsafe.getBlock().getRelative(0, -1, 0).setType(Material.STONE);
    unsafe.getBlock().getRelative(-1, 0, 0).setType(Material.LAVA);

    registerScrollListener();
    var scroll = items.scroll(SpellKind.WHISTLE.id(), 1).orElseThrow();
    caster.getInventory().setItemInMainHand(scroll);
    readHeldScroll(caster);
    assertThat(horse.getLocation()).isEqualTo(start);
    assertThat(caster.getInventory().getItemInMainHand().getAmount()).isOne();

    // Paper consumes the original after all read listeners return.
    caster.getInventory().setItemInMainHand(null);
    harness.server.getScheduler().performOneTick();
    assertThat(caster.getInventory().getItemInMainHand()).isEqualTo(scroll.asQuantity(1));
    assertThat(caster.getInventory().all(Material.PAPER)).hasSize(1);

    safe.getBlock().getRelative(0, -1, 0).setType(Material.STONE);
    readHeldScroll(caster);
    assertThat(horse.getLocation()).isEqualTo(safe);
    caster.getInventory().setItemInMainHand(null);
    harness.server.getScheduler().performOneTick();
    assertThat(caster.getInventory().contains(Material.PAPER)).isFalse();
  }

  @Test
  void failedDeferredScrollReturnsExactlyOneAfterTheStoreFinishes() {
    var scene = sceneFor(SpellKind.BRIDGE, WILDERNESS);
    var caster = scene.caster();
    var scroll = items.scroll(SpellKind.BRIDGE.id(), 1).orElseThrow();
    caster.getInventory().setItemInMainHand(scroll);
    store.gate = new CompletableFuture<>();
    registerScrollListener();

    readHeldScroll(caster);
    caster.getInventory().setItemInMainHand(null);
    harness.server.getScheduler().performOneTick();
    assertThat(caster.getInventory().contains(Material.PAPER)).isFalse();

    store.gate.completeExceptionally(new IllegalStateException("storage failed"));
    harness.server.getScheduler().performOneTick();
    harness.server.getScheduler().performOneTick();
    assertThat(caster.getInventory().getItemInMainHand()).isEqualTo(scroll);
    assertThat(caster.getInventory().all(Material.PAPER)).hasSize(1);
    assertThat(harness.recordedChanges).isEmpty();
  }

  private void registerScrollListener() {
    harness
        .server
        .getPluginManager()
        .registerEvents(
            new CastListener(items, state, flow, new Say(harness.config.label())), harness.plugin);
  }

  private void readHeldScroll(PlayerMock caster) {
    var event =
        new PlayerItemConsumeEvent(
            caster, caster.getInventory().getItemInMainHand(), EquipmentSlot.HAND);
    harness.server.getPluginManager().callEvent(event);
    assertThat(event.isCancelled()).isFalse();
  }

  private Scene sceneFor(SpellKind kind, int x) {
    var scene = scene(x);
    switch (kind) {
      case KINDLE -> {
        var campfire = world.getBlockAt(x + 5, FLOOR + 2, 0);
        campfire.setType(Material.CAMPFIRE);
        var data = (Lightable) campfire.getBlockData();
        data.setLit(false);
        campfire.setBlockData(data);
      }
      case LASTRITES ->
          scene.caster().setLastDeathLocation(new Location(world, x - 4, FLOOR + 1, 2));
      case BRIDGE -> {
        for (var step = 1; step <= 12; step++) {
          world.getBlockAt(x + step, FLOOR, 0).setType(Material.AIR);
        }
      }
      case DASH -> scene.caster().teleport(new Location(world, x + 0.5, FLOOR + 1, 0.5, 90, 0));
      default -> {}
    }
    return scene;
  }
}
