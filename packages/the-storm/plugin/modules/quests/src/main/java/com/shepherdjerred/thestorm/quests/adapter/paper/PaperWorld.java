package com.shepherdjerred.thestorm.quests.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.npcs.app.NpcDirectory;
import com.shepherdjerred.thestorm.npcs.app.NpcMarkers;
import com.shepherdjerred.thestorm.npcs.app.QuestMarker;
import com.shepherdjerred.thestorm.quests.app.QuestWorld;
import com.shepherdjerred.thestorm.quests.domain.content.QuestContent;
import com.shepherdjerred.thestorm.quests.domain.engine.Facts;
import com.shepherdjerred.thestorm.quests.domain.engine.KillCredit;
import com.shepherdjerred.thestorm.quests.domain.model.Action;
import com.shepherdjerred.thestorm.quests.domain.model.Action.NpcMark;
import com.shepherdjerred.thestorm.quests.domain.model.ItemMatch;
import com.shepherdjerred.thestorm.quests.domain.model.Region;
import com.shepherdjerred.thestorm.quests.domain.view.Journal;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import java.time.Duration;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.inventory.ItemStack;

/** {@link QuestWorld} on a live Paper server. Main thread. */
final class PaperWorld implements QuestWorld {

  /**
   * What the world needs.
   *
   * @param spawnedMobLife how long quest-spawned creatures live
   */
  record Parts(
      Server server,
      Scheduler scheduler,
      QuestContent content,
      TrackLevels tracks,
      Protection protection,
      NpcDirectory npcs,
      NpcMarkers markers,
      SidebarDisplay sidebars,
      ActionBarChannel actionBars,
      QuestPresence presence,
      com.shepherdjerred.thestorm.core.snapshot.DeliveryProof proof,
      Duration spawnedMobLife,
      ActiveSeasons seasons) {}

  private final Parts parts;
  private final java.util.Set<UUID> traveling = new java.util.HashSet<>();

  PaperWorld(Parts parts) {
    this.parts = parts;
    parts.presence().sessions().registerOperation(traveling::contains);
  }

  @Override
  public Optional<Facts> facts(UUID player) {
    return player(player)
        .map(found -> new PaperFacts(found, parts.tracks(), parts.content(), parts.seasons()));
  }

  @Override
  public Optional<Player> player(UUID player) {
    // Quest state, rewards, and deliveries follow the player in every ordinary world, not just the
    // NPC's world: a player who earned a turn-in while out in the frontier still gets paid.
    return Optional.ofNullable(parts.server().getPlayer(player))
        .filter(Player::isOnline)
        .filter(parts.presence()::takesPart);
  }

  @Override
  public boolean ordinarySurvival(UUID player) {
    return player(player).filter(found -> found.getGameMode() == GameMode.SURVIVAL).isPresent();
  }

  private static final org.bukkit.NamespacedKey RECEIPT =
      new org.bukkit.NamespacedKey("thestorm", "quest_item_receipt");

  @Override
  public boolean hasReceipt(UUID player, UUID operation) {
    return player(player)
        .map(found ->
            operation
                .toString()
                .equals(
                    found
                        .getPersistentDataContainer()
                        .get(RECEIPT, org.bukkit.persistence.PersistentDataType.STRING)))
        .orElse(false);
  }

  @Override
  public CompletableFuture<Boolean> items(UUID player, UUID operation, Action action) {
    var recipient = player(player);
    if (recipient.isEmpty() || !parts.proof().available())
      return CompletableFuture.completedFuture(false);
    var found = recipient.orElseThrow();
    if (!hasReceipt(player, operation)) {
      if (action instanceof Action.Give(var item, var amount)) {
        var inventory = found.getInventory();
        var original =
            java.util.Arrays.stream(inventory.getStorageContents())
                .map(stack -> stack == null ? null : stack.clone())
                .toArray(ItemStack[]::new);
        if (!inventory.addItem(ItemStacks.make(item, amount).toArray(ItemStack[]::new)).isEmpty()) {
          inventory.setStorageContents(original);
          return CompletableFuture.completedFuture(false);
        }
      } else if (!(action instanceof Action.Take(var item, var amount))
          || !take(player, item, amount)) {
        return CompletableFuture.completedFuture(false);
      }
      found
          .getPersistentDataContainer()
          .set(RECEIPT, org.bukkit.persistence.PersistentDataType.STRING, operation.toString());
    }
    return parts.proof().save(found, RECEIPT, operation.toString()).thenApply(ignored -> true);
  }

