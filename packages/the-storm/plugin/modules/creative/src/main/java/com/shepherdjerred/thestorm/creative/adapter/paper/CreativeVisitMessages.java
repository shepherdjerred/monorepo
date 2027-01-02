package com.shepherdjerred.thestorm.creative.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.creative.app.BodySwap;
import com.shepherdjerred.thestorm.creative.domain.CreativeCopy;
import java.time.Duration;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.entity.Player;

/** Presents the visit outcome and gives returning visitors their exit control. */
final class CreativeVisitMessages {
  private static final String LABEL = CreativeCopy.label();
  private static final String WELCOME = CreativeCopy.sessionEntered();

  private CreativeVisitMessages() {}

  /** Says how to get back out, and hands out the exit item if the player has none. */
  static void welcome(Player player) {
    success(player, WELCOME);
    player.showTitle(
        Title.title(
            Component.text(LABEL, HouseStyle.BRAND),
            Component.text(CreativeCopy.sessionTitleSubtitle(), NamedTextColor.GRAY),
            Title.Times.times(
                Duration.ofMillis(250), Duration.ofSeconds(3), Duration.ofMillis(500))));
    CreativeExitItem.give(player);
  }

  static String refusal(BodySwap.Verdict verdict) {
    return switch (verdict) {
      case ALREADY -> CreativeCopy.sessionRefusalAlready();
      case RESTORE_FIRST -> CreativeCopy.sessionRefusalRestoreFirst();
      case BUSY -> CreativeCopy.sessionRefusalBusy();
      case IN_ARENA -> CreativeCopy.sessionRefusalInArena();
      case SEALED -> CreativeCopy.sessionRefusalSealed();
      case OPEN_AT_SPAWN -> throw new IllegalStateException("not a refusal: " + verdict);
    };
  }

  static void error(Player player, String text) {
    player.sendMessage(HouseStyle.error(LABEL, Component.text(text)));
  }

  static void success(Player player, String text) {
    player.sendMessage(HouseStyle.success(LABEL, Component.text(text)));
  }
}
