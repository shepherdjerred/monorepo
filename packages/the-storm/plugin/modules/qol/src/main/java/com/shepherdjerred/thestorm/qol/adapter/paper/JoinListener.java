package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.essentials.app.NewcomerPlacements;
import com.shepherdjerred.thestorm.qol.app.QolStore;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/** Gives new players their compass and shows their welcome after arrival. */
final class JoinListener implements Listener {

  private final QolStore store;
  private final ArrivalDialog dialog;
  private final ModuleContext context;
  private final StarterCompass compass;
  private final NewcomerPlacements placements;

  JoinListener(
      QolStore store, ArrivalDialog dialog, ModuleContext context, StarterCompass compass) {
    this.store = store;
    this.dialog = dialog;
    this.context = context;
    this.compass = compass;
    this.placements = context.services().require(NewcomerPlacements.class);
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    var player = event.getPlayer();
    var _ =
        store
            .ensure(player.getUniqueId(), context.time().instant())
            .whenCompleteAsync(
                (ensured, failure) -> {
                  if (failure != null) {
                    context.logger().error("Could not remember {}", player.getName(), failure);
                    return;
                  }
                  if (!player.isOnline()) return;
                  var profile = ensured.profile();
                  compass.loaded(
                      player, profile.starterRtpCharges(), profile.starterCompassStowed());
                  if (ensured.created() && !player.hasPlayedBefore() && compass.pending(player)) {
                    placements.whenReady(player, dialog::showWelcome);
                  }
                },
                context.scheduler().mainThread());
  }
}
