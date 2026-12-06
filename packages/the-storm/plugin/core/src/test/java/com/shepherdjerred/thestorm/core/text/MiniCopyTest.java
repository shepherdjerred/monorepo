package com.shepherdjerred.thestorm.core.text;

import static org.assertj.core.api.Assertions.assertThat;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

final class MiniCopyTest {

  private static final PlainTextComponentSerializer PLAIN =
      PlainTextComponentSerializer.plainText();

  @Test
  void rendersBrandTagWithHouseStyleBrandColor() {
    var rendered = MiniCopy.render("<brand><count> online</brand>", MiniCopy.text("count", 5));

    assertThat(PLAIN.serialize(rendered)).isEqualTo("5 online");
    assertThat(rendered.color()).isEqualTo(HouseStyle.BRAND);
  }

  @Test
  void escapesUntrustedMiniMessageTagsInTextPlaceholders() {
    var rendered =
        MiniCopy.render(
            "<gray>Player: </gray><white><name></white>", MiniCopy.text("name", "<red>evil"));

    assertThat(PLAIN.serialize(rendered)).isEqualTo("Player: <red>evil");
  }

  @Test
  void embedsComponentPlaceholdersIntact() {
    var link = Component.text("https://stats.ts-mc.net", NamedTextColor.AQUA);
    var rendered = MiniCopy.render("<gray>Web: </gray><link>", MiniCopy.component("link", link));

    assertThat(PLAIN.serialize(rendered)).isEqualTo("Web: https://stats.ts-mc.net");
  }
}
