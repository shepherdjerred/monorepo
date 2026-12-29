package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.messages.app.SeasonalPresence;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/**
 * The general tab list's header and footer. Every caller shows the same content, so the frame never
 * alternates between layouts. Player rows keep their plain names.
 *
 * @param header the first lines
 * @param footer the last lines
 * @param inGame whether a player's match draws its own frame for them; theirs is left alone
 */
public record TabFrame(Component header, Component footer, Predicate<UUID> inGame) {

  /** Shows the frame, with the players {@code viewer} can see counted and the active season. */
  public void show(Player viewer, Optional<SeasonalPresence.Lines> seasonal) {
    show(viewer, seasonal, Optional.empty());
  }

  /**
   * Shows the frame with optional seasonal or fresh-update footer copy. Seasonal copy takes
   * precedence over a fresh update teaser so the footer stays compact.
   */
  public void show(
      Player viewer, Optional<SeasonalPresence.Lines> seasonal, Optional<Component> updateLine) {
    if (inGame.test(viewer.getUniqueId())) return;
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
    var extraFooter = seasonal.map(SeasonalPresence.Lines::tab).or(() -> updateLine);
    var shownFooter = extraFooter.map(extra -> line(footer, extra)).orElse(footer);
    if (!shownHeader.equals(viewer.playerListHeader())
        || !shownFooter.equals(viewer.playerListFooter())) {
      viewer.sendPlayerListHeaderAndFooter(shownHeader, shownFooter);
    }
  }

  private static Component line(Component base, Component line) {
    return base.append(Component.newline()).append(line);
  }
}
