package com.shepherdjerred.thestorm.messages.domain;

import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Commands that reveal the server's plugins or version to players. A namespaced form such as {@code
 * /bukkit:plugins} matches its plain label. Labels in {@code customReplies} return a branded
 * message instead of a denial; labels in {@code namespacedOnly} are blocked only when prefixed with
 * a namespace (for example {@code /bukkit:?}) so plain {@code /?} and {@code /help} can route to
 * The Storm's custom help command.
 *
 * @param labels blocked command labels: lowercase, without a slash, namespace or spaces
 * @param namespacedOnly labels blocked only when invoked with a namespace
 * @param customReplies bare lowercase labels mapped to a custom-reply key
 */
public record CommandBlocklist(
    Set<String> labels, Set<String> namespacedOnly, Map<String, String> customReplies) {

  public CommandBlocklist(Set<String> labels) {
    this(labels, Set.of(), Map.of());
  }

  public CommandBlocklist {
    labels = Set.copyOf(labels);
    namespacedOnly = Set.copyOf(namespacedOnly);
    customReplies = Map.copyOf(customReplies);
    for (var label : labels) {
      validateLabel(label, "blocked command");
    }
    for (var label : namespacedOnly) {
      validateLabel(label, "namespaced-only blocked command");
    }
    for (var entry : customReplies.entrySet()) {
      validateLabel(entry.getKey(), "custom-reply command");
      if (labels.contains(entry.getKey())) {
        throw new IllegalArgumentException(
            "command cannot be both blocked and have a custom reply: '" + entry.getKey() + "'");
      }
      if (entry.getValue().isBlank()) {
        throw new IllegalArgumentException(
            "custom reply key must not be blank for command: '" + entry.getKey() + "'");
      }
    }
  }

  /**
   * Whether {@code label} (as typed or as listed to the client, possibly namespaced like {@code
   * bukkit:pl}) is blocked with the denial message.
   */
  public boolean blocks(String label) {
    var lower = label.toLowerCase(Locale.ROOT);
    var colon = lower.indexOf(':');
    var bare = colon < 0 ? lower : lower.substring(colon + 1);
    return labels.contains(bare) || (colon >= 0 && namespacedOnly.contains(bare));
  }

  /**
   * Whether {@code label} has a custom reply configured (matching both plain and namespaced forms
   * such as {@code pl} and {@code bukkit:pl}).
   */
  public Optional<String> customReplyFor(String label) {
    var lower = label.toLowerCase(Locale.ROOT);
    var colon = lower.indexOf(':');
    var bare = colon < 0 ? lower : lower.substring(colon + 1);
    return Optional.ofNullable(customReplies.get(bare));
  }

  /**
   * Whether to drop {@code label} from the command list sent to a restricted player: blocked
   * labels, and every namespaced label such as {@code worldedit:wand}, so players see only plain
   * command names.
   */
  public boolean hidesFromClient(String label) {
    return label.indexOf(':') >= 0 || blocks(label);
  }

  /** Whether the chat line {@code message}, such as {@code "/pl"}, runs a blocked command. */
  public boolean blocksMessage(String message) {
    return blocks(extractLabel(message));
  }

  /** The custom-reply key for the chat line {@code message}, if any. */
  public Optional<String> customReplyForMessage(String message) {
    return customReplyFor(extractLabel(message));
  }

  private static String extractLabel(String message) {
    var line = message.startsWith("/") ? message.substring(1) : message;
    var trimmed = line.strip();
    var space = indexOfWhitespace(trimmed);
    return space < 0 ? trimmed : trimmed.substring(0, space);
  }

  private static void validateLabel(String label, String kind) {
    if (label.isEmpty()
        || !label.equals(label.toLowerCase(Locale.ROOT))
        || label.startsWith("/")
        || label.contains(":")
        || label.chars().anyMatch(Character::isWhitespace)) {
      throw new IllegalArgumentException(
          kind + " must be a bare lowercase label such as 'plugins': '" + label + "'");
    }
  }

  private static int indexOfWhitespace(String text) {
    for (var i = 0; i < text.length(); i++) {
      if (Character.isWhitespace(text.charAt(i))) {
        return i;
      }
    }
    return -1;
  }
}
