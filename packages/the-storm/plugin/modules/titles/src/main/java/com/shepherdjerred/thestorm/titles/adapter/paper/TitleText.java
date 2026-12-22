package com.shepherdjerred.thestorm.titles.adapter.paper;

import com.shepherdjerred.thestorm.titles.domain.CustomTitleText;
import com.shepherdjerred.thestorm.titles.domain.TitleDefinition;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import com.shepherdjerred.thestorm.titles.domain.TitlesCopy;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.minimessage.MiniMessage;

/** Title names, unlock dates, and the chat prefix with its hover card. */
final class TitleText {

  private static final MiniMessage MINI = MiniMessage.miniMessage();
  private static final MiniMessage CLOSED = MiniMessage.builder().strict(true).build();

  private final DateTimeFormatter dates;

  TitleText(ZoneId zone) {
    this.dates =
        DateTimeFormatter.ofPattern(TitlesCopy.earnedDatePattern(), Locale.US).withZone(zone);
  }

  /** {@code definition}'s name in its own style. */
  Component styled(TitleDefinition definition) {
    return MINI.deserialize(definition.miniMessage());
  }

  /**
   * {@code definition}'s name, or the player's own {@code custom} wording as plain text in the
   * title's fixed style. The wording is a text component, never parsed as MiniMessage, so a
   * serializer escapes any tag-like text it holds.
   */
  Component styled(TitleDefinition definition, Optional<CustomTitleText> custom) {
    if (custom.isEmpty()) {
      return styled(definition);
    }
    return Component.text(custom.orElseThrow().value(), styled(definition).compact().style());
  }

  /** An exact earn date, or "Date unknown" when we only know the title was already held. */
  Component earned(TitleUnlock unlock) {
    var label =
        unlock.backfilled()
            ? TitlesCopy.earnedUnknown()
            : TitlesCopy.earnedOn(dates.format(unlock.unlockedAt()));
    return Component.text(label, NamedTextColor.DARK_AQUA);
  }

  /** The hover card: the styled title, how it is earned, and when this player earned it. */
  Component hover(
      TitleDefinition definition, Optional<CustomTitleText> custom, Optional<TitleUnlock> unlock) {
    // The lines are siblings of the title, not its children: MiniMessage serializes a gradient
    // title as its own tag and drops anything appended to it.
    var card =
        Component.empty()
            .append(styled(definition, custom))
            .append(Component.newline())
            .append(Component.text(definition.meta().requirementHint(), NamedTextColor.GRAY));
    if (unlock.isPresent()) {
      card = card.append(Component.newline()).append(earned(unlock.orElseThrow()));
    }
    return card;
  }

  /**
   * The chat prefix as trusted MiniMessage: the styled title, with its hover card. The strict
   * serializer closes every tag it opens; the lenient one leaves them open, which would carry the
   * title's colour and hover onto the player's name and message.
   */
  String prefix(
      TitleDefinition definition, Optional<CustomTitleText> custom, Optional<TitleUnlock> unlock) {
    return CLOSED.serialize(
        Component.empty()
            .append(styled(definition, custom))
            .hoverEvent(HoverEvent.showText(hover(definition, custom, unlock))));
  }
}
