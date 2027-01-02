package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotKeeper.Outcome;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;

/** Racers who quit, die or were racing when the server stopped get their belongings back. */
final class RaceExits implements Listener {

  private final Races races;
  private final Scheduler scheduler;

  RaceExits(Races races, Scheduler scheduler) {
    this.races = races;
    this.scheduler = scheduler;
  }

  /** Reads back what a crash left behind. */
  void load(Iterable<? extends Player> online) {
    var keeper = races.keeper();
    keeper.load(() -> {
      for (var player : online) {
        if (races.racer(player.getUniqueId()).isEmpty()) {
          recover(player, keeper.joinedFromDisk(player.getUniqueId()));
        }
      }
    });
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (Humans.isHuman(player)) {
      LoanedGlider.sweep(player.getInventory());
      recover(player, true);
    }
  }

  /** First, so that what the server saves is the player outside the race. */
  @EventHandler(priority = EventPriority.LOWEST)
  void onQuit(PlayerQuitEvent event) {
    races
        .racer(event.getPlayer().getUniqueId())
        .ifPresent(racer -> races.end(racer, SkyplayCopy.raceLeft()));
  }

  /** A racer cannot be hurt, but a command can still kill them. Nothing drops. */
  @EventHandler(priority = EventPriority.LOWEST)
  void onDeath(PlayerDeathEvent event) {
    races
        .racer(event.getPlayer().getUniqueId())
        .ifPresent(racer -> {
          event.getDrops().clear();
          event.setDroppedExp(0);
          event.setShouldDropExperience(false);
          event.setKeepInventory(false);
          races.end(racer, SkyplayCopy.raceLeft());
        });
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onRespawn(PlayerRespawnEvent event) {
    var player = event.getPlayer();
    if (races.keeper().waitsForRespawn(player.getUniqueId())) {
      scheduler.runOnMainThread(() -> {
        if (races.keeper().respawned(player.getUniqueId())) {
          recover(player, false);
        }
      });
    }
  }

  private void recover(Player player, boolean fromDisk) {
    if (races.keeper().recover(player, fromDisk) == Outcome.RESTORED) {
      player.sendMessage(
          HouseStyle.success(SkyplayCopy.raceLabel(), Component.text(SkyplayCopy.raceReturned())));
    }
  }
}
