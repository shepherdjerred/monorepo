package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.module.Services;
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
import com.shepherdjerred.thestorm.tracks.app.Track;
import io.papermc.paper.datacomponent.DataComponentTypes;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.data.Ageable;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.MenuType;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.junit.jupiter.api.AfterEach;
import org.mockbukkit.mockbukkit.entity.EntityMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Shared real casting flow and instrumented wilderness and claim for spell tests. */
abstract class SpellScene {
  /** Wilderness: west of x = 0 in {@link FakeProtection}. */
  static final int WILDERNESS = -100;

  /** Aegis's claim: east of x = 0, where the caster is not a resident. */
  static final int CLAIM = 100;

  static final int FLOOR = 63;

  /** The first backpack slot. */
  static final int REAGENT_SLOTS = 9;

  final Harness harness = new Harness();
  final SightWorld world = world();
  final MemoryStore store = new MemoryStore();
  final SpellState state = new SpellState();
  final SpellItems items = new SpellItems(harness.plugin, harness.config);
  final Services services = new Services();
  final DuelMagic duels = new DuelMagic(services);
  final SpellCasts casts = new SpellCasts();
  final Toolbox tools = tools();
  final CastFlow flow =
      new CastFlow(
          Spells.create(harness.config.spells(), tools),
          harness.config.spells(),
          tools,
          new CastFlow.Dependencies(
              new PaperScheduler(harness.plugin), ProductAnalytics.disabled(), casts));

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
    var guard = new Guard(harness.protection, duels);
    var async = harness.async;
    var targets = new Targets(SpellsPaper.immune(harness.config));
    var harm = harness.harm(guard, state, SpellScene::serverDamage);
    var fx = SpellsPaper.fx(harness.config);
    var sealed = new SealedWorlds();
    // Spells batch 4
    var parts =
        new Lasting.Parts(harness.server, harness.clock, targets, guard, harm, fx, state, sealed);
    var allies = new Allies(Optional.empty(), duels);
    var summons = new Summons(parts, allies);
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
        harness.say,
        harness.server,
        harness.clock,
        RandomGenerator.of("L64X128MixRandom"),
        sealed,
        harness.changes,
        // Spells batch 2
        new SpellProjectiles(harm, targets, fx, new ServerClock(harness.server, harness.clock)),
        new MobControl(targets, guard, harness.server, harness.clock),
        allies,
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
                harness.say)),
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
  record Scene(PlayerMock caster, PlayerMock other, LivingEntity cow) {}

  static ItemStack copy(ItemStack original) {
    var item = original.clone();
    item.editMeta(meta ->
        meta.getPersistentDataContainer()
            .set(new NamespacedKey("thestorm", "arena_item"), PersistentDataType.BOOLEAN, true));
    if (item.getType() == Material.PAPER) item.unsetData(DataComponentTypes.USE_COOLDOWN);
    return item;
  }

  Scene scene(int x) {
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

  void place(EntityMock entity, Location at) {
    entity.setLocation(at);
    harness.server.registerEntity(entity);
  }

  /** A Mark a few blocks behind the caster, on the same land. */
  Waypoint mark(int x) {
    return new Waypoint(world.getKey().toString(), x - 5.5, FLOOR + 1, -4.5, 0, 0);
  }

  /** Casts {@code kind} from a fresh focus with its reagents in hand; true when it went off. */
  boolean cast(Scene scene, SpellKind kind) {
    var caster = scene.caster();
    var focus = items.focus(kind, caster.getUniqueId(), 1);
    var copied = duels.participating(caster.getUniqueId());
    if (copied) focus = copy(focus);
    caster.getInventory().setItemInMainHand(focus);
    // The backpack, clear of the hand, holds twice the cost.
    var slot = REAGENT_SLOTS;
    for (var reagent : harness.config.spells().entry(kind).reagents().entrySet()) {
      var stack =
          ItemStack.of(PaperNames.item(reagent.getKey()).orElseThrow(), reagent.getValue() * 2);
      caster.getInventory().setItem(slot++, copied ? copy(stack) : stack);
    }
    return flow.cast(caster, kind, CastMode.FOCUS, focus);
  }

  void registerScrollListener() {
    harness
        .server
        .getPluginManager()
        .registerEvents(new CastListener(items, state, flow, harness.say), harness.plugin);
  }

  Scene sceneFor(SpellKind kind, int x) {
    var scene = scene(x);
    switch (kind) {
      case KINDLE -> {
        var campfire = world.getBlockAt(x + 5, FLOOR + 2, 0);
        campfire.setType(Material.CAMPFIRE);
        var data = (org.bukkit.block.data.Lightable) campfire.getBlockData();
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
