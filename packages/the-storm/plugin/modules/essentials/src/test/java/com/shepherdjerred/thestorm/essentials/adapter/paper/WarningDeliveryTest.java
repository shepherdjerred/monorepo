package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.essentials.domain.moderation.Actor;
import com.shepherdjerred.thestorm.essentials.domain.moderation.PendingWarning;
import java.time.Instant;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

final class WarningDeliveryTest {

  static final Instant T0 = Instant.parse("2026-09-25T12:00:00Z");

  static PendingWarning warning(long id, String reason) {
    return new PendingWarning(id, Actor.CONSOLE, reason, T0);
  }

  static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  @Test
  void oneWarningShowsItsReasonUnderTheTitle() {
    var title = WarningDelivery.title(List.of(warning(1, "spamming caps")));

    assertThat(plain(title.title())).isEqualTo("Staff warning");
    assertThat(plain(title.subtitle())).isEqualTo("spamming caps");
  }

  @Test
  void aLongReasonIsShortenedToFitTheScreen() {
    var title = WarningDelivery.title(List.of(warning(1, "x".repeat(200))));

    assertThat(plain(title.subtitle())).hasSize(60).endsWith("…");
  }

  @Test
  void severalWarningsPointToChat() {
    var title = WarningDelivery.title(List.of(warning(1, "caps"), warning(2, "spawn camping")));

    assertThat(plain(title.subtitle())).isEqualTo("2 warnings: read chat");
  }
}
