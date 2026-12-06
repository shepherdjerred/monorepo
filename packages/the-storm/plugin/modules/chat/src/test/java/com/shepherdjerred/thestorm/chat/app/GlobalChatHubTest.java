package com.shepherdjerred.thestorm.chat.app;

import static com.shepherdjerred.thestorm.chat.app.Fixtures.ALICE;
import static com.shepherdjerred.thestorm.chat.app.Fixtures.ALICE_SPEAKS;
import static com.shepherdjerred.thestorm.chat.app.Fixtures.CONFIG;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.chat.domain.ChannelKey;
import com.shepherdjerred.thestorm.chat.domain.ChatDenial;
import com.shepherdjerred.thestorm.core.result.Result;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

final class GlobalChatHubTest {

  private final Fixtures.Clock clock = new Fixtures.Clock();
  private final ChatExtensions extensions = new ChatExtensions();
  private final ChatService service =
      new ChatService(CONFIG, new Fixtures.RecordingStore(), clock, extensions);
  private final List<String> delivered = new ArrayList<>();
  private final List<RuntimeException> failures = new ArrayList<>();
  private final GlobalChatHub hub =
      new GlobalChatHub(service, delivered::add, clock, failures::add);

  private OutgoingLine line(ChannelKey channel, String text) {
    return switch (service.prepare(ALICE_SPEAKS, channel, text)) {
      case Result.Ok<OutgoingLine, List<ChatDenial>>(var line) -> line;
      case Result.Err<OutgoingLine, List<ChatDenial>>(var denials) ->
          throw new AssertionError(denials.toString());
    };
  }

  @Test
  void publishesOnlyGlobalLines() {
    var lines = new ArrayList<ChatLine>();
    hub.subscribe(lines::add);

    hub.published(line(ChannelKey.WAR, "fight me"));
    hub.published(line(ChannelKey.GLOBAL, "hello"));

    assertThat(lines)
        .containsExactly(
            new ChatLine(clock.instant(), new ChatAuthor.InGame(ALICE, "Alice"), "hello"));
  }

  @Test
  void channelSubscriptionsReceiveOnlySubscribedChannelsAndPreserveSubmissionId() {
    extensions.registerMembership(
        ChatChannel.TEAM, speaker -> java.util.Optional.of(java.util.Set.of(speaker)));
    extensions.registerMembership(
        ChatChannel.DEAD, speaker -> java.util.Optional.of(java.util.Set.of(speaker)));
    extensions.registerMembership(
        ChatChannel.TOWN, speaker -> java.util.Optional.of(java.util.Set.of(speaker)));

    var globalOnly = new ArrayList<ChatLine>();
    var bridged = new ArrayList<ChatLine>();
    hub.subscribe(globalOnly::add);
    hub.subscribe(
        java.util.Set.of(ChatChannel.GLOBAL, ChatChannel.WAR, ChatChannel.TEAM, ChatChannel.DEAD),
        bridged::add);

    var teamSubmission = java.util.UUID.randomUUID();
    hub.published(line(ChannelKey.GLOBAL, "global line"));
    hub.published(line(ChannelKey.WAR, "war line"));
    hub.published(
        line(ChannelKey.TEAM, "team line")
            .withPublication(
                new com.shepherdjerred.thestorm.core.safety.ContentPublication.Context(
                    java.util.Optional.of(teamSubmission), true)));
    hub.published(line(ChannelKey.DEAD, "dead line"));
    hub.published(line(ChannelKey.TOWN, "town secret"));

    assertThat(globalOnly).extracting(ChatLine::text).containsExactly("global line");
    assertThat(bridged)
        .extracting(ChatLine::channel, ChatLine::text)
        .containsExactly(
            org.assertj.core.groups.Tuple.tuple(ChatChannel.GLOBAL, "global line"),
            org.assertj.core.groups.Tuple.tuple(ChatChannel.WAR, "war line"),
            org.assertj.core.groups.Tuple.tuple(ChatChannel.TEAM, "team line"),
            org.assertj.core.groups.Tuple.tuple(ChatChannel.DEAD, "dead line"));
    assertThat(bridged.get(2).submissionId()).contains(teamSubmission);
  }

