package com.shepherdjerred.thestorm.messages.domain;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Pure release-notes catalog and freshness queries. All time lookups take {@link LocalDate} or
 * {@link Instant} from {@code ModuleContext.time()} in Pacific time.
 */
public record ReleaseFeed(Defaults defaults, List<Release> releases) {

  public static final ZoneId PACIFIC = ZoneId.of("America/Los_Angeles");

  public ReleaseFeed {
    releases = List.copyOf(releases);
  }

  public record DisplayWindows(int motdDays, int tabDays, int joinDays) {}

  public record DeliveryWindows(int mailDays, int tipDays, int redditDays) {}

  public record Defaults(DisplayWindows display, DeliveryWindows delivery) {}

  public record Meta(String id, LocalDate date, String headline, String url) {}

  public record Banners(String motdLine, String tabLine, String joinLine) {}

  public record MailCopy(boolean enabled, String body) {}

  public record Tip(String text, Optional<LocalDate> expiresAt) {}

  public record InGame(Banners banners, MailCopy mail, List<Tip> tips) {
    public InGame {
      tips = List.copyOf(tips);
    }
  }

  public record Bullet(String text, List<String> sub) {
    public Bullet {
      sub = List.copyOf(sub);
    }
  }

  public record Section(String title, List<Bullet> bullets) {
    public Section {
      bullets = List.copyOf(bullets);
    }
  }

  public record Release(Meta meta, InGame inGame, List<Section> sections) {

    public Release {
      sections = List.copyOf(sections);
    }

    public String id() {
      return meta.id();
    }

    public LocalDate date() {
      return meta.date();
    }

    public String headline() {
      return meta.headline();
    }

    public String url() {
      return meta.url();
    }

    public String motdLine() {
      return inGame.banners().motdLine();
    }

    public String tabLine() {
      return inGame.banners().tabLine();
    }

    public String joinLine() {
      return inGame.banners().joinLine();
    }

    public MailCopy mail() {
      return inGame.mail();
    }

    public List<Tip> tips() {
      return inGame.tips();
    }

    /** Deterministic UUID so {@code Letters.post} delivers at most once per player per release. */
    public UUID letterId() {
      return UUID.nameUUIDFromBytes(("storm-update:" + meta.id()).getBytes(StandardCharsets.UTF_8));
    }
  }

  public static LocalDate pacificDate(Instant instant) {
    return instant.atZone(PACIFIC).toLocalDate();
  }

  public Optional<Release> latest() {
    return releases.isEmpty() ? Optional.empty() : Optional.of(releases.getFirst());
  }

  public Optional<Release> find(String id) {
    return releases.stream().filter(release -> release.id().equals(id)).findFirst();
  }

  public List<Release> recent(int limit) {
    return releases.stream().limit(Math.max(0, limit)).toList();
  }

  public Optional<Release> latestFreshMotd(LocalDate today) {
    return latest()
        .filter(release -> isFresh(release.date(), today, defaults.display().motdDays()));
  }

  public Optional<Release> latestFreshTab(LocalDate today) {
    return latest().filter(release -> isFresh(release.date(), today, defaults.display().tabDays()));
  }

  public Optional<Release> latestFreshJoin(LocalDate today) {
    return latest()
        .filter(release -> isFresh(release.date(), today, defaults.display().joinDays()));
  }

  public Optional<Release> latestFreshMail(LocalDate today) {
    return latest()
        .filter(release -> release.mail().enabled())
        .filter(release -> isFresh(release.date(), today, defaults.delivery().mailDays()));
  }

  public List<String> activeTips(LocalDate today) {
    var active = new ArrayList<String>();
    for (var release : releases) {
      for (var tip : release.tips()) {
        boolean fresh =
            tip.expiresAt()
                .map(expires -> !today.isBefore(release.date()) && !today.isAfter(expires))
                .orElseGet(() -> isFresh(release.date(), today, defaults.delivery().tipDays()));
        if (fresh) {
          active.add(tip.text());
        }
      }
    }
    return List.copyOf(active);
  }

  private static boolean isFresh(LocalDate releaseDate, LocalDate today, int maxDays) {
    long age = ChronoUnit.DAYS.between(releaseDate, today);
    return age >= 0 && age <= maxDays;
  }
}
