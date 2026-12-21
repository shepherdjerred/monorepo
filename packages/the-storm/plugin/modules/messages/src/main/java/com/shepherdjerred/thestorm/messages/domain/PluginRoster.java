package com.shepherdjerred.thestorm.messages.domain;

import java.util.Collection;
import java.util.Comparator;
import java.util.List;

/**
 * The enabled plugins {@code /plugins} lists: names only, sorted case-insensitively, each with the
 * description its hover text shows.
 *
 * @param entries the plugins in display order
 */
public record PluginRoster(List<Entry> entries) {

  private static final Comparator<Entry> ORDER =
      Comparator.comparing(Entry::name, String.CASE_INSENSITIVE_ORDER).thenComparing(Entry::name);

  public PluginRoster {
    entries = entries.stream().sorted(ORDER).toList();
  }

  /** The roster of {@code plugins}, in display order. */
  public static PluginRoster of(Collection<Entry> plugins) {
    return new PluginRoster(List.copyOf(plugins));
  }

  /** The line's lead-in, such as {@code "Plugins (12): "}. */
  public String heading() {
    return MessagesCopy.serverInfoPluginsHeading(entries.size());
  }

  /**
   * One enabled plugin.
   *
   * @param name the plugin's name
   * @param description its own description, or empty when it declares none
   */
  public record Entry(String name, String description) {

    public Entry {
      if (name.isBlank()) {
        throw new IllegalArgumentException("plugin name must not be blank");
      }
      description = description.strip();
    }

    /** The hover text: the plugin's description, or a note that it has none. */
    public String hover() {
      return description.isEmpty() ? MessagesCopy.serverInfoNoDescription() : description;
    }
  }
}
