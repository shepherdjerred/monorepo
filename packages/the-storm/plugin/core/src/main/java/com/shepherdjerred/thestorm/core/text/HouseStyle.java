package com.shepherdjerred.thestorm.core.text;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextColor;

/**
 * The Storm's message style, unchanged since 2015: {@code [Label]: message} with a dark gray frame,
 * the brand teal label, and a gray, red or green body.
 */
public final class HouseStyle {

  /** The Storm's brand teal. */
  public static final TextColor BRAND = TextColor.color(0x4DCCC4);

  /** Identifies an already rendered player channel on Paper's unsigned system-message path. */
  public static final String CHANNEL_TRANSLATION = "thestorm.chat.rendered_channel";

  private HouseStyle() {}

  /**
   * An empty native translation fallback leaves channel text and interactions intact on every
   * client.
   */
  public static Component channel(Component rendered) {
    return Component.translatable(CHANNEL_TRANSLATION, "").append(rendered);
  }

  /**
   * Native announcements carry a default outer color. Keep the translation and its styled
   * arguments.
   */
  public static Component announcement(String label, Component nativeMessage) {
    return info(label, nativeMessage.color(NamedTextColor.GRAY));
  }

  public static Component info(String label, Component message) {
    return prefix(label).append(message.colorIfAbsent(NamedTextColor.GRAY));
  }

  public static Component success(String label, Component message) {
    return prefix(label).append(message.colorIfAbsent(NamedTextColor.GREEN));
  }

  public static Component error(String label, Component message) {
    return prefix(label).append(message.colorIfAbsent(NamedTextColor.RED));
  }

  private static Component prefix(String label) {
    return Component.text("[", NamedTextColor.DARK_GRAY)
        .append(Component.text(label, BRAND))
        .append(Component.text("]: ", NamedTextColor.DARK_GRAY));
  }
}
