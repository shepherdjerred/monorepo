package com.shepherdjerred.thestorm.qol.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.qol.domain.LiveMapUrl;
import java.nio.file.Path;
import java.util.Objects;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class LiveMapCommandsTest {

  @TempDir Path tempDir;

  @Test
  void buildsFollowUrlWithUrlEncodedPlayerNames() {
    assertThat(LiveMapUrl.followUrl("Jerred"))
        .isEqualTo("https://bluemap.ts-mc.net/?follow=Jerred");
    assertThat(LiveMapUrl.followUrl(".Bedrock Player"))
        .isEqualTo("https://bluemap.ts-mc.net/?follow=.Bedrock%20Player");
    assertThat(LiveMapUrl.followUrl("A&B=C"))
        .isEqualTo("https://bluemap.ts-mc.net/?follow=A%26B%3DC");
  }

  @Test
  void livemapAndMapAliasSendClickableFollowLinkToPlayersAndBaseUrlToConsole() {
    try (var harness = QolHarness.start(tempDir)) {
      var player = harness.playerAt("Jerred", 0, 0);
      QolHarness.messages(player);

      assertThat(harness.server.dispatchCommand(player, "livemap")).isTrue();
      var fromPrimary = Objects.requireNonNull(player.nextComponentMessage());
      assertThat(findOpenUrl(fromPrimary)).isEqualTo("https://bluemap.ts-mc.net/?follow=Jerred");
      assertThat(PlainTextComponentSerializer.plainText().serialize(fromPrimary))
          .contains("[LiveMap]:")
          .contains("https://bluemap.ts-mc.net/?follow=Jerred");

      assertThat(harness.server.dispatchCommand(player, "map")).isTrue();
      var fromAlias = Objects.requireNonNull(player.nextComponentMessage());
      assertThat(findOpenUrl(fromAlias)).isEqualTo("https://bluemap.ts-mc.net/?follow=Jerred");

      var console = harness.server.getConsoleSender();
      assertThat(harness.server.dispatchCommand(console, "livemap")).isTrue();
      assertThat(
              PlainTextComponentSerializer.plainText().serialize(LiveMapCommands.consoleMessage()))
          .contains("https://bluemap.ts-mc.net/");
    }
  }

  private static String findOpenUrl(Component component) {
    var click = component.clickEvent();
    if (click != null && click.action().equals(ClickEvent.Action.OPEN_URL)) {
      return ((ClickEvent.Payload.Text) click.payload()).value();
    }
    for (var child : component.children()) {
      var found = findOpenUrl(child);
      if (!found.isEmpty()) {
        return found;
      }
    }
    return "";
  }
}
