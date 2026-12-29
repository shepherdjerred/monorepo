package com.shepherdjerred.thestorm.messages.config;

import com.shepherdjerred.thestorm.messages.domain.ReleaseFeed;
import java.net.URI;
import java.time.LocalDate;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;

/**
 * {@code plugins/TheStorm/updates.yml}. Strict YAML representation of the shared release catalog.
 */
public record UpdatesConfig(int schemaVersion, Defaults defaults, List<Release> releases) {

  public UpdatesConfig {
    if (schemaVersion != 1) {
      throw new IllegalArgumentException("Unsupported updates.yml schemaVersion: " + schemaVersion);
    }
    releases = List.copyOf(releases);
    if (releases.isEmpty()) {
      throw new IllegalArgumentException("updates.yml must contain at least one release");
    }
    var seen = new HashSet<String>();
    LocalDate previousDate = null;
    for (var release : releases) {
      if (!seen.add(release.meta().id())) {
        throw new IllegalArgumentException("Duplicate release id: " + release.meta().id());
      }
      var date = LocalDate.parse(release.meta().date());
      if (previousDate != null && date.isAfter(previousDate)) {
        throw new IllegalArgumentException(
            "Releases must be ordered newest-first: "
                + release.meta().date()
                + " after "
                + previousDate);
      }
      previousDate = date;
    }
  }

  public ReleaseFeed toFeed() {
    var domainDefaults =
        new ReleaseFeed.Defaults(
            new ReleaseFeed.DisplayWindows(
                defaults.display().motdDays(),
                defaults.display().tabDays(),
                defaults.display().joinDays()),
            new ReleaseFeed.DeliveryWindows(
                defaults.delivery().mailDays(),
                defaults.delivery().tipDays(),
                defaults.delivery().redditDays()));
    var domainReleases =
        releases.stream()
            .map(release ->
                new ReleaseFeed.Release(
                    new ReleaseFeed.Meta(
                        release.meta().id(),
                        LocalDate.parse(release.meta().date()),
                        release.meta().headline(),
                        release.meta().url()),
                    new ReleaseFeed.InGame(
                        new ReleaseFeed.Banners(
                            release.inGame().banners().motdLine(),
                            release.inGame().banners().tabLine(),
                            release.inGame().banners().joinLine()),
                        new ReleaseFeed.MailCopy(
                            release.inGame().mail().enabled(), release.inGame().mail().body()),
                        release.inGame().tips().stream()
                            .map(tip ->
                                new ReleaseFeed.Tip(
                                    tip.text(),
                                    tip.expiresAt().isBlank()
                                        ? Optional.empty()
                                        : Optional.of(LocalDate.parse(tip.expiresAt()))))
                            .toList()),
                    release.content().sections().stream()
                        .map(section ->
                            new ReleaseFeed.Section(
                                section.title(),
                                section.bullets().stream()
                                    .map(bullet ->
                                        new ReleaseFeed.Bullet(bullet.text(), bullet.sub()))
                                    .toList()))
                        .toList()))
            .toList();
    return new ReleaseFeed(domainDefaults, domainReleases);
  }

  public record DisplayDefaults(int motdDays, int tabDays, int joinDays) {
    public DisplayDefaults {
      requirePositive(motdDays, "defaults.display.motdDays");
      requirePositive(tabDays, "defaults.display.tabDays");
      requirePositive(joinDays, "defaults.display.joinDays");
    }
  }

  public record DeliveryDefaults(int mailDays, int tipDays, int redditDays) {
    public DeliveryDefaults {
      requirePositive(mailDays, "defaults.delivery.mailDays");
      requirePositive(tipDays, "defaults.delivery.tipDays");
      requirePositive(redditDays, "defaults.delivery.redditDays");
    }
  }

  public record Defaults(DisplayDefaults display, DeliveryDefaults delivery) {}

  public record Meta(String id, String date, String headline, String url) {
    public Meta {
      requireText(id, "meta.id");
      LocalDate.parse(date);
      requireText(headline, "meta.headline");
      requireHttps(url, "meta.url");
    }
  }

  public record Banners(String motdLine, String tabLine, String joinLine) {
    public Banners {
      requireText(motdLine, "inGame.banners.motdLine");
      requireText(tabLine, "inGame.banners.tabLine");
      requireText(joinLine, "inGame.banners.joinLine");
    }
  }

