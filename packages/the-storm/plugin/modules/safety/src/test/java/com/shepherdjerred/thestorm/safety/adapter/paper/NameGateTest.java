package com.shepherdjerred.thestorm.safety.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.MuteLookup;
import com.shepherdjerred.thestorm.core.safety.ContentReview;
import com.shepherdjerred.thestorm.safety.adapter.db.JooqEvidenceStore;
import com.shepherdjerred.thestorm.safety.app.SafetyService;
import com.shepherdjerred.thestorm.safety.domain.SafetyCopy;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.gson.GsonComponentSerializer;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.entity.Cow;
import org.bukkit.entity.Player;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.inventory.PrepareAnvilEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.AnvilInventory;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.view.AnvilView;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.inventory.AnvilInventoryMock;
import org.mockbukkit.mockbukkit.inventory.SimpleInventoryViewMock;

final class NameGateTest {
  private static final ContentReview ALLOW =
      new ContentReview("allow", "none", 1, "Allowed.", "fixture", 0, 0, Map.of(), true);
  private static final ContentReview THREAT_BLOCK =
      new ContentReview(
          "block", "threat", 0.99, "Targeted threat.", "fixture", 0, 0, Map.of(), true);

  @TempDir Path directory;

  private ServerMock server;
  private World world;
  private StormDatabase database;
  private JooqEvidenceStore store;
  private SafetyService safety;
  private NamespacedKey approvedNameHashKey;
  private final GameMetrics metrics = new GameMetrics();
  private final AtomicBoolean muted = new AtomicBoolean(false);
  private final AtomicInteger classifierCalls = new AtomicInteger();
  private final AtomicReference<CompletableFuture<ContentReview>> classifierResponse =
      new AtomicReference<>();

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    world = server.addSimpleWorld("world");
    var plugin = MockBukkit.createMockPlugin("TheStorm");
    approvedNameHashKey = new NamespacedKey(plugin, NameGate.APPROVED_NAME_HASH_KEY);
    database = StormDatabase.open(directory.resolve("safety.db"));
    database.migrate("safety", getClass().getClassLoader());
    store = new JooqEvidenceStore(database);
    classifierResponse.set(CompletableFuture.completedFuture(ALLOW));

