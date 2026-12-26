package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/**
 * The general tab list's header and footer. Every caller shows the same content, so the frame never
 * alternates between layouts. Player rows keep their plain names.
 */
public record TabFrame(Component header, Component footer) {

  /** Shows the frame, with the players {@code viewer} can see counted and the active season. */
  public void show(Player viewer, Optional<SeasonalPresence.Lines> seasonal) {
    var server = viewer.getServer();
    var count =
        server.getOnlinePlayers().stream()
            .filter(Humans::isHuman)
            .filter(player -> PlayerVisibility.visibleTo(viewer, player) && viewer.canSee(player))
            .count();
    var online =
        Component.text(
            MessagesCopy.clientOnline(count, server.getMaxPlayers()), NamedTextColor.GRAY);
    var shownHeader = line(header, online);
    var shownFooter = seasonal.map(lines -> line(footer, lines.tab())).orElse(footer);
    if (!shownHeader.equals(viewer.playerListHeader())
        || !shownFooter.equals(viewer.playerListFooter())) {
      viewer.sendPlayerListHeaderAndFooter(shownHeader, shownFooter);
    }
  }

  private static Component line(Component base, Component line) {
    return base.append(Component.newline()).append(line);
  }
}
