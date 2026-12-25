package com.shepherdjerred.thestorm.economy.app;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.economy.domain.EconomyCopy;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.TextDecoration;

/**
 * The one line on how to earn crystals, shown after something costs more than a player has and with
 * {@code /balance}. A player sees it at most once in each {@link #COOLDOWN}, whichever module asks.
 * Obtain it with {@code context.services().require(EarningTips.class)}. Main thread only.
 */
public final class EarningTips {

  /** How long a player hears nothing more about earning crystals. */
  public static final Duration COOLDOWN = Duration.ofMinutes(10);

  private static final String QUESTS = "/quests";
  private static final String GUIDE = "https://docs.ts-mc.net/trading/crystals/";

  private final InstantSource time;
  private final Map<UUID, Instant> shown = new HashMap<>();

  public EarningTips(InstantSource time) {
    this.time = time;
  }

  /** Tells {@code player}, reached through {@code audience}, unless they were told recently. */
  public void offer(Audience audience, UUID player) {
    var now = time.instant();
    shown.values().removeIf(at -> !now.isBefore(at.plus(COOLDOWN)));
    if (shown.putIfAbsent(player, now) == null) {
      audience.sendMessage(message());
    }
  }

  private static Component message() {
    return HouseStyle.info(
        EconomyCopy.label(),
        Component.text(EconomyCopy.earnTip())
            .append(link(QUESTS, ClickEvent.runCommand(QUESTS), EconomyCopy.earnQuestsHover()))
            .append(Component.text(EconomyCopy.earnSeparator()))
            .append(
                link(
                    EconomyCopy.earnGuide(),
                    ClickEvent.openUrl(GUIDE),
                    EconomyCopy.earnGuideHover())));
  }

  private static Component link(String shown, ClickEvent<?> click, String hover) {
    return Component.text(shown, HouseStyle.BRAND, TextDecoration.UNDERLINED)
        .clickEvent(click)
        .hoverEvent(HoverEvent.showText(Component.text(hover)));
  }
}