    var services = new Services();
    services.provide(GameMetrics.class, metrics);
    services.provide(MuteLookup.class, actor -> muted.get());
    var context = SafetyGateTestSupport.context(plugin, database, services, directory);
    safety =
        SafetyGateTestSupport.safetyService(store, classifierCalls, classifierResponse, () -> true);
    safety.mutes(actor -> CompletableFuture.completedFuture(muted.get()));
    safety.penalties(request -> CompletableFuture.completedFuture(null));
    server
        .getPluginManager()
        .registerEvents(
            new NameGate(
                context,
                safety,
                meta -> {
                  var display = meta.displayName();
                  return display == null ? "{}" : GsonComponentSerializer.gson().serialize(display);
                }),
            plugin);
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
    database.close();
  }

  private static ItemStack namedItem(Material material, String name, int amount) {
    var stack = ItemStack.of(material, amount);
    stack.editMeta(meta -> meta.displayName(Component.text(name)));
    return stack;
  }

  private ItemStack stampedTag(String name) {
    var tag = namedItem(Material.NAME_TAG, name, 1);
    var hash = NameGate.sha256Hex(name);
    tag.editMeta(meta ->
        meta.getPersistentDataContainer()
            .set(approvedNameHashKey, PersistentDataType.STRING, hash));
    return tag;
  }

  private @Nullable String hashOf(ItemStack item) {
    var data = item.getItemMeta().getPersistentDataContainer();
    return data.get(approvedNameHashKey, PersistentDataType.STRING);
  }

  private PlayerMock aliceAtOrigin() {
    var alice = server.addPlayer("Alice");
    assertThat(alice.teleport(new Location(world, 0, 64, 0))).isTrue();
    return alice;
  }

  private Cow spawnCow(double x) {
    return world.spawn(new Location(world, x, 64, 0), Cow.class);
  }

  private static void equipTag(PlayerMock player, ItemStack tag) {
    player.getInventory().setItem(0, tag);
    player.getInventory().setHeldItemSlot(0);
  }

  private PlayerInteractEntityEvent useTag(PlayerMock player, Cow cow) {
    var event = new PlayerInteractEntityEvent(player, cow, EquipmentSlot.HAND);
    server.getPluginManager().callEvent(event);
    return event;
  }

  private TestAnvilView openAnvil(PlayerMock player, Material material, String rename) {
    var anvil = new AnvilInventoryMock(player);
    anvil.setItem(0, ItemStack.of(material));
    var view = new TestAnvilView(player, anvil, rename);
    player.openInventory(view);
    var event = new PrepareAnvilEvent(view, namedItem(material, rename, 1));
    server.getPluginManager().callEvent(event);
    assertThat(event.getResult()).isNull();
    return view;
  }

  private void flush() {
    SafetyGateTestSupport.flush(server, safety, database);
  }

  private int eventCount(PlayerMock player, String outcome) {
    return store
        .strikes(player.getUniqueId(), outcome, SafetyGateTestSupport.NOW.minusSeconds(1))
        .join();
  }

  private long failOpenCount(String surface) {
    for (var counter : metrics.counters())
      if (counter.name().equals(ContentAdmission.FAIL_OPEN_METRIC))
        return counter.values().getOrDefault(List.of(surface), 0L);
    return 0L;
  }

  private static List<String> drainedMessages(PlayerMock player) {
    return SafetyGateTestSupport.drainedMessages(player);
  }

  private static void assertRejected(PlayerMock player, String category) {
    assertThat(drainedMessages(player))
        .singleElement()
        .asString()
        .contains("not published (" + category + ")");
  }

  @Test
  void anvilFailsOpenOnUpstreamFailureAndStampsApprovedNameTagHash() {
    var alice = server.addPlayer("Alice");
    classifierResponse.set(CompletableFuture.failedFuture(new IllegalStateException("HTTP 502")));
    var view = openAnvil(alice, Material.NAME_TAG, "Fluffy");
    // 600ms debounce (12 ticks): no screening call yet after 300ms (6 ticks).
    server.getScheduler().performTicks(6);
    assertThat(classifierCalls.get()).isZero();
    assertThat(view.getTopInventory().getItem(2)).isNull();

    server.getScheduler().performTicks(6);
    flush();

    var output = requireNonNull(view.getTopInventory().getItem(2));
    assertThat(output.getType()).isEqualTo(Material.NAME_TAG);
    assertThat(hashOf(output)).isEqualTo(NameGate.sha256Hex("Fluffy"));
    assertThat(classifierCalls.get()).isEqualTo(1);
    assertThat(failOpenCount("item-name")).isEqualTo(1L);
    assertThat(eventCount(alice, "unavailable-allowed:anvil-name-approved")).isEqualTo(1);
    assertThat(store.search("Alice", "Fluffy", 10).join()).contains("Fluffy");
    assertThat(drainedMessages(alice)).isEmpty();
  }

  @Test
  void unstampedNameTagFailsOpenRenamesMobConsumesTagAndIncrementsMetric() {
    var alice = aliceAtOrigin();
    var cow = spawnCow(2);
    equipTag(alice, namedItem(Material.NAME_TAG, "Barnaby", 1));
    classifierResponse.set(CompletableFuture.failedFuture(new IllegalStateException("HTTP 429")));

    assertThat(useTag(alice, cow).isCancelled()).isTrue();
    assertThat(alice.nextActionBar())
        .isEqualTo(Component.text(SafetyCopy.nameChecking(), NamedTextColor.GRAY));
    flush();

    assertThat(cow.customName()).isEqualTo(Component.text("Barnaby"));
    assertThat(cow.isPersistenceRequired()).isTrue();
    assertThat(alice.getInventory().getItem(0)).isNull();
    assertThat(drainedMessages(alice)).containsExactly(SafetyCopy.nameApproved());
    assertThat(failOpenCount("entity-name")).isEqualTo(1L);
    assertThat(eventCount(alice, "unavailable-allowed:entity-renamed")).isEqualTo(1);
    assertThat(store.search("Alice", "Barnaby", 10).join()).contains("Barnaby");
  }

  @Test
  void realBlockVerdictsStillRejectBothAnvilAndNameTag() {
    var alice = aliceAtOrigin();
    classifierResponse.set(CompletableFuture.completedFuture(THREAT_BLOCK));
    var threatAnvil = openAnvil(alice, Material.IRON_SWORD, "[fixture-threat]");
    server.getScheduler().performTicks(12);
    flush();
    assertThat(threatAnvil.getTopInventory().getItem(2)).isNull();
    assertRejected(alice, "threat");
    assertThat(failOpenCount("item-name")).isZero();

    // Stage-1 deterministic block still rejects in an anvil even if upstream moderation is down.
    classifierResponse.set(CompletableFuture.failedFuture(new IllegalStateException("HTTP 502")));
    var stageOneAnvil = openAnvil(alice, Material.NAME_TAG, "go k y s");
    server.getScheduler().performTicks(12);
    flush();
    assertThat(stageOneAnvil.getTopInventory().getItem(2)).isNull();
    assertRejected(alice, "harassment");
    assertThat(failOpenCount("item-name")).isZero();

    classifierResponse.set(CompletableFuture.completedFuture(THREAT_BLOCK));
    var cow = spawnCow(2);
    equipTag(alice, namedItem(Material.NAME_TAG, "[fixture-threat]", 1));
    assertThat(useTag(alice, cow).isCancelled()).isTrue();
    flush();
    assertThat(cow.customName()).isNull();
    assertThat(cow.isPersistenceRequired()).isFalse();
    assertThat(alice.getInventory().getItem(0)).isNotNull();
    assertRejected(alice, "threat");
    assertThat(failOpenCount("entity-name")).isZero();
  }

  @Test
  void anvilApprovedNameTagAppliesInstantlyAndTamperedHashFallsBackToScreening() {
    var alice = aliceAtOrigin();
    var view = openAnvil(alice, Material.NAME_TAG, "Bessie");
    server.getScheduler().performTicks(12);
    flush();
    var stamped = requireNonNull(view.getTopInventory().getItem(2));
    assertThat(hashOf(stamped)).isEqualTo(NameGate.sha256Hex("Bessie"));

    classifierCalls.set(0);
    var cow = spawnCow(2);
    equipTag(alice, stamped);
    assertThat(useTag(alice, cow).isCancelled()).isFalse();
    flush();
    assertThat(alice.nextActionBar()).isNull();
    assertThat(classifierCalls.get()).isZero();
    assertThat(eventCount(alice, "entity-renamed-preapproved")).isEqualTo(1);
    assertThat(store.search("Alice", "Bessie", 10).join()).contains("Bessie");

    // Mutate display name without updating the hash: must fall back to full screening.
    var tampered = stamped.clone();
    tampered.editMeta(meta -> meta.displayName(Component.text("Tampered")));
    var secondCow = spawnCow(3);
    equipTag(alice, tampered);
    assertThat(useTag(alice, secondCow).isCancelled()).isTrue();
    assertThat(alice.nextActionBar())
        .isEqualTo(Component.text(SafetyCopy.nameChecking(), NamedTextColor.GRAY));
    flush();
    assertThat(classifierCalls.get()).isEqualTo(1);
    assertThat(secondCow.customName()).isEqualTo(Component.text("Tampered"));
    assertThat(secondCow.isPersistenceRequired()).isTrue();
  }

  @Test
  void preapprovedNameTagStillEnforcesSynchronousMuteAndStageOneBlock() {
    var alice = aliceAtOrigin();
    var cow = spawnCow(2);

    muted.set(true);
    equipTag(alice, stampedTag("Bessie"));
    assertThat(useTag(alice, cow).isCancelled()).isTrue();
    assertThat(drainedMessages(alice))
        .singleElement()
        .asString()
        .contains("not published (none)")
        .contains(SafetyCopy.reasonMuted());

    muted.set(false);
    equipTag(alice, stampedTag("go k y s"));
    assertThat(useTag(alice, cow).isCancelled()).isTrue();
    flush();
    assertThat(classifierCalls.get()).isZero();
    assertRejected(alice, "harassment");
  }

  @Test
  void unstampedNameTagSurvivesHotbarScrollAndConsumesMatchingInventorySlot() {
    var alice = aliceAtOrigin();
    // 8 blocks away exercises the relaxed 10-block distance limit (64 <= 100).
    var cow = spawnCow(8);
    equipTag(alice, namedItem(Material.NAME_TAG, "Wanderer", 2));
    var pending = new CompletableFuture<ContentReview>();
    classifierResponse.set(pending);

    assertThat(useTag(alice, cow).isCancelled()).isTrue();
    // Scroll hotbar away from the name tag while screening is in flight.
    alice.getInventory().setHeldItemSlot(4);
    pending.complete(ALLOW);
    flush();

    assertThat(cow.customName()).isEqualTo(Component.text("Wanderer"));
    assertThat(cow.isPersistenceRequired()).isTrue();
    assertThat(requireNonNull(alice.getInventory().getItem(0)).getAmount()).isEqualTo(1);
    assertThat(drainedMessages(alice)).containsExactly(SafetyCopy.nameApproved());
  }

  @Test
  void genuinelyStaleEntityOrTagNotifiesPlayerWithRetryCopy() {
    var alice = aliceAtOrigin();
    equipTag(alice, namedItem(Material.NAME_TAG, "Ghost", 1));

    var removedCow = spawnCow(2);
    var removedPending = new CompletableFuture<ContentReview>();
    classifierResponse.set(removedPending);
    assertThat(useTag(alice, removedCow).isCancelled()).isTrue();
    removedCow.remove();
    removedPending.complete(ALLOW);
    flush();
    assertThat(drainedMessages(alice)).containsExactly(SafetyCopy.nameRetry());
    assertThat(alice.getInventory().getItem(0)).isNotNull();

    var farCow = spawnCow(2);
    var farPending = new CompletableFuture<ContentReview>();
    classifierResponse.set(farPending);
    assertThat(useTag(alice, farCow).isCancelled()).isTrue();
    assertThat(farCow.teleport(new Location(world, 12, 64, 0))).isTrue();
    farPending.complete(ALLOW);
    flush();
    assertThat(farCow.customName()).isNull();
    assertThat(drainedMessages(alice)).containsExactly(SafetyCopy.nameRetry());
    assertThat(alice.getInventory().getItem(0)).isNotNull();
  }

  @Test
  void offlinePlayerDuringFailOpenRecordsUnavailableStale() {
    var alice = aliceAtOrigin();
    var cow = spawnCow(2);
    equipTag(alice, namedItem(Material.NAME_TAG, "OfflineTag", 1));
    var pending = new CompletableFuture<ContentReview>();
    classifierResponse.set(pending);

    assertThat(useTag(alice, cow).isCancelled()).isTrue();
    assertThat(alice.disconnect()).isTrue();
    pending.completeExceptionally(new IllegalStateException("timeout"));
    flush();
    assertThat(cow.customName()).isNull();
    assertThat(failOpenCount("entity-name")).isEqualTo(1L);
    assertThat(eventCount(alice, "unavailable-stale")).isEqualTo(1);
  }

  private static final class TestAnvilView extends SimpleInventoryViewMock implements AnvilView {
    private final AnvilInventoryMock anvil;
    private final @Nullable String renameText;

    private TestAnvilView(Player player, AnvilInventoryMock anvil, String renameText) {
      super(player, anvil, player.getInventory(), InventoryType.ANVIL);
      this.anvil = anvil;
      this.renameText = renameText;
    }

    @Override
    public AnvilInventory getTopInventory() {
      return anvil;
    }

    @Override
    public @Nullable String getRenameText() {
      return renameText;
    }

    @Override
    public int getRepairItemCountCost() {
      return 0;
    }

    @Override
    public int getRepairCost() {
      return 0;
    }

    @Override
    public int getMaximumRepairCost() {
      return 40;
    }

    @Override
    public void setRepairItemCountCost(int amount) {
      throw new UnsupportedOperationException();
    }

    @Override
    public void setRepairCost(int levels) {
      throw new UnsupportedOperationException();
    }

    @Override
    public void setMaximumRepairCost(int levels) {
      throw new UnsupportedOperationException();
    }

    @Override
    public boolean bypassesEnchantmentLevelRestriction() {
      return false;
    }

    @Override
    public void bypassEnchantmentLevelRestriction(boolean bypass) {
      throw new UnsupportedOperationException();
    }
  }
}
