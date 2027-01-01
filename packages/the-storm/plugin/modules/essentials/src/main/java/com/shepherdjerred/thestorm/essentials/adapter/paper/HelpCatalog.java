package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static java.util.stream.Collectors.joining;

import com.shepherdjerred.thestorm.core.commands.CommandAudience;
import com.shepherdjerred.thestorm.core.commands.CommandCatalog;
import com.shepherdjerred.thestorm.core.commands.CommandCategory;
import com.shepherdjerred.thestorm.core.commands.CommandEntry;
import com.shepherdjerred.thestorm.core.commands.CommandHelp;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;

/**
 * Renders {@code /help} from the command catalog for one sender.
 *
 * <p>{@code visible} decides which entries this sender may see (permission, identity rollout and
 * staff rollout); everything else comes from the catalog.
 */
final class HelpCatalog {

  static final String LABEL = EssentialsCopy.helpLabel();
  static final int STAFF_PAGE_SIZE = 12;

  /** Identity commands, shown only while the identity rollout is on for the sender. */
  static final Set<String> IDENTITY = Set.of("nick", "realname", "msgtoggle", "rtoggle");

  private HelpCatalog() {}

  /** The {@code /help [topic] [page]} reply. */
  static List<Component> render(
      CommandCatalog catalog, Predicate<CommandEntry> visible, String requested, int page) {
    var topic = normalize(requested);
    if (topic.isEmpty()) return overview(catalog, visible);
    if (CommandCategory.STAFF.equals(topic)) {
      var staff = staff(catalog, visible);
      if (!staff.isEmpty()) return staffPage(staff, page);
    }
    var category =
        catalog.category(topic).filter(found -> !CommandCategory.STAFF.equals(found.id()));
    if (category.isPresent()) {
      var entries = players(catalog, category.orElseThrow(), visible);
      if (!entries.isEmpty()) return category(category.orElseThrow(), entries);
    }
    var entry = catalog.find(topic).filter(visible);
    if (entry.isPresent()) {
      var found = entry.orElseThrow();
      return CommandHelp.render(
          found,
          found.audience() == CommandAudience.PLAYER
              ? Optional.of(CommandHelp.searchUrl(found.name()))
              : Optional.empty());
    }
    return List.of(
        HouseStyle.error(LABEL, Component.text(EssentialsCopy.helpUnknownTopic(requested.strip()))),
        CommandHelp.link(EssentialsCopy.helpSearchPrefix(), CommandHelp.searchUrl(topic)));
  }

  /** Every topic {@code /help} completes: categories, then command names. */
  static List<String> topics(CommandCatalog catalog, Predicate<CommandEntry> visible) {
    var topics = new LinkedHashSet<String>();
    for (var category : catalog.categories()) {
      var entries =
          CommandCategory.STAFF.equals(category.id())
              ? staff(catalog, visible)
              : players(catalog, category, visible);
      if (entries.isEmpty()) continue;
      topics.add(category.id());
      entries.forEach(entry -> topics.addAll(entry.labels()));
    }
    return List.copyOf(topics);
  }

  static String normalize(String input) {
    var trimmed = input.strip().toLowerCase(Locale.ROOT);
    return trimmed.length() > 1 && trimmed.startsWith("/") ? trimmed.substring(1) : trimmed;
  }

  private static List<CommandEntry> players(
      CommandCatalog catalog, CommandCategory category, Predicate<CommandEntry> visible) {
    return catalog.inCategory(category.id()).stream().filter(visible).toList();
  }

  private static List<CommandEntry> staff(CommandCatalog catalog, Predicate<CommandEntry> visible) {
    return catalog.inCategory(CommandCategory.STAFF).stream()
        .filter(visible)
        .sorted(
            java.util.Comparator.comparingInt(HelpCatalog::staffOrder)
                .thenComparing(CommandEntry::name))
        .toList();
  }

  private static int staffOrder(CommandEntry entry) {
    return switch (entry.name()) {
      case "vanish" -> 0;
      case "whois" -> 1;
      case "near" -> 2;
      default -> 3;
    };
  }

  private static List<Component> overview(CommandCatalog catalog, Predicate<CommandEntry> visible) {
    var lines = new ArrayList<Component>();
    lines.add(
        HouseStyle.info(
            LABEL,
            Component.text(EssentialsCopy.helpOverviewTitle(), NamedTextColor.WHITE)
                .append(
                    Component.text(EssentialsCopy.helpOverviewSubtitle(), NamedTextColor.GRAY))));
    for (var category : catalog.categories()) {
      if (CommandCategory.STAFF.equals(category.id())) continue;
      var entries = players(catalog, category, visible);
      if (entries.isEmpty()) continue;
      var samples =
          entries.stream().limit(5).map(entry -> "/" + entry.name()).collect(joining(", "));
      var line =
          Component.text("  ")
              .append(topicLink(category.id(), category.title() + " (" + samples + ", ...)"))
              .append(Component.text(" — ", NamedTextColor.DARK_GRAY))
              .append(Component.text(category.summary(), NamedTextColor.GRAY));
      for (var page : category.page().stream().toList()) {
        line = line.append(Component.text(" ")).append(docs(CommandHelp.pageUrl(page)));
      }
      lines.add(line);
    }
    var staff = staff(catalog, visible);
    if (!staff.isEmpty()) {
      lines.add(
          Component.text("  ")
              .append(topicLink(CommandCategory.STAFF, EssentialsCopy.helpStaffTitle()))
              .append(Component.text(" — ", NamedTextColor.DARK_GRAY))
              .append(
                  Component.text(
                      EssentialsCopy.helpStaffSummary(staff.size()), NamedTextColor.GRAY)));
    }
    if (catalog.find("docs").filter(visible).isPresent()) {
      lines.add(
          Component.text("  ")
              .append(
                  Component.text("/docs", HouseStyle.BRAND)
                      .decorate(TextDecoration.UNDERLINED)
                      .clickEvent(ClickEvent.runCommand("/docs")))
              .append(Component.text(EssentialsCopy.helpDocsSummary(), NamedTextColor.GRAY)));
    }
    lines.add(
        HouseStyle.info(
            LABEL,
            Component.text(EssentialsCopy.helpEveryCommand()).append(link(CommandHelp.ALL))));
    return List.copyOf(lines);
  }

