package com.shepherdjerred.thestorm.core.commands;

import com.shepherdjerred.thestorm.core.domain.CoreCopy;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;

/** Renders a catalog entry as the short guide that {@code /<command> help} prints. */
public final class CommandHelp {

  /** The player docs' command reference. */
  public static final String DOCS = "https://docs.ts-mc.net/commands/";

  /** The searchable list of every player command. */
  public static final String ALL = DOCS + "all/";

  static final String LABEL = CoreCopy.helpLabel();

  private CommandHelp() {}

  /** The docs page a player command's topic lives on. */
  public static Optional<String> pageUrl(CommandEntry entry) {
    return entry.page().map(CommandHelp::pageUrl);
  }

  /** The docs page for a slug under {@code commands/}. */
  public static String pageUrl(String page) {
    return DOCS + page + "/";
  }

  /** The all-commands page filtered to one command. */
  public static String searchUrl(String query) {
    return ALL + "?q=" + URLEncoder.encode(query, StandardCharsets.UTF_8);
  }

  /** The guide for {@code entry}, linking its docs topic page when it is a player command. */
  public static List<Component> render(CommandEntry entry) {
    return render(entry, pageUrl(entry));
  }

  /**
   * The guide for {@code entry}: its summary, guide lines, a click-to-type usage list, aliases and
   * an optional docs link.
   */
  public static List<Component> render(CommandEntry entry, Optional<String> docs) {
    var lines = new ArrayList<Component>();
    lines.add(
        HouseStyle.info(
            LABEL,
            Component.text("/" + entry.name(), HouseStyle.BRAND)
                .append(Component.text(" — ", NamedTextColor.DARK_GRAY))
                .append(Component.text(entry.summary(), NamedTextColor.WHITE))));
    for (var line : entry.guide()) {
      lines.add(Component.text("  " + line, NamedTextColor.GRAY));
    }
    for (var usage : entry.usage()) {
      lines.add(usageLine(usage));
    }
    if (!entry.aliases().isEmpty()) {
      lines.add(
          Component.text(CoreCopy.helpAlsoPrefix(), NamedTextColor.DARK_GRAY)
              .append(
                  Component.text("/" + String.join(", /", entry.aliases()), NamedTextColor.GRAY)));
    }
    docs.ifPresent(url -> lines.add(link(CoreCopy.helpMorePrefix(), url)));
    return List.copyOf(lines);
  }

  /** One clickable usage line: clicking types the command's fixed words into chat. */
  public static Component usageLine(CommandUsage usage) {
    return Component.text("  ")
        .append(
            Component.text(usage.syntax(), HouseStyle.BRAND)
                .clickEvent(ClickEvent.suggestCommand(usage.suggestion()))
                .hoverEvent(
                    HoverEvent.showText(
                        Component.text(
                            CoreCopy.helpClickToType(usage.suggestion()), NamedTextColor.GRAY))))
        .append(Component.text(" — ", NamedTextColor.DARK_GRAY))
        .append(Component.text(usage.does(), NamedTextColor.GRAY));
  }

  /** A labelled, clickable link line. */
  public static Component link(String prefix, String url) {
    return Component.text(prefix, NamedTextColor.DARK_GRAY)
        .append(
            Component.text(url, HouseStyle.BRAND)
                .decorate(TextDecoration.UNDERLINED)
                .clickEvent(ClickEvent.openUrl(url))
                .hoverEvent(
                    HoverEvent.showText(
                        Component.text(CoreCopy.helpOpenUrl(url), NamedTextColor.GRAY))));
  }
}
