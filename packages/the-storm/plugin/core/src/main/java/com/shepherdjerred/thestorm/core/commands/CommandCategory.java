package com.shepherdjerred.thestorm.core.commands;

import java.util.Optional;
import org.jspecify.annotations.Nullable;
import tools.jackson.databind.annotation.JsonDeserialize;
import tools.jackson.databind.annotation.JsonPOJOBuilder;

/**
 * A {@code /help} category.
 *
 * @param id the {@code /help <id>} topic
 * @param title the heading
 * @param summary one line for the {@code /help} overview
 * @param page the docs slug under {@code commands/} that the category links to; only the staff
 *     category has none
 */
@JsonDeserialize(builder = CommandCategory.Builder.class)
public record CommandCategory(String id, String title, String summary, Optional<String> page) {

  /** The category every staff command belongs to, and no player command does. */
  public static final String STAFF = "staff";

  public CommandCategory {
    if (!CommandEntry.SLUG.matcher(id).matches())
      throw new IllegalArgumentException("id must be a lowercase slug");
    if (title.isBlank() || summary.isBlank())
      throw new IllegalArgumentException("title and summary must not be blank");
    if (STAFF.equals(id) == page.isPresent())
      throw new IllegalArgumentException(
          "every category except staff links a docs page, and staff links none");
    if (page.isPresent() && !CommandEntry.SLUG.matcher(page.orElseThrow()).matches())
      throw new IllegalArgumentException("page must be a lowercase slug");
  }

  /** Reads a category, allowing {@code page} to be left out for the staff category. */
  @JsonPOJOBuilder(withPrefix = "")
  public static final class Builder {
    private @Nullable String id;
    private @Nullable String title;
    private @Nullable String summary;
    private @Nullable String page;

    public Builder id(String value) {
      id = CommandEntry.Builder.present("id", value);
      return this;
    }

    public Builder title(String value) {
      title = CommandEntry.Builder.present("title", value);
      return this;
    }

    public Builder summary(String value) {
      summary = CommandEntry.Builder.present("summary", value);
      return this;
    }

    public Builder page(String value) {
      page = CommandEntry.Builder.present("page", value);
      return this;
    }

    public CommandCategory build() {
      return new CommandCategory(
          CommandEntry.Builder.required("id", id),
          CommandEntry.Builder.required("title", title),
          CommandEntry.Builder.required("summary", summary),
          Optional.ofNullable(page));
    }
  }
}
