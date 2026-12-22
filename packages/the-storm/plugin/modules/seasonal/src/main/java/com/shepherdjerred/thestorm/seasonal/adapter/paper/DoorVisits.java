package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.DoorRules;
import com.shepherdjerred.thestorm.seasonal.domain.DoorSchedule;
import com.shepherdjerred.thestorm.seasonal.domain.Outcome;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalCopy;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.data.Bisected;
import org.bukkit.block.data.type.Door;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.jspecify.annotations.Nullable;

/**
 * Main-world spawn doors: opening an authored door during its event records the visit and grants
 * one weighted outcome, once per door per day (daily) or once per event after it unlocks (advent).
 */
final class DoorVisits implements Listener {

  private final SeasonalRuntime runtime;
  private final Deliveries deliveries;
  private final @Nullable DoorDisplays displays;
  private final Set<String> inFlight = new HashSet<>();

  DoorVisits(SeasonalRuntime runtime, Deliveries deliveries, @Nullable DoorDisplays displays) {
    this.runtime = runtime;
    this.deliveries = deliveries;
    this.displays = displays;
  }

  DoorVisits(SeasonalRuntime runtime, Deliveries deliveries) {
    this(runtime, deliveries, null);
  }

  /** Fails at enable when content names a door material the server does not know. */
  static void validate(List<Activity.Doors> doors) {
    for (var activity : doors) {
      for (var door : activity.doors()) {
        var material = Material.getMaterial(door.material());
        if (material == null || !material.isBlock()) {
          throw new IllegalArgumentException("invalid seasonal door material: " + door.material());
        }
      }
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onDoor(PlayerInteractEvent interaction) {
    if (interaction.getHand() != EquipmentSlot.HAND
        || interaction.getAction() != Action.RIGHT_CLICK_BLOCK) {
      return;
    }
    var block = interaction.getClickedBlock();
    if (block == null || !(block.getBlockData() instanceof Door door)) {
      return;
    }
    var player = interaction.getPlayer();
    if (!runtime.eligible(player)
        || !player.getWorld().getName().equals(runtime.config().mainWorld())) {
      return;
    }
    var lower = door.getHalf() == Bisected.Half.TOP ? block.getRelative(0, -1, 0) : block;
    for (var active : runtime.active(Activity.Doors.class)) {
      var index = authoredDoor(lower, active.activity());
      if (index >= 0) {
        visit(player, active, index);
      }
    }
  }

  /** The index of {@code door} among the activity's doors, or -1. */
  private static int authoredDoor(Block door, Activity.Doors activity) {
    var spawn = door.getWorld().getSpawnLocation();
    long dx = (long) door.getX() - spawn.getBlockX();
    long dy = (long) door.getY() - spawn.getBlockY();
    long dz = (long) door.getZ() - spawn.getBlockZ();
    var doors = activity.doors();
    for (var index = 0; index < doors.size(); index++) {
      var expected = doors.get(index);
      if (expected.east() == dx
          && expected.up() == dy
          && expected.south() == dz
          && door.getType().name().equals(expected.material())) {
        return index;
      }
    }
    return -1;
  }

  private void visit(Player player, SeasonalRuntime.Active<Activity.Doors> active, int door) {
    var activity = active.activity();
    var schedule = activity.schedule();
    var occurrence = active.running().occurrence();
    var today = runtime.today();
    if (!DoorRules.unlocked(schedule, occurrence, door, today)) {
      SeasonalText.info(
          player,
          active.title(),
          SeasonalCopy.doorLocked(SeasonalText.day(DoorRules.opensOn(schedule, occurrence, door))));
      return;
    }
    var key = player.getUniqueId() + "/" + active.ref() + "/" + door;
    if (!inFlight.add(key)) {
      return;
    }
    var period = DoorRules.period(schedule, today);
    var outcome = DoorRules.draw(activity.outcomes(), runtime.random());
    var visit =
        new SeasonalStore.DoorVisit(
            active.ref(),
            player.getUniqueId(),
            schedule,
            door,
            period,
            List.of(outcome.reward()),
            runtime.time().instant());
    var _ =
        runtime
            .store()
            .visitDoor(visit)
            .whenCompleteAsync(
                (status, failure) -> {
                  inFlight.remove(key);
                  if (failure != null) {
                    runtime.logger().error("Seasonal door visit could not be saved", failure);
                    return;
                  }
                  if (player.isOnline()) {
                    answer(
                        player,
                        new DoorAnswer(active, new DoorTarget(door, period), outcome, status));
                  }
                },
                runtime.scheduler().mainThread());
  }

  private record DoorTarget(int door, String period) {}

  private record DoorAnswer(
      SeasonalRuntime.Active<Activity.Doors> active,
      DoorTarget target,
      Outcome outcome,
      DoorRules.Status status) {}

  private void answer(Player player, DoorAnswer reply) {
    var active = reply.active();
    var title = active.title();
    var schedule = active.activity().schedule();
    switch (reply.status()) {
      case ALREADY_VISITED ->
          SeasonalText.info(
              player,
              title,
              schedule instanceof DoorSchedule.Advent
                  ? SeasonalCopy.doorAlreadyOpened()
                  : SeasonalCopy.doorAlreadyVisited());
      case DAILY_LIMIT -> SeasonalText.info(player, title, SeasonalCopy.doorDailyLimit());
      case GRANTED -> {
        if (displays != null) {
          displays.markOpened(player, active.ref(), reply.target().period(), reply.target().door());
        }
        runtime
            .analytics()
            .game(
                player.getUniqueId(),
                ProductAnalytics.GameEvent.SEASONAL_DOOR_OPENED,
                Map.of(
                    "event",
                    active.ref().eventId(),
                    "activity",
                    active.activity().id(),
                    "door",
                    reply.target().door() + 1,
                    "kind",
                    reply.outcome().kind().name().toLowerCase(Locale.ROOT)));
        player.sendMessage(
            Component.text(
                reply.outcome().kind() == Outcome.Kind.TRICK
                    ? SeasonalCopy.doorTrick(title)
                    : SeasonalCopy.doorTreat(title),
                NamedTextColor.GOLD));
        deliveries.deliver(player);
      }
    }
  }
}
