package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import java.util.List;
import net.kyori.adventure.text.Component;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;

/** Presents the Storm tab list, join MOTD, and native advancement announcements. */
public final class PlayerPresentation implements Listener {

  private final Component header;
  private final Component footer;
  private final List<Component> joinMotd;

  public PlayerPresentation(Component header, Component footer, List<Component> joinMotd) {
    this.header = header;
    this.footer = footer;
    this.joinMotd = List.copyOf(joinMotd);
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(player)) return;
    player.sendPlayerListHeaderAndFooter(header, footer);
    joinMotd.forEach(player::sendMessage);
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  public void onAdvancement(PlayerAdvancementDoneEvent event) {
    var nativeMessage = event.message();
    if (nativeMessage != null)
      event.message(HouseStyle.announcement(MessagesCopy.labelAdvancements(), nativeMessage));
  }
}
