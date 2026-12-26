package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;

/** Lock messages that name the command to use next, as something the player can click. */
final class LockHints {

  private static final String REDSTONE_ON = "/lock redstone on";
  private static final String SHARE_OFF = "/lock share off";

  private LockHints() {}

  /** {@code machine}'s lock stopped redstone at {@code spot}, and how its owner allows it. */
  static Component redstoneBlocked(String machine, String spot) {
    return Notices.error(Notices.LOCKS, TownsCopy.lockRedstoneStopped(machine, spot))
        .append(command(REDSTONE_ON, TownsCopy.lockRedstoneStoppedHover()))
        .append(Component.text(TownsCopy.lockRedstoneStoppedRisk(), NamedTextColor.RED));
  }

  /** Town and camp mates can open a new or shared lock, and how its owner stops that. */
  static Component sharedWithTown() {
    return Component.text(TownsCopy.lockTownHint(), NamedTextColor.GRAY)
        .append(command(SHARE_OFF, TownsCopy.lockTownHintHover()))
        .append(Component.text(TownsCopy.lockTownHintEnd(), NamedTextColor.GRAY));
  }

  /** {@code text} as a command that runs when clicked. */
  static Component command(String text, String hover) {
    return Component.text(text, NamedTextColor.AQUA, TextDecoration.UNDERLINED)
        .clickEvent(ClickEvent.runCommand(text))
        .hoverEvent(HoverEvent.showText(Component.text(hover)));
  }
}
