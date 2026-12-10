package com.shepherdjerred.thestorm.core.commands;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.annotation.JsonPOJOBuilder;

/**
 * One root command in the catalog.
 *
 * <p>{@code page} is present exactly for player commands; {@code aliases} and {@code guide} may be
 * left out when a command has none. Every other key is required, and unknown keys fail.
 *
 * @param name the primary label, without {@code /}
 * @param aliases other labels that run the same command
 * @param category the in-game {@code /help} category id
 * @param page the docs slug under {@code commands/}, present only for player commands
 * @param audience whether players or only staff use it
 * @param summary one short sentence for {@code /help} and the command description
 * @param usage each form of the command and what it does
 * @param guide at most four short lines shown by {@code /<command> help}
 */
@JsonDeserialize(builder = CommandEntry.Builder.class)
public record CommandEntry(
    String name,
    List<String> aliases,
    String category,
    Optional<String> page,
    CommandAudience audience,
    String summary,
    List<CommandUsage> usage,
    List<String> guide) {

  /** A command label: lowercase letters, digits, {@code _}, {@code -} or a lone {@code ?}. */
  static final Pattern LABEL = Pattern.compile("[a-z0-9_-]+|\\?");

  static final Pattern SLUG = Pattern.compile("[a-z0-9]+(-[a-z0-9]+)*");

  static final int MAX_GUIDE_LINES = 4;

  static final int MAX_SUMMARY = 100;

  public CommandEntry {
    aliases = List.copyOf(aliases);
    usage = List.copyOf(usage);
    guide = List.copyOf(guide);
    requireLabel(name);
    aliases.forEach(CommandEntry::requireLabel);
    if (aliases.contains(name) || aliases.stream().distinct().count() != aliases.size())
      throw new IllegalArgumentException("aliases must be distinct and differ from name");
    if (!SLUG.matcher(category).matches())
      throw new IllegalArgumentException("category must be a lowercase slug");
    switch (audience) {
      case PLAYER -> {
        if (page.isEmpty()) throw new IllegalArgumentException("player commands need a page");
        if (!SLUG.matcher(page.orElseThrow()).matches())
          throw new IllegalArgumentException("page must be a lowercase slug");
      }
      case STAFF -> {
        if (page.isPresent()) throw new IllegalArgumentException("staff commands have no page");
      }
    }
    if (summary.isBlank() || summary.length() > MAX_SUMMARY)
      throw new IllegalArgumentException(
          "summary must be 1 to " + MAX_SUMMARY + " characters: " + summary);
    if (usage.isEmpty()) throw new IllegalArgumentException("usage must list at least one form");
    for (var line : usage) {
      if (!labels(name, aliases).contains(line.label()))
        throw new IllegalArgumentException(
            "usage '" + line.syntax() + "' must start with /" + name + " or an alias");
    }
    if (guide.size() > MAX_GUIDE_LINES)
      throw new IllegalArgumentException("guide has at most " + MAX_GUIDE_LINES + " lines");
    if (guide.stream().anyMatch(String::isBlank))
      throw new IllegalArgumentException("guide lines must not be blank");
  }

  /** The name followed by every alias. */
  public List<String> labels() {
    return labels(name, aliases);
  }

  private static List<String> labels(String name, List<String> aliases) {
    var labels = new ArrayList<String>(aliases.size() + 1);
    labels.add(name);
    labels.addAll(aliases);
    return List.copyOf(labels);
  }

  private static void requireLabel(String label) {
    if (!LABEL.matcher(label).matches())
      throw new IllegalArgumentException("'" + label + "' is not a lowercase command label");
  }

  /** Reads an entry, allowing {@code page}, {@code aliases} and {@code guide} to be left out. */
  @JsonPOJOBuilder(withPrefix = "")
  public static final class Builder {
    private @Nullable String name;
    private List<String> aliases = List.of();
    private @Nullable String category;
    private @Nullable String page;
    private @Nullable CommandAudience audience;
    private @Nullable String summary;
    private @Nullable List<CommandUsage> usage;
    private List<String> guide = List.of();

    public Builder name(String value) {
      name = present("name", value);
      return this;
    }

    public Builder aliases(List<String> value) {
      aliases = present("aliases", value);
      return this;
    }

    public Builder category(String value) {
      category = present("category", value);
      return this;
    }

    public Builder page(String value) {
      page = present("page", value);
      return this;
    }

    public Builder audience(CommandAudience value) {
      audience = present("audience", value);
      return this;
    }

    public Builder summary(String value) {
      summary = present("summary", value);
      return this;
    }

    public Builder usage(List<CommandUsage> value) {
      usage = present("usage", value);
      return this;
    }

    public Builder guide(List<String> value) {
      guide = present("guide", value);
      return this;
    }

    public CommandEntry build() {
      return new CommandEntry(
          required("name", name),
          aliases,
          required("category", category),
          Optional.ofNullable(page),
          required("audience", audience),
          required("summary", summary),
          required("usage", usage),
          guide);
    }

    static <T> T present(String key, @Nullable T value) {
      if (value == null) throw new IllegalArgumentException(key + " must not be null");
      return value;
    }

    static <T> T required(String key, @Nullable T value) {
      if (value == null) throw new IllegalArgumentException("missing required key '" + key + "'");
      return value;
    }
  }
}