  public record Mail(boolean enabled, String body) {
    public Mail {
      requireText(body, "inGame.mail.body");
      if (body.length() > 2000) {
        throw new IllegalArgumentException("inGame.mail.body exceeds 2000 characters");
      }
    }
  }

  public record Tip(String text, String expiresAt) {
    public Tip {
      requireText(text, "inGame.tips[].text");
      if (!expiresAt.isBlank()) {
        LocalDate.parse(expiresAt);
      }
    }
  }

  public record InGame(Banners banners, Mail mail, List<Tip> tips) {
    public InGame {
      tips = List.copyOf(tips);
    }
  }

  public record Media(String type, String url, String caption, String section) {
    public Media {
      if (!("image".equals(type) || "video".equals(type))) {
        throw new IllegalArgumentException("content.media[].type must be image or video: " + type);
      }
      requireHttps(url, "content.media[].url");
      requireText(caption, "content.media[].caption");
    }
  }

  public record Bullet(String text, List<String> sub) {
    public Bullet {
      requireText(text, "content.sections[].bullets[].text");
      sub = List.copyOf(sub);
      sub.forEach(line -> requireText(line, "content.sections[].bullets[].sub"));
    }
  }

  public record Section(String title, List<Bullet> bullets) {
    public Section {
      requireText(title, "content.sections[].title");
      bullets = List.copyOf(bullets);
      if (bullets.isEmpty()) {
        throw new IllegalArgumentException("content.sections[].bullets must not be empty");
      }
    }
  }

  public record Content(List<Media> media, String mediaWaiver, List<Section> sections) {
    public Content {
      media = List.copyOf(media);
      if (media.isEmpty() && mediaWaiver.isBlank()) {
        throw new IllegalArgumentException(
            "Release must provide content.media[] or a non-empty mediaWaiver");
      }
      sections = List.copyOf(sections);
      if (sections.isEmpty()) {
        throw new IllegalArgumentException("Release must list at least one content.section");
      }
    }
  }

  public record Promotion(List<String> redditBullets) {
    public Promotion {
      redditBullets = List.copyOf(redditBullets);
      if (redditBullets.isEmpty()) {
        throw new IllegalArgumentException(
            "distribution.promotion.redditBullets must not be empty");
      }
      redditBullets.forEach(bullet -> requireText(bullet, "distribution.promotion.redditBullets"));
    }
  }

  public record DocsChecked(boolean website, boolean inGameBooks, String notes) {
    public DocsChecked {
      if (!website || !inGameBooks) {
        throw new IllegalArgumentException(
            "review.docsChecked website and inGameBooks must be true");
      }
      requireText(notes, "review.docsChecked.notes");
    }
  }

  public record AffectedPlayersMailed(String status, String notes) {
    public AffectedPlayersMailed {
      if (!("none-affected".equals(status)
          || "general-update-letter".equals(status)
          || "targeted-and-general".equals(status))) {
        throw new IllegalArgumentException("Unknown affectedPlayersMailed.status: " + status);
      }
      requireText(notes, "review.affectedPlayersMailed.notes");
    }
  }

  public record CheckedNote(boolean checked, String notes) {
    public CheckedNote {
      if (!checked) {
        throw new IllegalArgumentException("review check must be true");
      }
      requireText(notes, "review.notes");
    }
  }

  public record Review(
      DocsChecked docsChecked,
      AffectedPlayersMailed affectedPlayersMailed,
      CheckedNote crossSystemImpact,
      CheckedNote systemEffects) {}

  public record Distribution(Promotion promotion, Review review) {}

  public record Release(Meta meta, InGame inGame, Content content, Distribution distribution) {}

  private static void requirePositive(int value, String field) {
    if (value <= 0) {
      throw new IllegalArgumentException(field + " must be positive: " + value);
    }
  }

  private static void requireText(String value, String field) {
    if (value.isBlank()) {
      throw new IllegalArgumentException(field + " must not be blank");
    }
  }

  private static void requireHttps(String value, String field) {
    var uri = URI.create(value);
    if (!"https".equals(uri.getScheme()) || uri.getHost() == null) {
      throw new IllegalArgumentException(field + " must be an https:// URL: " + value);
    }
  }
}
