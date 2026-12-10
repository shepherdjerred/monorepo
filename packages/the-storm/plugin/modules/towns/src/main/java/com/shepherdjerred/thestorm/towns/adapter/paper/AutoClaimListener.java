package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.claiming.AutoClaim;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Claims a chunk bordering a player's camp or town once they have placed enough solid blocks in it.
 * The counts are in memory, per player and for one chunk at a time. Players without a holding are
 * left to {@link CampLife}, which starts camps.
 */
final class AutoClaimListener implements Listener {

  private final TownService towns;
  private final TownsState state;
  private final AutoClaim rule;
  private final SealedWorlds sealed;
  private final Set<String> worlds;
  private final Scheduler scheduler;
  private final Map<UUID, Site> sites = new HashMap<>();
  private final Map<UUID, ChunkPos> refused = new HashMap<>();

  record Parts(
      TownService towns,
      TownsState state,
      AutoClaim rule,
      SealedWorlds sealed,
      Set<String> worlds,
      Scheduler scheduler) {}

  AutoClaimListener(Parts parts) {
    this.towns = parts.towns();
    this.state = parts.state();
    this.rule = parts.rule();
    this.sealed = parts.sealed();
    this.worlds = Set.copyOf(parts.worlds());
    this.scheduler = parts.scheduler();
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player) || !event.getBlockPlaced().getType().isSolid()) {
      return;
    }
    var holding = state.townOf(player.getUniqueId());
    var block = event.getBlockPlaced();
    if (holding.isEmpty()
        || sealed.isSealed(block.getWorld())
        || !worlds.contains(block.getWorld().getName())) {
      return;
    }
    var chunk = ChunkPos.ofBlock(block.getWorld().getName(), block.getX(), block.getZ());
    if (chunk.equals(refused.get(player.getUniqueId()))) {
      return;
    }
    var site = sites.get(player.getUniqueId());
    if (site == null || !site.chunk.equals(chunk)) {
      site = new Site(chunk);
      sites.put(player.getUniqueId(), site);
    }
    site.placed++;
    if (site.claiming || !rule.shouldClaim(holding.get(), chunk, site.placed, state)) {
      return;
    }
    site.claiming = true;
    claim(player, holding.get(), chunk);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    sites.remove(event.getPlayer().getUniqueId());
    refused.remove(event.getPlayer().getUniqueId());
  }

  private void claim(Player player, Town holding, ChunkPos chunk) {
    var id = player.getUniqueId();
    switch (towns.claim(id, chunk)) {
      case Result.Ok<Change<Claim>, List<ClaimProblem>>(var change) -> {
        var _ =
            change
                .saved()
                .whenCompleteAsync(
                    (ok, failure) -> {
                      sites.remove(id);
                      if (failure != null || !player.isOnline()) {
                        return;
                      }
                      player.sendMessage(
                          Notices.success(
                              "Claimed this chunk for "
                                  + holding.name()
                                  + " as you built. /unclaim undoes it; /claim auto off turns this"
                                  + " off."));
                    },
                    scheduler.mainThread());
      }
      case Result.Err<Change<Claim>, List<ClaimProblem>>(var problems) -> {
        sites.remove(id);
        var problem = problems.getFirst();
        if (problem instanceof ClaimProblem.Busy) {
          return;
        }
        refused.put(id, chunk);
        if (!(problem instanceof ClaimProblem.CannotManageClaims)) {
          player.sendMessage(
              Notices.error(
                  "This chunk was not claimed automatically: "
                      + Explanations.explain(problem, this::townName)));
        }
      }
    }
  }

  private String townName(UUID townId) {
    return state
        .town(townId)
        .map(Town::name)
        .orElseThrow(() -> new IllegalStateException("no town " + townId + " holds a claim"));
  }

  private static final class Site {
    private final ChunkPos chunk;
    private int placed;
    private boolean claiming;

    private Site(ChunkPos chunk) {
      this.chunk = chunk;
    }
  }
}