  @Override
  public void give(UUID player, ItemMatch item, int amount) {
    player(player)
        .ifPresent(found -> {
          for (var stack : ItemStacks.make(item, amount)) {
            found
                .getInventory()
                .addItem(stack)
                .values()
                .forEach(left -> found.getWorld().dropItem(Locations.of(found), left));
          }
        });
  }

  @Override
  public boolean take(UUID player, ItemMatch item, int amount) {
    var found = player(player);
    if (found.isEmpty() || ItemStacks.count(found.get(), item) < amount) {
      return false;
    }
    var removed = ItemStacks.take(found.get(), item, amount);
    if (removed.stream().mapToInt(ItemStack::getAmount).sum() != amount) {
      throw new IllegalStateException("quest item handover changed after its count check");
    }
    return true;
  }

  @Override
  public CompletableFuture<Boolean> teleport(UUID player, Region region) {
    var found = player(player);
    var destination = location(region);
    var sessions = parts.presence().sessions();
    if (found.isEmpty()
        || destination.isEmpty()
        || sessions.pending(player)
        || !parts.presence().allowsTravel(destination.orElseThrow())) {
      return CompletableFuture.completedFuture(false);
    }
    var target = destination.orElseThrow();
    var traveler = found.orElseThrow();
    traveling.add(player);
    return CompletableFuture.completedFuture(target)
        .thenCompose(at -> at.getWorld().getChunkAtAsync(at))
        .thenApplyAsync(ignored -> arrive(traveler, target), parts.scheduler().mainThread())
        .whenCompleteAsync(
            (ignored, failure) -> traveling.remove(player), parts.scheduler().mainThread());
  }

  private boolean arrive(Player traveler, Location target) {
    var id = traveler.getUniqueId();
    if (!traveler.isOnline()
        || !parts.presence().takesPart(traveler)
        || traveler.isDead()
        || !parts.presence().allowsTravel(target)) return false;
    return switch (parts.protection().check(id, ProtectedAction.TELEPORT_INTO, target)) {
      case Decision.Allowed() ->
          traveler.teleport(target.clone(), PlayerTeleportEvent.TeleportCause.PLUGIN)
              && traveler.getWorld().equals(target.getWorld())
              && Locations.of(traveler).distanceSquared(target) < 0.000001;
      case Decision.Denied(var reason) -> {
        traveler.sendMessage(reason);
        yield false;
      }
    };
  }

  @Override
  public void spawn(UUID player, Action.Spawn spawn, Region region) {
    var at = location(region);
    if (at.isEmpty() || player(player).isEmpty()) {
      return;
    }
    var type = EntityType.valueOf(spawn.entity());
    for (var index = 0; index < spawn.count(); index++) {
      var entity = at.get().getWorld().spawnEntity(at.get(), type);
      entity.addScoreboardTag(KillCredit.QUEST_SPAWNED);
      spawn
          .name()
          .ifPresent(name -> {
            entity.customName(Component.text(name));
            entity.setCustomNameVisible(true);
          });
      entity.setPersistent(false);
      var _ = parts.scheduler().runOnMainThreadLater(parts.spawnedMobLife(), entity::remove);
    }
  }

  @Override
  public void send(UUID player, Component message) {
    player(player).ifPresent(found -> found.sendMessage(message));
  }

  @Override
  public void actionBar(UUID player, Component message) {
    player(player).ifPresent(found -> parts.actionBars().show(found, Source.QUEST, message));
  }

  @Override
  public void markers(UUID player, Map<String, NpcMark> marks) {
    player(player)
        .ifPresent(found ->
            marks.forEach((npc, mark) -> {
              if (parts.npcs().find(npc).isPresent()) {
                parts.markers().set(found, npc, marker(mark));
              }
            }));
  }

  @Override
  public void sidebar(UUID player, Optional<Journal.Sidebar> sidebar) {
    player(player).ifPresent(found -> parts.sidebars().show(found, sidebar));
  }

  private Optional<Location> location(Region region) {
    return Optional.ofNullable(parts.server().getWorld(Key.key(region.world())))
        .map(world -> new Location(world, region.x(), region.y(), region.z()));
  }

  static QuestMarker marker(NpcMark mark) {
    return switch (mark) {
      case NONE -> QuestMarker.NONE;
      case AVAILABLE -> QuestMarker.AVAILABLE;
      case TURN_IN -> QuestMarker.TURN_IN;
    };
  }
}
