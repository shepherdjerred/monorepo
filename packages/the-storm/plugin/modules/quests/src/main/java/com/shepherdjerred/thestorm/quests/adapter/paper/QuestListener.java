package com.shepherdjerred.thestorm.quests.adapter.paper;

import com.shepherdjerred.thestorm.core.item.CustomItems;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.quests.app.QuestService;
import com.shepherdjerred.thestorm.quests.domain.config.QuestsConfig;
import com.shepherdjerred.thestorm.quests.domain.content.QuestContent;
import com.shepherdjerred.thestorm.quests.domain.engine.CraftCount;
import com.shepherdjerred.thestorm.quests.domain.engine.KillCredit;
import com.shepherdjerred.thestorm.quests.domain.engine.PartyActivity;
import com.shepherdjerred.thestorm.quests.domain.engine.PickupCredit;
import com.shepherdjerred.thestorm.quests.domain.engine.QuestEvent;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.ItemMergeEvent;
import org.bukkit.event.inventory.CraftItemEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerFishEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.ItemStack;

/**
 * Turns what players do into quest events, in every ordinary world: progress is not tied to the
 * world the giver lives in. Sealed worlds and arenas do not count ({@link QuestPresence}).
 * Everything listens at MONITOR and ignores cancelled events, so only what really happened counts.
 * Kills and pickups are shared with players within the party radius when they have recently played.
 */
final class QuestListener implements Listener {

  record Wiring(
      QuestService service,
      QuestContent content,
      SidebarDisplay sidebars,
      QuestPresence presence,
      QuestsConfig config,
      InstantSource time,
      GameMetrics.Counter events,
      ComponentLogger logger) {}

  private final QuestService service;
  private final QuestContent content;
  private final SidebarDisplay sidebars;
  private final QuestPresence presence;
  private final QuestsConfig config;
  private final InstantSource time;
  private final GameMetrics.Counter events;
  private final ComponentLogger logger;
  private final PlacedBlockEvents placed;
  private final PartyActivity activity = new PartyActivity();

