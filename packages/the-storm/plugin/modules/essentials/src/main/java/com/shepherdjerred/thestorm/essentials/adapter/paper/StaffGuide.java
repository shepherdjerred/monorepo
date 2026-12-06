package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * Rich, categorized {@code /help} and {@code /?} guide filtered by the sender's permissions and
 * active rollout flags.
 */
final class StaffGuide {
  private static final String LABEL = "Help";
  private static final int STAFF_PAGE_SIZE = 12;

  record Flags(boolean identity, boolean staff) {}

  private final StaffCommands tools;

  StaffGuide(StaffCommands tools) {
    this.tools = tools;
  }

  void register(Commands commands) {
    commands.register(
        Commands.literal("help")
            .executes(command -> {
              show(command.getSource().getSender(), "", 1);
              return 1;
            })
            .then(
                Commands.argument("topic", StringArgumentType.word())
                    .suggests((command, builder) -> {
                      var prefix = builder.getRemainingLowerCase();
                      var sender = command.getSource().getSender();
                      var staff = staffMap(sender, true);
                      HelpCatalog.suggestTopics(sender, true, staff).stream()
                          .distinct()
                          .sorted()
                          .filter(name -> name.startsWith(prefix))
                          .forEach(builder::suggest);
                      return builder.buildFuture();
                    })
                    .executes(command -> {
                      show(
                          command.getSource().getSender(),
                          StringArgumentType.getString(command, "topic"),
                          1);
                      return 1;
                    })
                    .then(
                        Commands.argument("page", IntegerArgumentType.integer(1))
                            .executes(command -> {
                              show(
                                  command.getSource().getSender(),
                                  StringArgumentType.getString(command, "topic"),
                                  IntegerArgumentType.getInteger(command, "page"));
                              return 1;
                            })))
            .build(),
        EssentialsCopy.commandHelpDescription(),
        List.of("?"));
  }

  void render(CommandSender sender, String requested, int page, Flags flags) {
    var staffCommands = staffMap(sender, flags.staff());
    var normalized = HelpCatalog.stripSlash(requested);
    if (normalized.isEmpty()) {
      sendOverview(sender, flags.identity(), staffCommands);
      return;
    }
    if (HelpCatalog.STAFF_CATEGORY.equals(normalized) && !staffCommands.isEmpty()) {
      sendStaffPage(sender, staffCommands, page);
      return;
    }
    var category = HelpCatalog.category(normalized);
    if (category.isPresent()) {
      var entries = HelpCatalog.visibleEntries(sender, category.orElseThrow(), flags.identity());
      if (!entries.isEmpty()) {
        sendCategory(sender, category.orElseThrow(), entries);
        return;
      }
    }
    var entry = HelpCatalog.findEntry(sender, normalized, flags.identity());
    if (entry.isPresent()) {
      sendEntryDetail(sender, entry.orElseThrow());
      return;
    }
    if (staffCommands.containsKey(normalized)) {
      sendStaffDetail(sender, normalized, staffCommands.get(normalized));
      return;
    }
    sender.sendMessage(
        HouseStyle.error(
            LABEL,
            Component.text(
                "Unknown topic '"
                    + requested
                    + "'. Use /help to browse categories or /help <command> for usage.")));
  }

  private void show(CommandSender sender, String requested, int page) {
    var flags = tools.context.services().require(ManagedGameplay.class);
    var actor = sender instanceof Player player ? player.getUniqueId() : new UUID(0, 0);
    tools.complete(
        sender,
        flags
            .enabled(ManagedGameplay.IDENTITY, actor)
            .exceptionally(_ -> false)
            .thenCombine(
                flags.enabled(ManagedGameplay.STAFF, actor).exceptionally(_ -> false), Flags::new),
        enabled -> render(sender, requested, page, enabled));
  }

  private Map<String, String> staffMap(CommandSender sender, boolean staffEnabled) {
    var map = new TreeMap<>(HelpCatalog.moderationCommands(sender));
    if (staffEnabled) {
      map.putAll(tools.guide(sender));
    }
    return map;
  }

  private static void sendOverview(
      CommandSender sender, boolean identity, Map<String, String> staffCommands) {
    sender.sendMessage(
        HouseStyle.info(
            LABEL,
            Component.text("The Storm Command Guide", NamedTextColor.WHITE)
                .append(
                    Component.text(
                        " — click a category or run /help <command>", NamedTextColor.GRAY))));
    for (var category : HelpCatalog.categories()) {
      var entries = HelpCatalog.visibleEntries(sender, category, identity);
      if (entries.isEmpty()) {
        continue;
      }
      var samples =
          entries.stream()
              .limit(5)
              .map(entry -> "/" + entry.name())
              .collect(Collectors.joining(", "));
      var line =
          Component.text("  ")
              .append(
                  Component.text("/help " + category.id(), HouseStyle.BRAND)
                      .decorate(TextDecoration.UNDERLINED)
                      .clickEvent(ClickEvent.runCommand("/help " + category.id()))
                      .hoverEvent(
                          HoverEvent.showText(
                              Component.text(
                                  "Open " + category.title() + " (" + samples + ", ...)",
                                  NamedTextColor.GRAY))))
              .append(Component.text(" — ", NamedTextColor.DARK_GRAY))
              .append(Component.text(category.summary(), NamedTextColor.GRAY));
      sender.sendMessage(line);
    }
    if (!staffCommands.isEmpty()) {
      sender.sendMessage(
          Component.text("  ")
              .append(
                  Component.text("/help staff", HouseStyle.BRAND)
                      .decorate(TextDecoration.UNDERLINED)
                      .clickEvent(ClickEvent.runCommand("/help staff"))
                      .hoverEvent(
                          HoverEvent.showText(
                              Component.text(
                                  "Open staff & moderation commands", NamedTextColor.GRAY))))
              .append(Component.text(" — ", NamedTextColor.DARK_GRAY))
              .append(
                  Component.text(
                      "Moderation & staff tools (" + staffCommands.size() + " commands)",
                      NamedTextColor.GRAY)));
    }
    sender.sendMessage(
        HouseStyle.info(
            LABEL,
            Component.text("Full player docs: ", NamedTextColor.GRAY)
                .append(
                    Component.text(HelpCatalog.DOCS_URL, HouseStyle.BRAND)
                        .decorate(TextDecoration.UNDERLINED)
                        .clickEvent(ClickEvent.openUrl(HelpCatalog.DOCS_URL))
                        .hoverEvent(
                            HoverEvent.showText(
                                Component.text("Open The Storm docs", NamedTextColor.GRAY))))));
  }

