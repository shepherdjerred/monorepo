package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Player;

/** Usage-driven tab-completion for {@link StaffCommands}. */
final class StaffSuggestions {

  private static final List<String> SPAWNABLE_ENTITIES =
      Arrays.stream(EntityType.values())
          .filter(EntityType::isSpawnable)
          .map(type -> type.name().toLowerCase(Locale.ROOT))
          .sorted()
          .toList();

  private StaffSuggestions() {}

  static SuggestionProvider<CommandSourceStack> forUsage(String usage) {
    var tokens = usage.trim().split("\\s+", -1);
    var command = tokens[0].toLowerCase(Locale.ROOT);
    var slots =
        tokens.length > 1 ? Arrays.asList(tokens).subList(1, tokens.length) : List.<String>of();
    return (context, builder) -> suggest(context.getSource().getSender(), command, slots, builder);
  }

  static CompletableFuture<Suggestions> suggest(
      CommandSender sender, String command, List<String> slots, SuggestionsBuilder builder) {
    if (slots.isEmpty()) {
      return builder.buildFuture();
    }
    var remaining = builder.getRemaining();
    var lastSpace = remaining.lastIndexOf(' ');
    var argIndex = countSpaces(remaining);
    if (argIndex >= slots.size()) {
      return builder.buildFuture();
    }
    var offsetBuilder =
        lastSpace >= 0 ? builder.createOffset(builder.getStart() + lastSpace + 1) : builder;
    var prefix = offsetBuilder.getRemainingLowerCase();
    for (var option : options(sender, command, slots.get(argIndex))) {
      if (option.toLowerCase(Locale.ROOT).startsWith(prefix)) {
        offsetBuilder.suggest(option);
      }
    }
    return offsetBuilder.buildFuture();
  }

  private static int countSpaces(String text) {
    var count = 0;
    var inSpaces = false;
    for (var i = 0; i < text.length(); i++) {
      if (text.charAt(i) == ' ') {
        if (!inSpaces) {
          count++;
          inSpaces = true;
        }
      } else {
        inSpaces = false;
      }
    }
    return count;
  }

  private static List<String> options(CommandSender sender, String command, String slot) {
    var inner = unwrap(slot);
    if (inner.contains("|")) {
      return splitPipe(inner);
    }
    return switch (inner) {
      case "player", "username", "destination" -> visiblePlayers(sender);
      case "world" -> worldNames(sender);
      case "name" -> "world".equals(command) ? worldNames(sender) : List.of();
      case "material" -> itemMaterials();
      case "type" ->
          "spawnmob".equals(command) || "spawner".equals(command) ? SPAWNABLE_ENTITIES : List.of();
      case "edit", "status" -> List.of(inner);
      default -> List.of();
    };
  }

  private static String unwrap(String slot) {
    if (slot.length() >= 2
        && ((slot.startsWith("<") && slot.endsWith(">"))
            || (slot.startsWith("[") && slot.endsWith("]")))) {
      return slot.substring(1, slot.length() - 1).toLowerCase(Locale.ROOT);
    }
    return slot.toLowerCase(Locale.ROOT);
  }

  private static List<String> splitPipe(String inner) {
    var out = new ArrayList<String>();
    for (var part : inner.split("\\|", -1)) {
      if (!part.isBlank() && !part.equals("ticks") && !part.contains("-")) {
        out.add(part);
      }
    }
    return out;
  }

  private static List<String> visiblePlayers(CommandSender sender) {
    return sender.getServer().getOnlinePlayers().stream()
        .filter(player -> PlayerVisibility.visibleTo(sender, player))
        .map(Player::getName)
        .sorted()
        .toList();
  }

  private static List<String> worldNames(CommandSender sender) {
    return sender.getServer().getWorlds().stream().map(World::getName).sorted().toList();
  }

  private static List<String> itemMaterials() {
    return Arrays.stream(Material.values())
        .filter(material -> !material.isLegacy() && material.isItem())
        .map(material -> material.name().toLowerCase(Locale.ROOT))
        .sorted()
        .toList();
  }
}
