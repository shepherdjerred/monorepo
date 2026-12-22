package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.titles.domain.TitleDefinition;
import com.shepherdjerred.thestorm.titles.domain.TitlesCopy;
import java.time.Duration;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Sound;
import org.bukkit.entity.Player;

/**
 * Tells a player, and only that player, about titles they just earned: an on-screen title, a sound,
 * and one chat line per title with an {@code [Equip]} button.
 */
final class UnlockNotices {

  private static final Title.Times TIMES =
      Title.Times.times(Duration.ofMillis(300), Duration.ofSeconds(3), Duration.ofMillis(700));
  private static final int NAMED_ON_SCREEN = 3;

  private final TitleText text;

  UnlockNotices(TitleText text) {
    this.text = text;
  }

  /** Announces {@code titles}, which must not be empty. */
  void announce(Player player, List<TitleDefinition> titles) {
    player.showTitle(screen(titles));
    player.playSound(player, Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.8f, 1.3f);
    for (var definition : titles) {
      player.sendMessage(chatLine(definition));
    }
  }

  /** "Title unlocked" over the title, or "N titles unlocked" over the first few. */
  Title screen(List<TitleDefinition> titles) {
    if (titles.isEmpty()) {
      throw new IllegalArgumentException("no titles to announce");
    }
    var heading =
        titles.size() == 1
            ? Component.text(TitlesCopy.noticeSingleHeading(), NamedTextColor.GOLD)
            : Component.text(TitlesCopy.noticeMultipleHeading(titles.size()), NamedTextColor.GOLD);
    var names = Component.empty();
    int shown = Math.min(NAMED_ON_SCREEN, titles.size());
    for (int i = 0; i < shown; i++) {
      if (i > 0) {
        names = names.append(Component.text(TitlesCopy.noticeSeparator(), NamedTextColor.GRAY));
      }
      names = names.append(text.styled(titles.get(i)));
    }
    if (titles.size() > shown) {
      names =
          names.append(
              Component.text(
                  TitlesCopy.noticeOverflow(titles.size() - shown), NamedTextColor.GRAY));
    }
    return Title.title(heading, names, TIMES);
  }

  private Component chatLine(TitleDefinition definition) {
    var equip =
        Component.text(TitlesCopy.commandEquipButton(), NamedTextColor.GOLD)
            .clickEvent(ClickEvent.runCommand("/title set " + definition.id()))
            .hoverEvent(
                HoverEvent.showText(
                    Component.text(TitlesCopy.commandEquipHover(definition.displayName()))));
    return HouseStyle.success(
        TitlesCopy.label(),
        Component.text(TitlesCopy.commandUnlockedTitle())
            .append(text.styled(definition))
            .append(Component.text(TitlesCopy.commandListSpace()))
            .append(equip));
  }
}
