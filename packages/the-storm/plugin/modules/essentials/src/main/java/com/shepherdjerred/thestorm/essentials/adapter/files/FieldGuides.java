package com.shepherdjerred.thestorm.essentials.adapter.files;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.essentials.domain.kit.BookContent;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.regex.Pattern;

/** The published guide text and topic links, shared with the documentation site. */
public record FieldGuides(List<Topic> topics) {

  private static final String RESOURCE = "/guides/field-guides.yml";
  private static final int TOPICS_PER_INDEX_PAGE = 7;
  private static final int LINKS_PER_TOPIC_PAGE = 3;
  private static final Pattern TOPIC_ID = Pattern.compile("[a-z0-9]+(?:-[a-z0-9]+)*");
  private static final Pattern DOC_PATH = Pattern.compile("/(?:[a-z0-9_-]+/)+");

  public FieldGuides {
    topics = List.copyOf(topics);
    if (topics.isEmpty() || topics.size() > TOPICS_PER_INDEX_PAGE) {
      throw new IllegalArgumentException(
          "the guide index must have 1-" + TOPICS_PER_INDEX_PAGE + " topics");
    }
    if (topics.stream().map(Topic::id).distinct().count() != topics.size()) {
      throw new IllegalArgumentException("duplicate guide topic");
    }
  }

  /** Loads the guide catalog from the plugin jar during module enable. */
  public static FieldGuides load() {
    try (var stream = FieldGuides.class.getResourceAsStream(RESOURCE)) {
      if (stream == null) {
        throw new IllegalStateException("Missing " + RESOURCE);
      }
      var yaml = new String(stream.readAllBytes(), StandardCharsets.UTF_8);
      return StrictYaml.parse(RESOURCE, yaml, FieldGuides.class)
          .fold(
              guides -> guides,
              problems -> {
                throw new IllegalStateException("Invalid " + RESOURCE + ": " + problems);
              });
    } catch (IOException failure) {
      throw new UncheckedIOException("Cannot read " + RESOURCE, failure);
    }
  }

  /** One topic, with plain-text book pages and links to the full guides. */
  public record Topic(String id, String title, List<String> pages, List<Link> links) {
    public Topic {
      if (!TOPIC_ID.matcher(id).matches() || id.equals("help") || id.equals("list")) {
        throw new IllegalArgumentException("invalid guide topic id: " + id);
      }
      if (title.isBlank() || title.length() > BookContent.MAX_TITLE_LENGTH) {
        throw new IllegalArgumentException("invalid book title for " + id);
      }
      pages = List.copyOf(pages);
      if (pages.isEmpty()
          || pages.size() > BookContent.MAX_PAGES
          || pages.stream().anyMatch(String::isBlank)) {
        throw new IllegalArgumentException("invalid book pages for " + id);
      }
      links = List.copyOf(links);
      if (links.isEmpty() || links.size() > LINKS_PER_TOPIC_PAGE) {
        throw new IllegalArgumentException("invalid documentation links for " + id);
      }
    }
  }

  /** A link to an existing page on the player documentation site. */
  public record Link(String label, String path) {
    public Link {
      if (label.isBlank() || !DOC_PATH.matcher(path).matches()) {
        throw new IllegalArgumentException("invalid documentation link: " + path);
      }
    }
  }
}
