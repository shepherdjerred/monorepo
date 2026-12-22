package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.destroystokyo.paper.profile.ProfileProperty;
import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.HuntDisplay;
import com.shepherdjerred.thestorm.seasonal.domain.HuntItem;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import com.shepherdjerred.thestorm.seasonal.domain.Signal;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Interaction;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.event.world.ChunkUnloadEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.SkullMeta;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * Hunt collectibles as non-persistent display entities: a floating item or head plus an interaction
 * box to click. They exist only while their hunt runs and their chunk is loaded, are never saved
 * with the world and change no blocks, so there is nothing to clean up. A player's found
 * collectibles are hidden from them.
 */
final class HuntDisplays implements Listener {

  private final SeasonalRuntime runtime;
  private final Contributions contributions;
  private final Deliveries deliveries;
  private final Predicate<Location> publicAccess;
  private final NamespacedKey key;
  private final Map<String, Pair> spawned = new HashMap<>();
  private final Map<UUID, Set<String>> found = new HashMap<>();
  private final Set<String> inFlight = new HashSet<>();

  private record Spot(SeasonalRuntime.Active<Activity.Hunt> hunt, HuntItem item) {
    String tag() {
      return HuntDisplays.tag(hunt.ref(), item.id());
    }
  }

  private record Pair(Spot spot, ItemDisplay display, Interaction box) {
    boolean valid() {
      return display.isValid() && box.isValid();
    }

    void remove() {
      display.remove();
      box.remove();
    }
  }

  HuntDisplays(
      SeasonalRuntime runtime,
      Contributions contributions,
      Deliveries deliveries,
      Predicate<Location> publicAccess) {
    this.runtime = runtime;
    this.contributions = contributions;
    this.deliveries = deliveries;
    this.publicAccess = publicAccess;
    this.key = new NamespacedKey(runtime.plugin(), "seasonal_hunt");
  }

  /** The persistent-data tag naming one collectible in one occurrence. */
  static String tag(ActivityRef ref, String itemId) {
    return ref.eventId() + "/" + ref.year() + "/" + ref.activityId() + "/" + itemId;
  }

  /** Fails at enable when content names an unknown display item or an unloaded world. */
  static void validate(List<Activity.Hunt> hunts, Predicate<String> worldLoaded) {
    for (var hunt : hunts) {
      if (hunt.display() instanceof HuntDisplay.Item(var material)) {
        RewardGiver.PaperNames.item(material);
      }
      for (var item : hunt.items()) {
        if (!worldLoaded.test(item.world())) {
          throw new IllegalStateException(
              "hunt item " + item.id() + " is in unloaded world " + item.world());
        }
      }
    }
  }

  /** Spawns the running hunts' collectibles in loaded chunks and removes any that ended. */
  void reconcile() {
    var wanted = new HashMap<String, Spot>();
    spots().forEach(spot -> wanted.put(spot.tag(), spot));
    spawned
        .entrySet()
        .removeIf(entry -> {
          if (wanted.containsKey(entry.getKey()) && entry.getValue().valid()) {
            return false;
          }
          entry.getValue().remove();
          return true;
        });
    for (var spot : wanted.values()) {
      var world = runtime.plugin().getServer().getWorld(spot.item().world());
      if (world != null && world.isChunkLoaded(spot.item().x() >> 4, spot.item().z() >> 4)) {
        ensure(world, spot);
      }
    }
  }

  /** Removes every collectible (the kill switch turned off or the plugin is stopping). */
  void clear() {
    spawned.values().forEach(Pair::remove);
    spawned.clear();
  }

  /** Loads which collectibles a joining player already found, then hides them from them. */
  void load(Player player) {
    var id = player.getUniqueId();
    for (var hunt : runtime.active(Activity.Hunt.class)) {
      var _ =
          runtime
              .store()
              .finds(id, hunt.ref())
              .whenCompleteAsync(
                  (items, failure) -> {
                    if (failure != null) {
                      runtime.logger().error("Seasonal hunt finds could not be loaded", failure);
                      return;
                    }
                    if (!player.isOnline()) {
                      return;
                    }
                    for (var item : items) {
                      hide(player, tag(hunt.ref(), item));
                    }
                  },
                  runtime.scheduler().mainThread());
    }
  }

