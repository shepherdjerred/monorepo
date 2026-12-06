package com.shepherdjerred.thestorm.core.text;

import java.util.Objects;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.minimessage.tag.Tag;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;
import net.kyori.adventure.text.minimessage.tag.resolver.TagResolver;

/**
 * Renders MiniMessage templates from module copy catalogs with The Storm's {@code <brand>} color
 * tag and safe unparsed placeholder helpers.
 */
public final class MiniCopy {

  private static final MiniMessage MINI =
      MiniMessage.builder()
          .editTags(
              tags -> tags.resolver(TagResolver.resolver("brand", Tag.styling(HouseStyle.BRAND))))
          .build();

  private MiniCopy() {}

  /** Renders a MiniMessage template with optional placeholder tag resolvers. */
  public static Component render(String template, TagResolver... resolvers) {
    Objects.requireNonNull(template, "template");
    return MINI.deserialize(template, resolvers);
  }

  /** Binds a dynamic value safely so player-supplied text can never inject MiniMessage tags. */
  public static TagResolver text(String key, Object value) {
    Objects.requireNonNull(key, "key");
    Objects.requireNonNull(value, "value");
    return Placeholder.unparsed(key, String.valueOf(value));
  }

  /** Binds a pre-built {@link Component} (such as a clickable link) into a template slot. */
  public static TagResolver component(String key, Component value) {
    Objects.requireNonNull(key, "key");
    Objects.requireNonNull(value, "value");
    return Placeholder.component(key, value);
  }
}
