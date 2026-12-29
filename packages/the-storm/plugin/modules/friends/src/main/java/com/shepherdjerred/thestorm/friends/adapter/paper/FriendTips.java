package com.shepherdjerred.thestorm.friends.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.FriendDiscovery;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.friends.app.Cooperation;
import com.shepherdjerred.thestorm.friends.app.FriendService;
import com.shepherdjerred.thestorm.friends.app.Suggestion;
import com.shepherdjerred.thestorm.friends.domain.FriendProblem;
import com.shepherdjerred.thestorm.friends.domain.FriendsCopy;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Offers a review, never a request. Reserve the cooldown durably before showing the private tip.
 */
public final class FriendTips implements FriendDiscovery, Listener {
  private final FriendService service;
  private final ModuleContext context;
  private final Cooperation cooperation = new Cooperation();
  private final Set<UUID> newcomers = new HashSet<>();

  public FriendTips(FriendService service, ModuleContext context) {
    this.service = service;
    this.context = context;
  }

  @EventHandler
  public void joined(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (Humans.isHuman(player) && !player.hasPlayedBefore()) newcomers.add(player.getUniqueId());
  }

  @EventHandler
  public void quit(PlayerQuitEvent event) {
    var id = event.getPlayer().getUniqueId();
    cooperation.leave(id);
    newcomers.remove(id);
  }

  @Override
  public void teleportAccepted(UUID actor, UUID other) {
    record(actor, other, Cooperation.Signal.TELEPORT, false);
  }

  @Override
  public void shared(UUID actor, UUID other, boolean bulkTipShown) {
    record(actor, other, Cooperation.Signal.SHARE, bulkTipShown);
  }

  private void record(UUID actor, UUID other, Cooperation.Signal signal, boolean bulkTip) {
    var now = context.time().instant();
    if (service.ignored(actor, other) || !Cooperation.eligible(service.book(), actor, other, now))
      return;
    if (!cooperation.record(
            new Cooperation.Pair(actor, other), now, signal, newcomers.contains(actor))
        || bulkTip) return;
    var server = context.plugin().getServer();
    var player = server.getPlayer(actor);
    var target = server.getPlayer(other);
    if (player == null
        || target == null
        || !Humans.isHuman(target)
        || !PlayerVisibility.visibleTo(player, target)) return;
    var result = service.remember(new Suggestion(actor, other, now, false));
    if (result instanceof Result.Ok<CompletableFuture<Void>, FriendProblem>(var saved)) {
      var _ =
          saved.whenCompleteAsync(
              (ok, error) -> {
                if (error != null) {
                  context.logger().error("Could not save friend suggestion", error);
                } else if (player.isOnline()
                    && target.isOnline()
                    && PlayerVisibility.visibleTo(player, target)
                    && !service.ignored(actor, other)) {
                  offer(player, target.getName());
                }
              },
              context.scheduler().mainThread());
    }
  }

  private static void offer(Player player, String name) {
    FriendText.info(player, FriendsCopy.suggestOffer(name));
    player.sendMessage(
        Component.text(FriendsCopy.suggestReview())
            .clickEvent(ClickEvent.runCommand("/friend add " + name))
            .appendSpace()
            .append(
                Component.text(FriendsCopy.suggestDismiss())
                    .clickEvent(ClickEvent.runCommand("/friend dismiss " + name))));
    FriendText.info(player, FriendsCopy.suggestCommands(name));
  }
}
