package com.shepherdjerred.thestorm.messages.domain;

import java.util.Locale;
import java.util.Optional;
import java.util.Set;

/**
 * Commands that reveal the server's internals to players. A namespaced form such as {@code
 * /bukkit:plugins} matches its plain label. Labels in {@code namespacedOnly} are blocked only when
 * prefixed with a namespace (for example {@code /bukkit:?}) so plain {@code /?} and {@code /help}
 * can route to The Storm's custom help command. Labels in {@code redirected} are commands The Storm
 * answers itself; their namespaced forms (such as {@code /bukkit:pl} or {@code /paper:version}) are
 * rewritten to the plain label so they reach The Storm's command instead of Paper's.
 *
 * @param labels blocked command labels: lowercase, without a slash, namespace or spaces
 * @param namespacedOnly labels blocked only when invoked with a namespace
 * @param redirected labels whose namespaced forms run The Storm's plain command
 */
public record CommandBlocklist(
    Set<String> labels, Set<String> namespacedOnly, Set<String> redirected) {

  public CommandBlocklist(Set<String> labels) {
    this(labels, Set.of(), Set.of());
  }

  public CommandBlocklist {
    labels = Set.copyOf(labels);
    namespacedOnly = Set.copyOf(namespacedOnly);
    redirected = Set.copyOf(redirected);
    for (var label : labels) {
      validateLabel(label, "blocked command");
    }
    for (var label : namespacedOnly) {
      validateLabel(label, "namespaced-only blocked command");
    }
    for (var label : redirected) {
      validateLabel(label, "redirected command");
      if (labels.contains(label) || namespacedOnly.contains(label)) {
        throw new IllegalArgumentException(
            "command cannot be both blocked and redirected: '" + label + "'");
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

  /**
   * The chat line {@code message} rewritten to run The Storm's command, when it names a redirected
   * label with a namespace: {@code "/bukkit:pl"} becomes {@code "/pl"}, keeping any arguments.
   */
  public Optional<String> redirectMessage(String message) {
    var command = stripped(message);
    var label = labelOf(command);
    var lower = label.toLowerCase(Locale.ROOT);
    var colon = lower.indexOf(':');
    if (colon < 0) {
      return Optional.empty();
    }
    var bare = lower.substring(colon + 1);
    if (!redirected.contains(bare)) {
      return Optional.empty();
    }
    return Optional.of("/" + bare + command.substring(label.length()));
  }

  private static String extractLabel(String message) {
    return labelOf(stripped(message));
  }

  private static String stripped(String message) {
    return (message.startsWith("/") ? message.substring(1) : message).strip();
  }

  private static String labelOf(String command) {
    var space = indexOfWhitespace(command);
    return space < 0 ? command : command.substring(0, space);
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
