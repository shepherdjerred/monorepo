package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayConfig;
import com.shepherdjerred.thestorm.skyplay.domain.fishing.FishingConfig;
import com.shepherdjerred.thestorm.skyplay.domain.fishing.FishingConfig.Catch;
import com.shepherdjerred.thestorm.skyplay.domain.fishing.SkyFish;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Statistic;
import org.bukkit.entity.Entity;
import org.bukkit.entity.ExperienceOrb;
import org.bukkit.entity.Item;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerFishEvent;
import org.bukkit.event.player.PlayerFishEvent.State;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.FishHookMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class SkyFishingTest {

  private static final int EDGE = 100;

  private final ServerMock server = MockBukkit.mock();
  private final WorldMock world = server.addSimpleWorld("skylands");
  private final List<PlayerFishEvent> caught = new ArrayList<>();
  private final Angler angler = new Angler(server);
  private SkyFishing fishing = fishing(config());

  private static FishingConfig config() {
    return ConfigFiles.load(
            Path.of("../../../server/owned/plugins/TheStorm/skyplay.json"), SkyplayConfig.class)
        .fishing();
  }

  private static Prizes prizes() {
    return new Prizes(
        new Prizes.Makers(
            (part, amount) -> ItemStack.of(Material.POPPED_CHORUS_FRUIT, amount),
            new Shards(),
            new Scrolls()),
        new Random(5));
  }

  private SkyFishing fishing(FishingConfig config) {
    return new SkyFishing(
        config,
        new VoidStock(config, prizes(), new Random(5)),
        new Random(5),
        new SkyFishing.Around(
            player -> player.getGameMode() == GameMode.SURVIVAL && player.getWorld().equals(world),
            new ActionBarChannel(() -> Instant.EPOCH, _ -> true)));
  }

  @BeforeEach
  void stand() {
    var plugin = MockBukkit.createMockPlugin("TheStorm");
    server.getPluginManager().registerEvents(fishing, plugin);
    server.getPluginManager().registerEvents(new Counter(), plugin);
    // The mock world has a floor; where the hook falls there is none.
    for (var y = world.getMinHeight(); y < EDGE; y++) {
      world.getBlockAt(8, y, 0).setType(Material.AIR);
    }
    server.addPlayer(angler);
    angler.setGameMode(GameMode.SURVIVAL);
    angler.teleport(new Location(world, 0.5, EDGE, 0.5));
    angler.getInventory().setItemInMainHand(ItemStack.of(Material.FISHING_ROD));
  }

  @AfterEach
  void close() {
    MockBukkit.unmock();
  }

  /** Skills, quests and seasons count a catch the same way. */
  final class Counter implements Listener {
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    void onCaught(PlayerFishEvent event) {
      if (event.getState() == State.CAUGHT_FISH) {
        caught.add(event);
      }
    }
  }

  private PlayerFishEvent event(Hook hook, State state) {
    var event = new PlayerFishEvent(angler, null, hook, EquipmentSlot.HAND, state);
    event.callEvent();
    return event;
  }

  private Hook cast(double x, double y) {
    var hook = new Hook(server);
    hook.setLocation(new Location(world, x, y, 0.5));
    event(hook, State.FISHING);
    return hook;
  }

  private <E extends Entity> List<E> all(Class<E> type) {
    return List.copyOf(world.getEntitiesByClass(type));
  }

  private boolean hangs(Hook hook) {
    return hook.getHookedEntity() instanceof ItemDisplay;
  }

  /** Lets time pass until the float dips. */
  private void awaitBite() {
    var anchor = all(ItemDisplay.class).getFirst();
    var rest = anchor.getLocation().getY();
    for (var ticks = 0; ticks < 600; ticks++) {
      fishing.tick();
      if (anchor.getLocation().getY() < rest) {
        return;
      }
    }
    throw new AssertionError("nothing bites");
  }

  @Test
  void aHookHangsOnceItIsLowEnoughOverNothing() {
    var hook = cast(8, EDGE);
    fishing.tick();
    assertThat(hangs(hook)).isFalse();

    hook.setLocation(new Location(world, 8, EDGE - 6, 0.5));
    fishing.tick();

    assertThat(hangs(hook)).isTrue();
    assertThat(all(ItemDisplay.class)).hasSize(1).noneMatch(Entity::isPersistent);
  }

  @Test
  void aHookOverAnIslandFallsOn() {
    world.getBlockAt(8, 20, 0).setType(Material.STONE);
    var hook = cast(8, EDGE - 10);
    fishing.tick();

    assertThat(hangs(hook)).isFalse();
    assertThat(event(hook, State.REEL_IN).isCancelled()).isFalse();
  }

  @Test
  void nobodyFishesTheVoidElsewhereOrInCreative() {
    angler.setGameMode(GameMode.CREATIVE);
    var creative = cast(8, EDGE - 10);
    fishing.tick();
    angler.setGameMode(GameMode.SURVIVAL);
    angler.teleport(new Location(server.addSimpleWorld("world"), 0.5, EDGE, 0.5));
    var elsewhere = cast(8, EDGE - 10);
    fishing.tick();

    assertThat(List.of(creative, elsewhere)).noneMatch(this::hangs);
  }

  @Test
  void reelingInABiteLandsOneCatchAtTheAnglersFeet() {
    var hook = cast(8, EDGE - 10);
    fishing.tick();
    awaitBite();

    assertThat(event(hook, State.CAUGHT_ENTITY).isCancelled()).isTrue();

    var item = all(Item.class).getFirst();
    assertThat(all(Item.class)).hasSize(1);
    assertThat(item.getLocation()).isEqualTo(angler.getLocation());
    assertThat(item.getThrower()).isEqualTo(angler.getUniqueId());
    assertThat(item.getPickupDelay()).isZero();
    assertThat(caught).singleElement().extracting(PlayerFishEvent::getCaught).isEqualTo(item);
    assertThat(all(ExperienceOrb.class)).hasSize(1);
    assertThat(angler.wear).isEqualTo(1);
    assertThat(angler.worn).isEqualTo(EquipmentSlot.HAND);
    assertThat(hook.isDead()).isTrue();
    assertThat(all(ItemDisplay.class)).isEmpty();
  }

  @Test
  void aRodSwappedToTheOtherHandIsStillTheOneThatWears() {
    var hook = cast(8, EDGE - 10);
    fishing.tick();
    awaitBite();
    angler.getInventory().setItemInMainHand(ItemStack.of(Material.DIAMOND_PICKAXE));
    angler.getInventory().setItemInOffHand(ItemStack.of(Material.FISHING_ROD));

    event(hook, State.CAUGHT_ENTITY);

    assertThat(angler.worn).isEqualTo(EquipmentSlot.OFF_HAND);
    assertThat(caught)
        .singleElement()
        .extracting(PlayerFishEvent::getHand)
        .isEqualTo(EquipmentSlot.OFF_HAND);
  }

  @Test
  void reelingInTooSoonOrTooLateLandsNothing() {
    var soon = cast(8, EDGE - 10);
    fishing.tick();
    assertThat(event(soon, State.CAUGHT_ENTITY).isCancelled()).isTrue();

    var late = cast(8, EDGE - 10);
    fishing.tick();
    awaitBite();
    for (var ticks = 0; ticks < 30; ticks++) {
      fishing.tick();
    }
    event(late, State.CAUGHT_ENTITY);

    assertThat(caught).isEmpty();
    assertThat(all(Item.class)).isEmpty();
    assertThat(all(ItemDisplay.class)).isEmpty();
  }

  @Test
  void aHookTheServerTakesBackLeavesNoFloat() {
    var hook = cast(8, EDGE - 10);
    fishing.tick();
    hook.remove();
    fishing.tick();

    assertThat(all(ItemDisplay.class)).isEmpty();
  }

  @Test
  void stoppingTakesEveryLineOut() {
    var hook = cast(8, EDGE - 10);
    fishing.tick();
    fishing.close();

    assertThat(hook.isDead()).isTrue();
    assertThat(all(ItemDisplay.class)).isEmpty();
  }

  @Test
  void aCaughtFishIsCountedAndStaysAnOrdinaryFish() {
    var shipped = config();
    fishing =
        fishing(
            new FishingConfig(
                shipped.depth(),
                shipped.bite(),
                0,
                List.of(new Catch(SkyFish.GALEFIN.name(), 1, 1, false))));
    server.getPluginManager().registerEvents(fishing, MockBukkit.createMockPlugin("Galefins"));
    var hook = cast(8, EDGE - 10);
    fishing.tick();
    awaitBite();
    event(hook, State.CAUGHT_ENTITY);

    var fish = all(Item.class).getFirst().getItemStack();
    assertThat(fish.getType()).isEqualTo(Material.SALMON);
    assertThat(fish.getPersistentDataContainer().getKeys()).contains(Prizes.FISH);
    assertThat(angler.getStatistic(Statistic.FISH_CAUGHT)).isEqualTo(1);
  }

  @Test
  void everyShippedCatchCanBeMadeAndAnUnknownOneStopsTheServer() {
    var prizes = prizes();
    assertThat(config().catches())
        .allSatisfy(each ->
            assertThat(prizes.maker(each.item()).apply(each.most()).getAmount())
                .isEqualTo(each.most()));
    assertThatIllegalArgumentException().isThrownBy(() -> prizes.maker("SKYGRASS"));
    assertThatIllegalArgumentException().isThrownBy(() -> prizes.maker("minecraft:skygrass"));
  }

  /** What MockBukkit leaves out of a player: wearing out what they hold. */
  private static final class Angler extends PlayerMock {
    private int wear;
    private @Nullable EquipmentSlot worn;

    Angler(ServerMock server) {
      super(server, "Angler");
    }

    @Override
    public void damageItemStack(EquipmentSlot slot, int amount) {
      worn = slot;
      wear += amount;
    }
  }

  /** What MockBukkit leaves out of a hook. */
  private static final class Hook extends FishHookMock {
    private HookState state = HookState.UNHOOKED;

    Hook(ServerMock server) {
      super(server, UUID.randomUUID());
    }

    @Override
    public HookState getState() {
      return state;
    }

    @Override
    public void setHookedEntity(@Nullable Entity entity) {
      super.setHookedEntity(entity);
      state = HookState.HOOKED_ENTITY;
    }
  }

  private static final class Shards implements StormShards {
    @Override
    public ItemStack create(int amount) {
      return ItemStack.of(Material.PRISMARINE_SHARD, amount);
    }

    @Override
    public boolean isShard(ItemStack item) {
      return item.getType() == Material.PRISMARINE_SHARD;
    }

    @Override
    public OptionalInt stormTier(ItemStack item) {
      return OptionalInt.empty();
    }
  }

  private static final class Scrolls implements SpellScrolls {
    @Override
    public Set<String> spellIds() {
      return Set.of("blink", "leap");
    }

    @Override
    public Set<String> discoverableSpellIds() {
      return Set.of();
    }

    @Override
    public Optional<ItemStack> book(String spellId, int amount) {
      return Optional.empty();
    }

    @Override
    public OptionalInt tier(String spellId) {
      return OptionalInt.of(1);
    }

    @Override
    public Optional<ItemStack> scroll(String spellId, int amount) {
      return Optional.of(ItemStack.of(Material.PAPER, amount));
    }

    @Override
    public Optional<String> spellOf(ItemStack item) {
      return Optional.empty();
    }
  }
}