  private static void sendCategory(
      CommandSender sender, HelpCatalog.Category category, List<HelpCatalog.Entry> entries) {
    sender.sendMessage(
        HouseStyle.info(
            LABEL,
            Component.text(category.title(), NamedTextColor.WHITE)
                .append(Component.text(" (" + entries.size() + ")", NamedTextColor.DARK_GRAY))));
    for (var entry : entries) {
      var line =
          Component.text("  ")
              .append(
                  Component.text("/" + entry.usage(), HouseStyle.BRAND)
                      .clickEvent(ClickEvent.suggestCommand("/" + entry.name() + " "))
                      .hoverEvent(
                          HoverEvent.showText(
                              Component.text(
                                  "Click to type /" + entry.name(), NamedTextColor.GRAY))))
              .append(Component.text(" — ", NamedTextColor.DARK_GRAY))
              .append(Component.text(entry.description(), NamedTextColor.GRAY));
      if (!entry.aliases().isEmpty()) {
        line =
            line.append(
                Component.text(
                    " (/" + String.join(", /", entry.aliases()) + ")", NamedTextColor.DARK_GRAY));
      }
      sender.sendMessage(line);
    }
  }

  private static void sendEntryDetail(CommandSender sender, HelpCatalog.Entry entry) {
    sender.sendMessage(
        HouseStyle.info(
            LABEL,
            Component.text("/" + entry.usage(), HouseStyle.BRAND)
                .clickEvent(ClickEvent.suggestCommand("/" + entry.name() + " "))));
    sender.sendMessage(Component.text("  " + entry.description(), NamedTextColor.GRAY));
    if (!entry.aliases().isEmpty()) {
      sender.sendMessage(
          Component.text("  Aliases: ", NamedTextColor.DARK_GRAY)
              .append(
                  Component.text("/" + String.join(", /", entry.aliases()), NamedTextColor.WHITE)));
    }
  }

  private static void sendStaffDetail(CommandSender sender, String name, String usage) {
    sender.sendMessage(
        HouseStyle.info(
            LABEL,
            Component.text("/" + usage, HouseStyle.BRAND)
                .clickEvent(ClickEvent.suggestCommand("/" + name + " "))));
    sender.sendMessage(Component.text("  Staff & moderation command.", NamedTextColor.GRAY));
  }

  private static void sendStaffPage(
      CommandSender sender, Map<String, String> staffCommands, int requestedPage) {
    var entries = List.copyOf(staffCommands.entrySet());
    int totalPages = Math.max(1, (entries.size() + STAFF_PAGE_SIZE - 1) / STAFF_PAGE_SIZE);
    int page = Math.min(Math.max(1, requestedPage), totalPages);
    int from = (page - 1) * STAFF_PAGE_SIZE;
    int to = Math.min(entries.size(), from + STAFF_PAGE_SIZE);
    sender.sendMessage(
        HouseStyle.info(
            LABEL,
            Component.text("Staff & Moderation", NamedTextColor.WHITE)
                .append(
                    Component.text(
                        " (page " + page + "/" + totalPages + ")", NamedTextColor.DARK_GRAY))));
    for (var entry : entries.subList(from, to)) {
      sender.sendMessage(
          Component.text("  ")
              .append(
                  Component.text("/" + entry.getValue(), HouseStyle.BRAND)
                      .clickEvent(ClickEvent.suggestCommand("/" + entry.getKey() + " "))));
    }
    if (totalPages > 1) {
      var nav = Component.text("  ");
      if (page > 1) {
        nav =
            nav.append(
                Component.text("[Previous]", HouseStyle.BRAND)
                    .clickEvent(ClickEvent.runCommand("/help staff " + (page - 1))));
      }
      if (page > 1 && page < totalPages) {
        nav = nav.append(Component.text(" ", NamedTextColor.DARK_GRAY));
      }
      if (page < totalPages) {
        nav =
            nav.append(
                Component.text("[Next]", HouseStyle.BRAND)
                    .clickEvent(ClickEvent.runCommand("/help staff " + (page + 1))));
      }
      sender.sendMessage(nav);
    }
  }
}
