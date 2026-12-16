package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import java.util.List;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import org.bukkit.entity.Player;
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

  public record Tab(Component header, Component footer) {
    public void show(Player player, Optional<SeasonalPresence.Lines> seasonal) {
      var shownFooter =
          seasonal
              .map(lines -> footer.append(Component.newline()).append(lines.tab()))
              .orElse(footer);
      player.sendPlayerListHeaderAndFooter(header, shownFooter);
    }
  }

  private final Tab tab;
  private final List<Component> joinMotd;
  private final String firstJoinMessage;
  private final SeasonalPresence presence;

  public PlayerPresentation(
      Tab tab, List<Component> joinMotd, String firstJoinMessage, SeasonalPresence presence) {
    this.tab = tab;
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
    var seasonal = presence.current();
    tab.show(player, seasonal);
    joinMotd.forEach(player::sendMessage);
    seasonal.map(SeasonalPresence.Lines::joinBanner).ifPresent(player::sendMessage);
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  public void onAdvancement(PlayerAdvancementDoneEvent event) {
    var nativeMessage = event.message();
    if (nativeMessage != null)
      event.message(HouseStyle.announcement(MessagesCopy.labelAdvancements(), nativeMessage));
  }
}