  QuestListener(Wiring wiring, PlacedBlockEvents placed) {
    this.service = wiring.service();
    this.content = wiring.content();
    this.sidebars = wiring.sidebars();
    this.presence = wiring.presence();
    this.config = wiring.config();
    this.time = wiring.time();
    this.events = wiring.events();
    this.logger = wiring.logger();
    this.placed = placed;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    activity.acted(event.getPlayer().getUniqueId(), time.instant());
    var _ = service.join(event.getPlayer().getUniqueId());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    service.quit(event.getPlayer().getUniqueId());
    sidebars.forget(event.getPlayer().getUniqueId());
    activity.forget(event.getPlayer().getUniqueId());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onWorldChanged(PlayerChangedWorldEvent event) {
    if (!presence.takesPart(event.getPlayer())) {
      sidebars.show(event.getPlayer(), Optional.empty());
      return;
    }
    activity.acted(event.getPlayer().getUniqueId(), time.instant());
    if (service.state(event.getPlayer().getUniqueId()).isEmpty()) {
      var _ = service.join(event.getPlayer().getUniqueId());
    } else {
      service.resume(event.getPlayer().getUniqueId());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDeath(EntityDeathEvent event) {
    var killer = event.getEntity().getKiller();
    var spawnReason = event.getEntity().getEntitySpawnReason();
    if (killer == null
        || spawnReason == null
        || event.getEntity() instanceof Player
        || !presence.takesPart(killer)) {
      return;
    }
    var entityType = event.getEntity().getType().name();
    var tags = event.getEntity().getScoreboardTags();
    if (!KillCredit.eligible(spawnReason.name(), entityType, tags)) {
      var tagged =
          tags.contains(KillCredit.QUEST_SPAWNED) || tags.contains(KillCredit.ARENA_ENTITY);
      count("kill", killer, tagged ? "rejected_tag" : "rejected_spawn_reason");
      logger.info(
          "quest kill not credited: player={} entity={} world={} spawnReason={} reason={}",
          killer.getName(),
          entityType,
          killer.getWorld().getName(),
          spawnReason.name(),
          tagged ? "quest-or-arena-tag" : "farmed-spawn-reason");
      return;
    }
    count("kill", killer, "credited");
    activity.acted(killer.getUniqueId(), time.instant());
    service.event(killer.getUniqueId(), new QuestEvent.Killed(entityType), nearby(killer));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPickup(EntityPickupItemEvent event) {
    if (!(event.getEntity() instanceof Player player) || !presence.takesPart(player)) {
      return;
    }
    var item = event.getItem();
    var stack = item.getItemStack();
    if (CustomItems.isCustom(stack)) {
      return;
    }
    var amount =
        PickupCredit.amount(
            stack.getAmount(),
            event.getRemaining(),
            item.getScoreboardTags().contains(PickupCredit.PLAYER_DROPPED));
    if (amount == 0) {
      return;
    }
    count("pickup", player, "credited");
    activity.acted(player.getUniqueId(), time.instant());
    service.event(
        player.getUniqueId(),
        new QuestEvent.Collected(ItemStacks.facts(stack), amount),
        nearby(player));
    service.discover(player.getUniqueId(), stack.getType().name());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDrop(PlayerDropItemEvent event) {
    event.getItemDrop().addScoreboardTag(PickupCredit.PLAYER_DROPPED);
    activity.acted(event.getPlayer().getUniqueId(), time.instant());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onItemMerge(ItemMergeEvent event) {
    if (event.getEntity().getScoreboardTags().contains(PickupCredit.PLAYER_DROPPED)) {
      event.getTarget().addScoreboardTag(PickupCredit.PLAYER_DROPPED);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onCraft(CraftItemEvent event) {
    if (!(event.getWhoClicked() instanceof Player player) || !presence.takesPart(player)) {
      return;
    }
    if (event.getAction() == org.bukkit.event.inventory.InventoryAction.NOTHING
        || event.getAction() == org.bukkit.event.inventory.InventoryAction.UNKNOWN) return;
    var result = event.getRecipe().getResult();
    if (CustomItems.isCustom(result) || CustomItems.isCustom(event.getCurrentItem())) {
      return;
    }
    var ingredients = new ArrayList<Integer>();
    for (var stack : Locations.slots(event.getInventory().getMatrix())) {
      if (CustomItems.isCustom(stack)) {
        return;
      }
      if (stack != null && !stack.getType().isAir()) {
        ingredients.add(stack.getAmount());
      }
    }
    var made =
        CraftCount.of(event.isShiftClick(), result.getAmount(), ingredients, room(player, result));
    if (made > 0) {
      activity.acted(player.getUniqueId(), time.instant());
      count("craft", player, "credited");
      service.event(
          player.getUniqueId(), new QuestEvent.Crafted(ItemStacks.facts(result), made), List.of());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFish(PlayerFishEvent event) {
    if (presence.takesPart(event.getPlayer())
        && event.getState() == PlayerFishEvent.State.CAUGHT_FISH
        && event.getCaught() instanceof Item caught
        && !CustomItems.isCustom(caught.getItemStack())) {
      count("fish", event.getPlayer(), "credited");
      activity.acted(event.getPlayer().getUniqueId(), time.instant());
      service.event(
          event.getPlayer().getUniqueId(),
          new QuestEvent.Fished(ItemStacks.facts(caught.getItemStack())),
          List.of());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBreak(BlockBreakEvent event) {
    var player = event.getPlayer();
    var block = event.getBlock();
    var eligible = presence.takesPart(player);
    if (eligible) {
      activity.acted(player.getUniqueId(), time.instant());
    }
    var material = block.getType().name();
    var world = block.getWorld().getName();
    var id = player.getUniqueId();
    placed.broken(
        block,
        eligible,
        mined -> {
          events.increment("mined", world, mined ? "credited" : "rejected_placed");
          if (mined) {
            service.event(id, new QuestEvent.Mined(material), List.of());
          }
        });
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    var eligible =
        presence.takesPart(event.getPlayer()) && !CustomItems.isCustom(event.getItemInHand());
    placed.placed(event, eligible);
    if (!eligible) {
      return;
    }
    count("placed", event.getPlayer(), "credited");
    activity.acted(event.getPlayer().getUniqueId(), time.instant());
    service.event(
        event.getPlayer().getUniqueId(),
        new QuestEvent.Placed(event.getBlockPlaced().getType().name()),
        List.of());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onMove(PlayerMoveEvent event) {
    if (!event.hasChangedBlock() || !presence.takesPart(event.getPlayer())) {
      return;
    }
    activity.acted(event.getPlayer().getUniqueId(), time.instant());
    var to = event.getTo();
    var world = to.getWorld().getKey().asString();
    var inside =
        content.regions().values().stream()
            .filter(region -> region.contains(world, to.getX(), to.getY(), to.getZ()))
            .map(region -> region.id())
            .collect(Collectors.toUnmodifiableSet());
    if (!inside.isEmpty()) {
      service.event(event.getPlayer().getUniqueId(), new QuestEvent.Reached(inside), List.of());
    }
  }

  /** Online players within the party radius of {@code player}, in the same world. */
  private List<UUID> nearby(Player player) {
    if (config.party().radius() <= 0) {
      return List.of();
    }
    var now = time.instant();
    return Locations.of(player).getNearbyPlayers(config.party().radius()).stream()
        .filter(other -> !other.equals(player))
        .filter(presence::takesPart)
        .filter(other -> activity.active(other.getUniqueId(), now, config.party().active()))
        .map(Player::getUniqueId)
        .toList();
  }

  /** Counts one quest event decision so a stuck objective can be diagnosed from metrics. */
  private void count(String event, Player player, String outcome) {
    events.increment(event, player.getWorld().getName(), outcome);
  }

  private static int room(Player player, ItemStack result) {
    var room = 0;
    for (var stack : Locations.slots(player.getInventory().getStorageContents())) {
      if (stack == null || stack.getType().isAir()) {
        room += result.getMaxStackSize();
      } else if (stack.isSimilar(result)) {
        room += Math.max(0, stack.getMaxStackSize() - stack.getAmount());
      }
    }
    return room;
  }
}
