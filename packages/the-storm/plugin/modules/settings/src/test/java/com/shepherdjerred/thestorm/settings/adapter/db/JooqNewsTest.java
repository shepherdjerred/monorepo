package com.shepherdjerred.thestorm.settings.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.players.AccessSupport;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Area;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Operation;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Snapshot;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Target;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Outcome;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Receipt;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Request;
import com.shepherdjerred.thestorm.settings.app.News;
import com.shepherdjerred.thestorm.settings.app.News.Mode;
import com.shepherdjerred.thestorm.settings.app.News.Section;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqNewsTest {
  @TempDir Path directory;
  private final UUID viewer = UUID.randomUUID();
  private final UUID other = UUID.randomUUID();
  private final UUID town = UUID.randomUUID();

  @Test
  void cursorsNeverGoBackAndLoginDoesNotRepeatAfterRestart() throws Exception {
    try (var db = open()) {
      var store = new JooqNews(db);
      await(
          store.publish(
              List.of(
                  item(News.EVERYONE, Section.SERVER, "old"),
                  item(viewer, Section.TOWNS, "one"),
                  item(viewer, Section.TOWNS, "two"),
                  item(News.EVERYONE, Section.SERVER, "current"),
                  item(other, Section.FRIENDS, "private"))));
      var inbox = await(store.inbox(viewer));
      assertThat(inbox.visible(true, entry -> entry.town().isEmpty()))
          .extracting(News::detail)
          .containsExactly("current");
      var delivered = inbox.visible(true, entry -> true);
      assertThat(delivered).extracting(News::detail).containsExactly("current", "two", "one");
      await(store.seen(viewer, delivered));
      await(store.seen(viewer, List.of(delivered.getLast())));
      assertThat(await(store.inbox(viewer)).visible(true, entry -> true)).isEmpty();
    }
    try (var db = open()) {
      var store = new JooqNews(db);
      assertThat(await(store.inbox(viewer)).visible(true, entry -> true)).isEmpty();
      await(store.mode(viewer, Section.TOWNS, Mode.IMPORTANT));
      await(store.publish(List.of(item(viewer, Section.TOWNS, "minor"))));
      var inbox = await(store.inbox(viewer));
      assertThat(inbox.visible(true, entry -> true)).isEmpty();
      assertThat(inbox.visible(false, entry -> true)).extracting(News::detail).contains("minor");
    }
  }

  @Test
  void receiptsAreScopedAndSurviveAnInterruptedOperation() throws Exception {
    var target =
        new Target(Area.LOCK, viewer, new AccessSupport.Account(other, "Frog"), "selected");
    var request = new Request(UUID.randomUUID(), "Zara", "case 428", Operation.REVOKE);
    var change =
        new Snapshot(
            target, "west chest", new AccessSupport.Change("direct and town", "town"), "opaque");
    var receipt = new Receipt(UUID.randomUUID(), request, change, Instant.EPOCH);
    try (var db = open()) {
      await(new JooqSupport(db).start(receipt));
    }
    try (var db = open()) {
      var store = new JooqNews(db);
      var support = new JooqSupport(db);
      assertThat(await(support.history(viewer, Area.LOCK)).getFirst().outcome())
          .isEqualTo(Outcome.PENDING);
      assertThat(await(support.history(other, Area.LOCK))).isEmpty();
      assertThat(await(support.history(viewer, Area.FRIEND))).isEmpty();
      assertThat(await(store.inbox(viewer)).entries()).isEmpty();
      await(store.mode(viewer, Section.ACCESS, Mode.OFF));
      await(support.finish(receipt, Outcome.SAVED));
      var row = await(support.history(viewer, Area.LOCK)).getFirst();
      assertThat(row.outcome()).isEqualTo(Outcome.SAVED);
      assertThat(row.grant().after()).isEqualTo("town");
      assertThat(row.approval().reason()).isEqualTo("case 428");
      var required = await(store.inbox(viewer)).visible(true, entry -> true);
      assertThat(required).hasSize(1);
      assertThat(required.getFirst().detail())
          .contains(receipt.id().toString())
          .doesNotContain("opaque", "428");
      await(store.seen(viewer, required));
      assertThat(await(store.inbox(viewer)).visible(true, entry -> true)).isEmpty();
    }
  }

  @Test
  void onlineStaffReceiptRemainsInHistoryWithoutRepeatingAtLogin() throws Exception {
    var target = new Target(Area.FRIEND, viewer, new AccessSupport.Account(other, "Frog"), "pair");
    var request = new Request(UUID.randomUUID(), "Zara", "misclick", Operation.REVOKE);
    var change =
        new Snapshot(target, "pair", new AccessSupport.Change("friends", "removed"), "opaque");
    var receipt = new Receipt(UUID.randomUUID(), request, change, Instant.EPOCH);
    try (var db = open()) {
      var support =
          new JooqSupport(
              db,
              Runnable::run,
              (owner, detail) -> owner.equals(viewer) && detail.contains(receipt.id().toString()));
      await(support.start(receipt));
      await(support.finish(receipt, Outcome.SAVED));
    }
    try (var db = open()) {
      var inbox = await(new JooqNews(db).inbox(viewer));
      assertThat(inbox.visible(true, entry -> true)).isEmpty();
      assertThat(inbox.visible(false, entry -> true)).hasSize(1);
    }
  }

  @Test
  void aNationInvitationKeepsItsAudienceKeyAcrossRestart() throws Exception {
    var group = Optional.of(UUID.randomUUID());
    var invite =
        new News(
            0,
            new News.Audience(viewer, Optional.of(town), true),
            new News.Delivery(Section.TOWNS, true, false, false),
            new News.Message(other, "Islands", Instant.EPOCH, group));
    try (var db = open()) {
      await(new JooqNews(db).publish(List.of(invite)));
    }
    try (var db = open()) {
      var inbox = await(new JooqNews(db).inbox(viewer));
      assertThat(
              inbox.visible(
                  true, entry -> entry.managers() && entry.message().nation().equals(group)))
          .hasSize(1);
      assertThat(inbox.visible(false, entry -> false)).isEmpty();
    }
  }

  private News item(UUID recipient, Section section, String detail) {
    var group = section == Section.TOWNS ? Optional.of(town) : Optional.<UUID>empty();
    return new News(
        0,
        new News.Audience(recipient, group, false),
        new News.Delivery(section, false, false, false),
        new News.Message(other, detail, Instant.EPOCH));
  }

  private StormDatabase open() {
    var db = StormDatabase.open(directory.resolve("settings.db"));
    db.migrate("settings", getClass().getClassLoader());
    return db;
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(10, TimeUnit.SECONDS);
  }
}