  @Test
  void publicationCapturesScreeningModeAndRestoresItAfterDelivery() {
    var lines = new ArrayList<ChatLine>();
    hub.subscribe(lines::add);
    com.shepherdjerred.thestorm.core.safety.ContentPublication.deliver(
        true,
        () -> {
          hub.published(line(ChannelKey.GLOBAL, "screened"));
          return "delivered";
        });
    var submissionId = java.util.UUID.randomUUID();
    hub.published(
        line(ChannelKey.GLOBAL, "optimistic")
            .withPublication(
                new com.shepherdjerred.thestorm.core.safety.ContentPublication.Context(
                    java.util.Optional.of(submissionId), true)));
    hub.published(line(ChannelKey.GLOBAL, "legacy"));
    assertThat(lines).extracting(ChatLine::screened).containsExactly(true, true, false);
    assertThat(lines)
        .extracting(ChatLine::submissionId)
        .containsExactly(
            java.util.Optional.empty(),
            java.util.Optional.of(submissionId),
            java.util.Optional.empty());
  }

  @Test
  void failedPublicationCannotLeakItsModeIntoLaterChat() {
    assertThatThrownBy(() ->
            com.shepherdjerred.thestorm.core.safety.ContentPublication.deliver(
                true,
                () -> {
                  throw new IllegalStateException("native publication failed");
                }))
        .isInstanceOf(IllegalStateException.class);
    assertThat(com.shepherdjerred.thestorm.core.safety.ContentPublication.screened()).isFalse();
  }

  @Test
  void emotesAreNotPublished() {
    var lines = new ArrayList<ChatLine>();
    hub.subscribe(lines::add);

    switch (service.prepareEmote(ALICE_SPEAKS, "waves")) {
      case Result.Ok<OutgoingLine, List<ChatDenial>>(var line) -> hub.published(line);
      case Result.Err<OutgoingLine, List<ChatDenial>>(var denials) ->
          throw new AssertionError(denials.toString());
    }

    assertThat(lines).isEmpty();
  }

  @Test
  void cancelledSubscriptionsStopReceiving() {
    var lines = new ArrayList<ChatLine>();
    var subscription = hub.subscribe(lines::add);

    subscription.cancel();
    hub.published(line(ChannelKey.GLOBAL, "hello"));

    assertThat(lines).isEmpty();
  }

  @Test
  void relaysExternalMessagesEscapedAndTellsListeners() {
    service.load().join();
    var lines = new ArrayList<ChatLine>();
    hub.subscribe(lines::add);

    hub.broadcastExternal("D", "bob", "  <red>hi\n");

    assertThat(delivered).containsExactly("[D][bob]: \\<red>hi");
    assertThat(lines)
        .containsExactly(
            new ChatLine(clock.instant(), new ChatAuthor.External("D", "bob"), "<red>hi"));
  }

  @Test
  void blankExternalMessagesAreABug() {
    service.load().join();
    assertThatThrownBy(() -> hub.broadcastExternal("D", "bob", " §a "))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(delivered).isEmpty();
  }

  @Test
  void externalMessagesWaitForStoredState() {
    var lines = new ArrayList<ChatLine>();
    hub.subscribe(lines::add);

    hub.broadcastExternal("D", "bob", "hello");

    assertThat(delivered).isEmpty();
    assertThat(lines).isEmpty();
  }

  @Test
  void aFailingListenerDoesNotStopTheOthers() {
    var lines = new ArrayList<ChatLine>();
    hub.subscribe(line -> {
      throw new IllegalStateException("bridge down");
    });
    hub.subscribe(lines::add);

    hub.published(line(ChannelKey.GLOBAL, "hello"));

    assertThat(lines).hasSize(1);
    assertThat(failures).singleElement().extracting(Throwable::getMessage).isEqualTo("bridge down");
  }

  @Test
  void broadcastsAsPlayerWithGlobalFormatAndScreenedInGameAuthor() {
    service.load().join();
    var playerLines = new ArrayList<OutgoingLine>();
    var customHub =
        new GlobalChatHub(
            service,
            new ChatOutput() {
              @Override
              public void deliverExternal(String miniMessage) {
                delivered.add(miniMessage);
              }

              @Override
              public void deliverPlayerLine(OutgoingLine line) {
                playerLines.add(line);
              }
            },
            clock,
            failures::add);
    var lines = new ArrayList<ChatLine>();
    customHub.subscribe(lines::add);

    customHub.broadcastAsPlayer(ALICE, "XiguaJerred", "hey welcome to the storm!");

    assertThat(playerLines).hasSize(1);
    assertThat(service.render(playerLines.getFirst()))
        .isEqualTo("[G][XiguaJerred]: hey welcome to the storm!");
    assertThat(lines)
        .containsExactly(
            new ChatLine(
                clock.instant(),
                new ChatAuthor.InGame(ALICE, "XiguaJerred"),
                "hey welcome to the storm!",
                true,
                java.util.Optional.empty(),
                ChatChannel.GLOBAL));
  }
}
