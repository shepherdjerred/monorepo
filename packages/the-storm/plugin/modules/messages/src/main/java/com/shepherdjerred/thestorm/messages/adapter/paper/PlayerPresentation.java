package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.event.player.PlayerJoinEvent;

/** Presents the first-join announcement, join MOTD, and native advancement announcements. */
public final class PlayerPresentation implements Listener {

  private final List<Component> joinMotd;
  private final String firstJoinMessage;
  private final SeasonalPresence presence;

  public PlayerPresentation(
      List<Component> joinMotd, String firstJoinMessage, SeasonalPresence presence) {
    this.joinMotd = List.copyOf(joinMotd);
    this.firstJoinMessage = firstJoinMessage;
    this.presence = presence;
    MiniText.parse(firstJoinMessage, "firstJoinMessage", Placeholder.unparsed("player", "Player"));
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) return;
    if (!player.hasPlayedBefore() && event.joinMessage() != null) {
      event.joinMessage(
          Component.empty()
              .append(
                  MiniText.render(
                      firstJoinMessage, Placeholder.unparsed("player", player.getName()))));
    }
    joinMotd.forEach(player::sendMessage);
    presence.current().map(SeasonalPresence.Lines::joinBanner).ifPresent(player::sendMessage);
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  public void onAdvancement(PlayerAdvancementDoneEvent event) {
    var nativeMessage = event.message();
    if (nativeMessage != null)
      event.message(HouseStyle.announcement(MessagesCopy.labelAdvancements(), nativeMessage));
  }
}
