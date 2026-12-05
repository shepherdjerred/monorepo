package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.shepherdjerred.thestorm.chat.app.OutgoingLine;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import io.papermc.paper.chat.ChatRenderer;
import java.util.function.Function;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/**
 * Renders a chat event as its channel's line. The line is rendered once, before the event is sent,
 * from the cleaned text: other plugins' edits to the message component are ignored, so nothing can
 * bypass escaping. It also carries the line so the monitor listener can publish it.
 */
final class ChannelRenderer implements ChatRenderer {

  private final OutgoingLine line;
  private final Function<Audience, Component> rendered;

  /**
   * @param line the line
   * @param rendered the line as each viewer sees it (a speaker's name may be coloured per viewer)
   */
  ChannelRenderer(OutgoingLine line, Function<Audience, Component> rendered) {
    this.line = line;
    this.rendered = rendered;
  }

  OutgoingLine line() {
    return line;
  }

  @Override
  public Component render(
      Player source, Component sourceDisplayName, Component message, Audience viewer) {
    return HouseStyle.channel(rendered.apply(viewer));
  }
}
