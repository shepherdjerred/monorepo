package com.shepherdjerred.thestorm.discord.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

final class LinkCommandsTest {

  private static final String INVITE = "https://discord.gg/JWwcwpfHhq";

  @Test
  void usageMessageIncludesClickableInviteAndLinkingInstructions() {
    var message = LinkCommands.usageMessage(INVITE);
    var plain = PlainTextComponentSerializer.plainText().serialize(message);

    assertThat(plain)
        .contains("Join The Storm on Discord: " + INVITE)
        .contains("/discord link <code>")
        .contains("/discord unlink")
        .contains("/discord dms <on|off>");
    assertThat(firstOpenUrl(message)).contains(INVITE);
  }

  @Test
  void linkFirstMessageIncludesClickableInvite() {
    var message = LinkCommands.linkFirstMessage(INVITE);
    var plain = PlainTextComponentSerializer.plainText().serialize(message);

    assertThat(plain).contains(INVITE).contains("/link");
    assertThat(firstOpenUrl(message)).contains(INVITE);
  }

  private static Optional<String> firstOpenUrl(Component component) {
    var click = component.clickEvent();
    if (click != null
        && click.action().equals(ClickEvent.Action.OPEN_URL)
        && click.payload() instanceof ClickEvent.Payload.Text text) {
      return Optional.of(text.value());
    }
    for (var child : component.children()) {
      var found = firstOpenUrl(child);
      if (found.isPresent()) {
        return found;
      }
    }
    return Optional.empty();
  }
}
