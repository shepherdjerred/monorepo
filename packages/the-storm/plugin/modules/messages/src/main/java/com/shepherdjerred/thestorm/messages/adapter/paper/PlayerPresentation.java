package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import net.kyori.adventure.text.Component;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;

/** Presents the Storm tab list and native advancement announcements. */
public final class PlayerPresentation implements Listener {

  private final Component header;
  private final Component footer;

  public PlayerPresentation(Component header, Component footer) {
    this.header = header;
    this.footer = footer;
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    event.getPlayer().sendPlayerListHeaderAndFooter(header, footer);
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  public void onAdvancement(PlayerAdvancementDoneEvent event) {
    var nativeMessage = event.message();
    if (nativeMessage != null)
      event.message(HouseStyle.announcement("Advancements", nativeMessage));
  }
}