  void forget(Player player) {
    found.remove(player.getUniqueId());
  }

  @EventHandler
  public void onChunkLoad(ChunkLoadEvent event) {
    var chunk = event.getChunk();
    for (var spot : spots()) {
      var item = spot.item();
      if (item.world().equals(chunk.getWorld().getName())
          && item.x() >> 4 == chunk.getX()
          && item.z() >> 4 == chunk.getZ()) {
        ensure(chunk.getWorld(), spot);
      }
    }
  }

  @EventHandler
  public void onChunkUnload(ChunkUnloadEvent event) {
    var chunk = event.getChunk();
    spawned
        .values()
        .removeIf(pair -> {
          var item = pair.spot().item();
          if (item.world().equals(chunk.getWorld().getName())
              && item.x() >> 4 == chunk.getX()
              && item.z() >> 4 == chunk.getZ()) {
            pair.remove();
            return true;
          }
          return false;
        });
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onClick(PlayerInteractEntityEvent event) {
    if (!(event.getRightClicked() instanceof Interaction box) || tagOf(box) == null) {
      return;
    }
    event.setCancelled(true);
    if (event.getHand() == EquipmentSlot.HAND) {
      touch(event.getPlayer(), box);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  public void onPunch(PrePlayerAttackEntityEvent event) {
    if (event.getAttacked() instanceof Interaction box && tagOf(box) != null) {
      event.setCancelled(true);
      touch(event.getPlayer(), box);
    }
  }

  private @Nullable String tagOf(Interaction box) {
    return box.getPersistentDataContainer().get(key, PersistentDataType.STRING);
  }

  private void touch(Player player, Interaction box) {
    var tag = tagOf(box);
    if (tag == null) {
      return;
    }
    var pair = spawned.get(tag);
    if (pair == null
        || !publicAccess.test(box.getLocation())
        || spots().stream().noneMatch(spot -> spot.tag().equals(tag))) {
      // The hunt ended or the site became private since this collectible appeared.
      if (pair != null) {
        spawned.remove(tag);
        pair.remove();
      } else {
        box.remove();
      }
      return;
    }
    find(player, pair.spot());
  }

  private void find(Player player, Spot spot) {
    if (!runtime.eligible(player)) {
      return;
    }
    var flight = player.getUniqueId() + "/" + spot.tag();
    if (!inFlight.add(flight)) {
      return;
    }
    var hunt = spot.hunt();
    var tiers = hunt.activity().tiers();
    var total = hunt.activity().items().size();
    var _ =
        runtime
            .store()
            .find(
                new SeasonalStore.HuntVisit(
                    hunt.ref(),
                    player.getUniqueId(),
                    spot.item().id(),
                    tiers,
                    runtime.time().instant(),
                    hunt.running().event().completionHunt().equals(hunt.activity().id())
                        ? total
                        : 0,
                    hunt.title()))
            .whenCompleteAsync(
                (result, failure) -> {
                  inFlight.remove(flight);
                  if (failure != null) {
                    runtime.logger().error("Seasonal hunt find could not be saved", failure);
                    return;
                  }
                  finishFind(player, spot, result);
                },
                runtime.scheduler().mainThread());
  }

  private void finishFind(Player player, Spot spot, SeasonalStore.HuntFind result) {
    var hunt = spot.hunt();
    var total = hunt.activity().items().size();
    if (result.fresh()
        && result.finds() == total
        && hunt.running().event().completionHunt().equals(hunt.activity().id())) {
      deliveries.deliverTitles(player.getUniqueId());
    }
    if (!player.isOnline()) {
      return;
    }
    var title = hunt.title();
    var name = hunt.activity().name();
    hide(player, spot.tag());
    if (!result.fresh()) {
      SeasonalText.info(player, title, SeasonalCopy.huntAlreadyFound(result.finds(), total));
      return;
    }
    player.playSound(player, Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 1f, 1.2f);
    SeasonalText.success(player, title, SeasonalCopy.huntFound(name, result.finds(), total));
    runtime
        .analytics()
        .game(
            player.getUniqueId(),
            ProductAnalytics.GameEvent.SEASONAL_HUNT_FOUND,
            Map.of(
                "event",
                hunt.ref().eventId(),
                "activity",
                hunt.activity().id(),
                "item",
                spot.item().id(),
                "finds",
                result.finds(),
                "total",
                total));
    contributions.record(player.getUniqueId(), new Signal.HuntFound(), hunt.ref().eventId());
    for (var tier : result.reached()) {
      SeasonalText.success(player, title, SeasonalCopy.huntTier(tier.finds(), name));
    }
    if (result.finds() == total) {
      SeasonalText.success(player, title, SeasonalCopy.huntEveryOne(name));
    }
    if (!result.reached().isEmpty()) {
      deliveries.deliver(player);
    }
  }

  private List<Spot> spots() {
    return runtime.active(Activity.Hunt.class).stream()
        .flatMap(hunt -> hunt.activity().items().stream().map(item -> new Spot(hunt, item)))
        .toList();
  }

  private void ensure(World world, Spot spot) {
    var item = spot.item();
    var center = new Location(world, item.x() + 0.5, item.y(), item.z() + 0.5);
    var existing = spawned.get(spot.tag());
    if (!publicAccess.test(center)) {
      if (existing != null) {
        spawned.remove(spot.tag());
        existing.remove();
      }
      return;
    }
    if (existing != null && existing.valid()) {
      return;
    }
    if (existing != null) {
      existing.remove();
    }
    var tag = spot.tag();
    var display =
        world.spawn(
            center.clone().add(0, 0.5, 0),
            ItemDisplay.class,
            entity -> {
              entity.setItemStack(stack(spot.hunt().activity().display()));
              entity.setBillboard(Display.Billboard.VERTICAL);
              mark(entity, tag);
            });
    var box =
        world.spawn(
            center,
            Interaction.class,
            entity -> {
              entity.setInteractionWidth(0.9f);
              entity.setInteractionHeight(1.0f);
              entity.setResponsive(true);
              mark(entity, tag);
            });
    spawned.put(tag, new Pair(spot, display, box));
    found.forEach((player, tags) -> {
      if (tags.contains(tag)) {
        var online = runtime.plugin().getServer().getPlayer(player);
        if (online != null) {
          online.hideEntity(runtime.plugin(), display);
          online.hideEntity(runtime.plugin(), box);
        }
      }
    });
  }

  private void hide(Player player, String tag) {
    found.computeIfAbsent(player.getUniqueId(), ignored -> new HashSet<>()).add(tag);
    var pair = spawned.get(tag);
    if (pair != null) {
      player.hideEntity(runtime.plugin(), pair.display());
      player.hideEntity(runtime.plugin(), pair.box());
    }
  }

  private void mark(Entity entity, String tag) {
    entity.setPersistent(false);
    entity.getPersistentDataContainer().set(key, PersistentDataType.STRING, tag);
  }

  private ItemStack stack(HuntDisplay display) {
    return switch (display) {
      case HuntDisplay.Item(var material) -> new ItemStack(RewardGiver.PaperNames.item(material));
      case HuntDisplay.Head(var texture) -> {
        var head = new ItemStack(Material.PLAYER_HEAD);
        var profile =
            runtime
                .plugin()
                .getServer()
                .createProfile(
                    UUID.nameUUIDFromBytes(texture.getBytes(StandardCharsets.UTF_8)), "seasonal");
        var skin =
            "{\"textures\":{\"SKIN\":{\"url\":\"http://textures.minecraft.net/texture/"
                + texture
                + "\"}}}";
        profile.setProperty(
            new ProfileProperty(
                "textures",
                Base64.getEncoder().encodeToString(skin.getBytes(StandardCharsets.UTF_8))));
        head.editMeta(SkullMeta.class, meta -> meta.setPlayerProfile(profile));
        yield head;
      }
    };
  }
}
