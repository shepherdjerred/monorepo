package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.claiming.AutoClaim;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.Duration;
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
import org.jspecify.annotations.Nullable;

/**
 * Claims a chunk bordering a player's camp or town once they have placed enough solid blocks in it.
 * The counts are in memory, per player and for one chunk at a time. Players without a holding are
 * left to {@link CampLife}, which starts camps.
 */
final class AutoClaimListener implements Listener {

  private static final Duration SHOW_AFTER_CLAIM = Duration.ofSeconds(10);

  private final TownService towns;
  private final TownsState state;
  private final AutoClaim rule;
  private final SealedWorlds sealed;
  private final Set<String> worlds;
  private final TownCommands.Services runtime;
  private final ClaimBorderView borders;
  private final Map<UUID, Site> sites = new HashMap<>();

  record Parts(
      TownService towns,
      TownsState state,
      AutoClaim rule,
      SealedWorlds sealed,
      Set<String> worlds,
      TownCommands.Services runtime,
      ClaimBorderView borders) {}

  AutoClaimListener(Parts parts) {
    this.towns = parts.towns();
    this.state = parts.state();
    this.rule = parts.rule();
    this.sealed = parts.sealed();
    this.worlds = Set.copyOf(parts.worlds());
    this.runtime = parts.runtime();
    this.borders = parts.borders();
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    var player = event.getPlayer();
    var block = event.getBlockPlaced();
    if (!Humans.isHuman(player) || !block.getType().isSolid()) {
      return;
    }
    var id = player.getUniqueId();
    var holding = state.townOf(id);
    if (holding.isEmpty()
        || sealed.isSealed(block.getWorld())
        || !worlds.contains(block.getWorld().getName())) {
      return;
    }
    var chunk = ChunkPos.ofBlock(block.getWorld().getName(), block.getX(), block.getZ());
    var site = sites.get(id);
    if (site == null || !site.chunk.equals(chunk)) {
      site = new Site(chunk);
      sites.put(id, site);
    }
    site.placed++;
    if (site.claiming || !rule.shouldClaim(holding.get(), chunk, site.placed, state)) {
      return;
    }
    claim(player, holding.get(), site);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    sites.remove(event.getPlayer().getUniqueId());
  }

  private void claim(Player player, Town holding, Site site) {
    var neighbor = towns.land().neighbor(player.getUniqueId(), site.chunk);
    if (neighbor.isPresent() && !neighbor.orElseThrow().blocked()) {
      site.claiming = true;
      player.sendMessage(Notices.info(TownsCopy.expansionAutoWarning()));
      return;
    }
    switch (towns.claim(player.getUniqueId(), site.chunk)) {
      case Result.Ok<Change<Claim>, List<ClaimProblem>>(var change) -> {
        site.claiming = true;
        var _ =
            change
                .saved()
                .whenCompleteAsync(
                    (ok, failure) -> finishClaim(player, holding, site, failure),
                    runtime.scheduler().mainThread());
      }
      case Result.Err<Change<Claim>, List<ClaimProblem>>(var problems) -> {
        var problem = problems.getFirst();
        if (problem instanceof ClaimProblem.Busy
            || problem instanceof ClaimProblem.CannotManageClaims
            || problem.equals(site.announcedRefusal)) {
          return;
        }
        site.announcedRefusal = problem;
        player.sendMessage(
            Notices.error(
                TownsCopy.claimAutoFailed(Explanations.explain(problem, this::townName))));
      }
    }
  }

  private void finishClaim(Player player, Town holding, Site site, @Nullable Throwable failure) {
    if (failure == null) {
      sites.remove(player.getUniqueId(), site);
    } else {
      site.claiming = false;
      runtime.logger().error("Saving an automatic claim failed", failure);
    }
    if (player.isOnline()) {
      player.sendMessage(
          failure == null
              ? Notices.success(TownsCopy.claimAutoClaimed(holding.name()))
              : Notices.error(TownsCopy.commonSaveFailed()));
      if (failure == null) {
        borders.show(player, SHOW_AFTER_CLAIM);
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
    private @Nullable ClaimProblem announcedRefusal;

    private Site(ChunkPos chunk) {
      this.chunk = chunk;
    }
  }
}