  private static List<Component> category(CommandCategory category, List<CommandEntry> entries) {
    var lines = new ArrayList<Component>();
    lines.add(
        HouseStyle.info(
            LABEL,
            Component.text(category.title(), NamedTextColor.WHITE)
                .append(Component.text(" (" + entries.size() + ")", NamedTextColor.DARK_GRAY))));
    for (var entry : entries) {
      lines.add(entryLine(entry));
    }
    category
        .page()
        .ifPresent(page ->
            lines.add(
                CommandHelp.link(EssentialsCopy.helpMorePrefix(), CommandHelp.pageUrl(page))));
    return List.copyOf(lines);
  }

  private static List<Component> staffPage(List<CommandEntry> entries, int requestedPage) {
    int totalPages = Math.max(1, (entries.size() + STAFF_PAGE_SIZE - 1) / STAFF_PAGE_SIZE);
    int page = Math.min(Math.max(1, requestedPage), totalPages);
    int from = (page - 1) * STAFF_PAGE_SIZE;
    int to = Math.min(entries.size(), from + STAFF_PAGE_SIZE);
    var lines = new ArrayList<Component>();
    lines.add(
        HouseStyle.info(
            LABEL,
            Component.text(EssentialsCopy.helpStaffHeading(), NamedTextColor.WHITE)
                .append(
                    Component.text(
                        EssentialsCopy.helpStaffPage(page, totalPages),
                        NamedTextColor.DARK_GRAY))));
    for (var entry : entries.subList(from, to)) {
      lines.add(entryLine(entry));
    }
    if (totalPages > 1) {
      var nav = Component.text("  ");
      if (page > 1) {
        nav =
            nav.append(
                Component.text(EssentialsCopy.helpButtonPrevious(), HouseStyle.BRAND)
                    .clickEvent(ClickEvent.runCommand("/help staff " + (page - 1))));
      }
      if (page > 1 && page < totalPages) {
        nav = nav.append(Component.text(" ", NamedTextColor.DARK_GRAY));
      }
      if (page < totalPages) {
        nav =
            nav.append(
                Component.text(EssentialsCopy.helpButtonNext(), HouseStyle.BRAND)
                    .clickEvent(ClickEvent.runCommand("/help staff " + (page + 1))));
      }
      lines.add(nav);
    }
    return List.copyOf(lines);
  }

  private static Component entryLine(CommandEntry entry) {
    var line =
        Component.text("  ")
            .append(
                Component.text("/" + entry.name(), HouseStyle.BRAND)
                    .clickEvent(ClickEvent.runCommand("/help " + entry.name()))
                    .hoverEvent(
                        HoverEvent.showText(
                            Component.text(
                                EssentialsCopy.helpHoverCommand(entry.name()),
                                NamedTextColor.GRAY))))
            .append(Component.text(" — ", NamedTextColor.DARK_GRAY))
            .append(Component.text(entry.summary(), NamedTextColor.GRAY));
    if (!entry.aliases().isEmpty()) {
      line =
          line.append(
              Component.text(
                  " (/" + String.join(", /", entry.aliases()) + ")", NamedTextColor.DARK_GRAY));
    }
    return line;
  }

  private static Component topicLink(String topic, String hover) {
    return Component.text("/help " + topic, HouseStyle.BRAND)
        .decorate(TextDecoration.UNDERLINED)
        .clickEvent(ClickEvent.runCommand("/help " + topic))
        .hoverEvent(
            HoverEvent.showText(
                Component.text(EssentialsCopy.helpHoverOpen(hover), NamedTextColor.GRAY)));
  }

  private static Component docs(String url) {
    return Component.text("[docs]", NamedTextColor.DARK_AQUA)
        .clickEvent(ClickEvent.openUrl(url))
        .hoverEvent(
            HoverEvent.showText(
                Component.text(EssentialsCopy.helpHoverOpen(url), NamedTextColor.GRAY)));
  }

  private static Component link(String url) {
    return Component.text(url, HouseStyle.BRAND)
        .decorate(TextDecoration.UNDERLINED)
        .clickEvent(ClickEvent.openUrl(url))
        .hoverEvent(
            HoverEvent.showText(
                Component.text(EssentialsCopy.helpHoverOpen(url), NamedTextColor.GRAY)));
  }
}
