package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.domain.SndbotsCopy;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;

/** Player-visible bot chat presentation. */
final class BotChatPresentation {
  private BotChatPresentation() {}

  static Component typingIndicator() {
    return Component.text(SndbotsCopy.chatTypingIndicator(), NamedTextColor.GRAY);
  }
}
