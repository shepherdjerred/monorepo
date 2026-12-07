package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;

/**
 * Presents the Storm tab list, first-join announcement, join MOTD, and native advancement
 * announcements.
 */
public final class PlayerPresentation implements Listener {

  private final Component header;
  private final Component footer;
  private final List<Component> joinMotd;
  private final String firstJoinMessage;

  public PlayerPresentation(
      Component header, Component footer, List<Component> joinMotd, String firstJoinMessage) {
    this.header = header;
    this.footer = footer;
    this.joinMotd = List.copyOf(joinMotd);
    this.firstJoinMessage = firstJoinMessage;
    MiniText.parse(firstJoinMessage, "firstJoinMessage", Placeholder.unparsed("player", "Player"));
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(player)) return;
    if (!player.hasPlayedBefore() && event.joinMessage() != null) {
      event.joinMessage(
          Component.empty()
              .append(
                  MiniText.render(
                      firstJoinMessage, Placeholder.unparsed("player", player.getName()))));
    }
    player.sendPlayerListHeaderAndFooter(header, footer);
    joinMotd.forEach(player::sendMessage);
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  public void onAdvancement(PlayerAdvancementDoneEvent event) {
    var nativeMessage = event.message();
    if (nativeMessage != null)
      event.message(HouseStyle.announcement("Advancements", nativeMessage));
  }
}
