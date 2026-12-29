package com.shepherdjerred.thestorm.chat.app;

import static com.shepherdjerred.thestorm.chat.app.Fixtures.ALICE;
import static com.shepherdjerred.thestorm.chat.app.Fixtures.ALICE_SPEAKS;
import static com.shepherdjerred.thestorm.chat.app.Fixtures.BOB;
import static com.shepherdjerred.thestorm.chat.app.Fixtures.CAROL;
import static com.shepherdjerred.thestorm.chat.app.Fixtures.CONFIG;
import static com.shepherdjerred.thestorm.chat.app.Fixtures.STAFF_SPEAKS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.chat.domain.ChannelAccess;
import com.shepherdjerred.thestorm.chat.domain.ChannelKey;
import com.shepherdjerred.thestorm.chat.domain.ChatDenial;
import com.shepherdjerred.thestorm.chat.domain.ChatProfile;
import com.shepherdjerred.thestorm.chat.domain.Mute;
import com.shepherdjerred.thestorm.chat.domain.ProfileError;
import com.shepherdjerred.thestorm.core.result.Result;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class ChatServiceTest {

  private final Fixtures.Clock clock = new Fixtures.Clock();
  private final Fixtures.RecordingStore store = new Fixtures.RecordingStore();
  private final ChatExtensions extensions = new ChatExtensions();
  private final ChatService service = new ChatService(CONFIG, store, clock, extensions);

  @Test
  void muteStandingIsUnavailableUntilResetCompletes() {
    service.load().join();
    service.mute(ALICE, Duration.ofMinutes(5), "spam", "staff");
    var storage = new CompletableFuture<Void>();
    var reset = service.resetPlayer(ALICE, () -> storage);
    var otherStorage = new CompletableFuture<Void>();
    var otherReset = service.resetPlayer(ALICE, () -> otherStorage);
    assertThat(service.standingReady(ALICE)).isFalse();
    assertThat(service.standingReady(BOB)).isTrue();
    storage.complete(null);
    reset.join();
    assertThat(service.standingReady(ALICE)).isFalse();
    otherStorage.complete(null);
    otherReset.join();
    assertThat(service.standingReady(ALICE)).isTrue();
    assertThat(service.activeMute(ALICE)).isEmpty();
    assertThatThrownBy(() ->
        service.resetPlayer(
            ALICE,
            () -> {
              throw new IllegalStateException("failed");
            }));
    assertThat(service.standingReady(ALICE)).isTrue();
    assertThatThrownBy(() ->
        service
            .resetPlayer(
                ALICE, () -> CompletableFuture.failedFuture(new IllegalStateException("failed")))
            .join());
    assertThat(service.standingReady(ALICE)).isTrue();
  }

  @Test
  void lettersRespectIgnoresMutesPreferencesAndUnicodeLength() {
    service.load().join();
    var text = "😀".repeat(2000);
    var attempt =
        new MessagingPolicy.Attempt(
            ALICE, "Alice", false, false, BOB, text, new MessagingPolicy.LetterPolicy(2000, true));
    assertThat(service.letter(attempt).isOk()).isTrue();
    // The repeat window begins when the application accepts the letter, before async persistence.
    assertThat(service.letter(attempt).isOk()).isFalse();
    service.ignore(BOB, new ChatProfile.IgnoreTarget(ALICE, "Alice", false));
    assertThat(
            service
                .letter(
                    new MessagingPolicy.Attempt(
                        ALICE,
                        "Alice",
                        true,
                        true,
                        BOB,
                        "staff letter",
                        new MessagingPolicy.LetterPolicy(2000, true)))
                .isOk())
        .isFalse();
    service.unignore(BOB, ALICE);
    service.mute(ALICE, Duration.ofMinutes(5), "spam", "Carol");
    assertThat(
            service
                .letter(
                    new MessagingPolicy.Attempt(
                        ALICE,
                        "Alice",
                        false,
                        false,
                        BOB,
                        "different letter",
                        new MessagingPolicy.LetterPolicy(2000, true)))
                .isOk())
        .isFalse();
    service.unmute(ALICE, "Dave");
    service.storedIdentities(id ->
        id.equals(BOB)
            ? com.shepherdjerred.thestorm.chat.domain.Identity.fresh().toggleMessages()
            : com.shepherdjerred.thestorm.chat.domain.Identity.fresh());
    assertThat(service.letter(attempt).isOk()).isFalse();
  }

  private static final java.util.UUID DAVE =
      java.util.UUID.fromString("00000000-0000-0000-0000-00000000000d");

  private static MessagingPolicy.BatchAttempt batch(
      String text, MessagingPolicy.Addressee... addressees) {
    return new MessagingPolicy.BatchAttempt(
        new MessagingPolicy.Author(ALICE, "Alice", false, false), text, 2000, List.of(addressees));
  }

  private static MessagingPolicy.Addressee addressee(java.util.UUID id) {
    return new MessagingPolicy.Addressee(id, true);
  }

  private static MessagingPolicy.BatchVerdict verdict(
      Result<MessagingPolicy.BatchVerdict, String> result) {
    return switch (result) {
      case Result.Ok<MessagingPolicy.BatchVerdict, String>(var verdict) -> verdict;
      case Result.Err<MessagingPolicy.BatchVerdict, String>(var error) ->
          throw new AssertionError("expected a verdict but got: " + error);
    };
  }

  private static String refusal(Result<MessagingPolicy.BatchVerdict, String> result) {
    return switch (result) {
      case Result.Ok<MessagingPolicy.BatchVerdict, String>(var verdict) ->
          throw new AssertionError("expected a refusal but got: " + verdict);
      case Result.Err<MessagingPolicy.BatchVerdict, String>(var error) -> error;
    };
  }

  @Test
  void aBatchChecksIgnoresAndPreferencesPerRecipientAndTheSenderRulesOnce() {
    service.load().join();
    service.ignore(BOB, new ChatProfile.IgnoreTarget(ALICE, "Alice", false));
    service.storedIdentities(id ->
        id.equals(DAVE)
            ? com.shepherdjerred.thestorm.chat.domain.Identity.fresh().toggleMessages()
            : com.shepherdjerred.thestorm.chat.domain.Identity.fresh());
    var text = "hello everyone";

    var first =
        verdict(
            service.letterToMany(
                batch(text, addressee(BOB), addressee(CAROL), addressee(DAVE), addressee(ALICE))));

    assertThat(first.text()).isEqualTo(text);
    assertThat(first.deliverable()).containsExactly(CAROL);
    assertThat(first.refused()).containsExactly(BOB, DAVE);
    // One acceptance records one repeat window for the sender, however many recipients there are.
    assertThat(refusal(service.letterToMany(batch(text, addressee(CAROL)))))
        .contains("before repeating that letter");
  }

  @Test
  void aBatchToSeveralRecipientsIsNotRejectedAsARepeatOfItself() {
    service.load().join();
    var verdict =
        verdict(service.letterToMany(batch("same text", addressee(BOB), addressee(CAROL))));

    assertThat(verdict.deliverable()).containsExactly(BOB, CAROL);
    assertThat(verdict.refused()).isEmpty();
  }

  @Test
  void aBatchIsStoppedOnceByMuteBlankAndLengthRules() {
    service.load().join();
    assertThat(refusal(service.letterToMany(batch("   ", addressee(BOB), addressee(CAROL)))))
        .isEqualTo("Write some text for your letter.");
    assertThat(
            refusal(
                service.letterToMany(
                    new MessagingPolicy.BatchAttempt(
                        new MessagingPolicy.Author(ALICE, "Alice", false, false),
                        "😀".repeat(11),
                        10,
                        List.of(addressee(BOB))))))
        .isEqualTo("Your letter is longer than 10 characters.");
    service.mute(ALICE, Duration.ofMinutes(5), "spam", "Carol");
    assertThat(refusal(service.letterToMany(batch("hi", addressee(BOB), addressee(CAROL)))))
        .contains("You are muted");
  }

  @Test
  void pendingSingleLetterCompletionCannotOverwriteANewerBatchAcceptance() {
    service.load().join();
    var completion = new java.util.concurrent.CompletableFuture<Void>();
    assertThat(
            service
                .letter(
                    new MessagingPolicy.Attempt(
                        ALICE,
                        "Alice",
                        false,
                        false,
                        BOB,
                        "single A",
                        new MessagingPolicy.LetterPolicy(2000, true)))
                .isOk())
        .isTrue();
    var notified = completion.thenRun(() -> service.letterDelivered(ALICE, "single A"));
    verdict(service.letterToMany(batch("batch B", addressee(CAROL))));
    completion.complete(null);
    notified.join();
    assertThat(refusal(service.letterToMany(batch("batch B", addressee(CAROL)))))
        .contains("before repeating");
  }

  @Test
  void anUndeliverableBatchStillValidatesItsAuthorWithoutRecordingText() {
    service.load().join();
    service.ignore(BOB, new ChatProfile.IgnoreTarget(ALICE, "Alice", false));
    assertThat(refusal(service.letterToMany(batch("   ", addressee(BOB)))))
        .contains("Write some text");
    service.mute(ALICE, Duration.ofMinutes(5), "spam", "Carol");
    assertThat(refusal(service.letterToMany(batch("hello", addressee(BOB)))))
        .contains("You are muted");
    service.unmute(ALICE, "Dave");
    verdict(service.letterToMany(batch("hello", addressee(CAROL))));
    assertThat(refusal(service.letterToMany(batch("hello", addressee(BOB)))))
        .contains("before repeating");
  }

  @Test
  void aBatchNobodyCanReceiveDoesNotSpendTheSendersRepeatWindow() {
    service.load().join();
    service.ignore(BOB, new ChatProfile.IgnoreTarget(ALICE, "Alice", false));

    var nobody = verdict(service.letterToMany(batch("anyone there", addressee(BOB))));
    assertThat(nobody.deliverable()).isEmpty();
    assertThat(nobody.refused()).containsExactly(BOB);

    service.unignore(BOB, ALICE);
    assertThat(verdict(service.letterToMany(batch("anyone there", addressee(BOB)))).deliverable())
        .containsExactly(BOB);
  }

  @Test
  void offlineMailPreferenceIsAppliedOnlyWhenIdentityRolloutIsEnabled() {
    service.load().join();
    service.storedIdentities(
        id -> com.shepherdjerred.thestorm.chat.domain.Identity.fresh().toggleMessages());
    var attempt =
        new MessagingPolicy.Attempt(
            ALICE,
            "Alice",
            false,
            false,
            BOB,
            "mail",
            new MessagingPolicy.LetterPolicy(2000, false));

    assertThat(service.letter(attempt).isOk()).isTrue();
  }

  @Test
  void socialSpyPreferenceIsIndependentOfIdentityDisplayRollout() {
    service.identities(id -> com.shepherdjerred.thestorm.chat.domain.Identity.fresh());
    service.storedIdentities(
        id -> com.shepherdjerred.thestorm.chat.domain.Identity.fresh().toggleSpy());

    assertThat(service.socialSpy(ALICE)).isTrue();
  }

  private OutgoingLine sent(Result<OutgoingLine, List<ChatDenial>> result) {
    return switch (result) {
      case Result.Ok<OutgoingLine, List<ChatDenial>>(var line) -> line;
      case Result.Err<OutgoingLine, List<ChatDenial>>(var denials) ->
          throw new AssertionError("expected the message to send, got " + denials);
    };
  }

  @Test
  void newPlayersTalkInTheDefaultChannel() {
    assertThat(service.profile(ALICE)).isEqualTo(ChatProfile.fresh(ChannelKey.GLOBAL));
    assertThat(store.writes).isEmpty();
  }

  @Test
  void focusIsRememberedAndStored() {
    assertThat(service.focus(ALICE_SPEAKS, ChannelKey.WAR).isOk()).isTrue();

    assertThat(service.profile(ALICE).focus()).isEqualTo(ChannelKey.WAR);
    assertThat(store.profiles.get(ALICE)).isEqualTo(service.profile(ALICE));
  }

  @Test
  void staffChatNeedsStaff() {
    assertThat(service.focus(ALICE_SPEAKS, ChannelKey.STAFF))
        .isEqualTo(
            Result.err(new ChatDenial.NoAccess(ChannelKey.STAFF, ChannelAccess.NO_PERMISSION)));
    assertThat(service.focus(STAFF_SPEAKS, ChannelKey.STAFF).isOk()).isTrue();
  }

  @Test
  void townChatIsUnavailableUntilTownsRegister() {
    assertThat(service.access(ALICE_SPEAKS, ChannelKey.TOWN)).isEqualTo(ChannelAccess.UNAVAILABLE);
    assertThat(service.prepare(ALICE_SPEAKS, ChannelKey.TOWN, "hi"))
        .isEqualTo(
            Result.err(
                List.of(new ChatDenial.NoAccess(ChannelKey.TOWN, ChannelAccess.UNAVAILABLE))));

    extensions.registerTownMembership(
        speaker -> speaker.equals(ALICE) ? Optional.of(Set.of(ALICE, BOB)) : Optional.empty());

    assertThat(service.access(ALICE_SPEAKS, ChannelKey.TOWN)).isEqualTo(ChannelAccess.GRANTED);
    assertThat(service.access(STAFF_SPEAKS, ChannelKey.TOWN)).isEqualTo(ChannelAccess.NOT_A_MEMBER);
  }

  @org.junit.jupiter.params.ParameterizedTest
  @org.junit.jupiter.params.provider.EnumSource(
      value = ChatChannel.class,
      names = {"NATION", "TOWN"})
  void groupChatNeedsCurrentMembershipEvenAfterSelectingIt(ChatChannel channel) {
    var members = new java.util.HashSet<>(Set.of(ALICE, BOB));
    extensions.registerMembership(
        channel,
        speaker -> members.contains(speaker) ? Optional.of(Set.copyOf(members)) : Optional.empty());
    assertThat(service.focus(ALICE_SPEAKS, channel.key()).isOk()).isTrue();
    var line = sent(service.prepare(ALICE_SPEAKS, channel.key(), "the new bridge"));
    assertThat(line.members()).containsExactlyInAnyOrder(ALICE, BOB);
    assertThat(service.receives(line, BOB, false)).isTrue();
    assertThat(service.receives(line, CAROL, true)).isFalse();
    members.remove(BOB);
    // Town snapshots the audience when sending. Nations also recheck on delivery.
    assertThat(service.receives(line, BOB, false)).isEqualTo(channel == ChatChannel.TOWN);
    members.remove(ALICE);
    assertThat(service.profile(ALICE).focus()).isEqualTo(channel.key());
    assertThat(service.prepare(ALICE_SPEAKS, service.profile(ALICE).focus(), "still here?"))
        .isEqualTo(
            Result.err(
                List.of(new ChatDenial.NoAccess(channel.key(), ChannelAccess.NOT_A_MEMBER))));
  }

  @Test
  void ignoresAndHiddenChannelsShapeDelivery() {
    service.ignore(BOB, new ChatProfile.IgnoreTarget(ALICE, "Alice", false));
    var line = sent(service.prepare(ALICE_SPEAKS, ChannelKey.GLOBAL, "hello"));

    assertThat(service.receives(line, BOB, false)).isFalse();
    assertThat(service.receives(line, CAROL, false)).isTrue();

    assertThat(service.hide(CAROL, ChannelKey.GLOBAL))
        .isEqualTo(Result.err(ProfileError.CANNOT_HIDE_FOCUSED));
    service.focus(STAFF_SPEAKS, ChannelKey.WAR);
    assertThat(service.hide(CAROL, ChannelKey.GLOBAL).isOk()).isTrue();
    assertThat(service.receives(line, CAROL, true)).isFalse();
    assertThat(service.receivesExternal(CAROL, true)).isFalse();
    assertThat(service.show(CAROL, ChannelKey.GLOBAL).isOk()).isTrue();
    assertThat(service.receivesExternal(CAROL, true)).isTrue();

    assertThat(service.unignore(BOB, ALICE).isOk()).isTrue();
    assertThat(service.receives(line, BOB, false)).isTrue();
    assertThat(store.profiles).containsEntry(BOB, service.profile(BOB));
    assertThat(service.profile(BOB).ignored()).isEmpty();
  }

  @Test
  void failedChangesAreNotStored() {
    assertThat(service.show(ALICE, ChannelKey.WAR)).isEqualTo(Result.err(ProfileError.NOT_HIDDEN));
    assertThat(store.writes).isEmpty();
  }

  @Test
  void mutesExpireWithTime() {
    service.mute(ALICE, Duration.ofMinutes(5), "spam", "Carol");

    assertThat(service.prepare(ALICE_SPEAKS, ChannelKey.GLOBAL, "let me talk"))
        .isEqualTo(Result.err(List.of(new ChatDenial.Muted(Duration.ofMinutes(5), "spam"))));
    assertThat(store.mutes).containsKey(ALICE);

    clock.advance(Duration.ofMinutes(5));

    assertThat(service.activeMute(ALICE)).isEmpty();
    assertThat(service.prepare(ALICE_SPEAKS, ChannelKey.GLOBAL, "let me talk").isOk()).isTrue();
  }

  @Test
  void unmuteLiftsOnlyActiveMutes() {
    assertThat(service.unmute(ALICE, "Dave")).isFalse();

    service.mute(ALICE, Duration.ofMinutes(5), "spam", "Carol");

    assertThat(service.activeMute(ALICE)).map(Mute::issuer).contains("Carol");
    assertThat(service.unmute(ALICE, "Dave")).isTrue();
    assertThat(store.mutes).isEmpty();
    assertThat(service.prepare(ALICE_SPEAKS, ChannelKey.GLOBAL, "thanks").isOk()).isTrue();
  }

  @Test
  void repeatsAreBlockedUntilTheCooldownPasses() {
    assertThat(service.prepare(ALICE_SPEAKS, ChannelKey.GLOBAL, "selling dirt").isOk()).isTrue();

    clock.advance(Duration.ofSeconds(10));
    assertThat(service.prepare(ALICE_SPEAKS, ChannelKey.WAR, "Selling dirt"))
        .isEqualTo(Result.err(List.of(new ChatDenial.Repeated(Duration.ofSeconds(20)))));

    clock.advance(Duration.ofSeconds(20));
    assertThat(service.prepare(ALICE_SPEAKS, ChannelKey.GLOBAL, "selling dirt").isOk()).isTrue();
  }

  @Test
  void concurrentChannelAndPrivateMessagesShareTheRepeatLimit() throws Exception {
    var start = new CountDownLatch(1);
    try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
      var attempts =
          IntStream.range(0, 32)
              .mapToObj(index ->
                  executor.submit(() -> {
                    start.await();
                    return index % 2 == 0
                        ? service.prepare(ALICE_SPEAKS, ChannelKey.GLOBAL, "same text").isOk()
                        : service
                            .preparePrivate(
                                ALICE_SPEAKS, new Correspondent(BOB, "Bob"), "same text")
                            .isOk();
                  }))
              .toList();
      start.countDown();

      var accepted = 0;
      for (var attempt : attempts) {
        if (attempt.get()) {
          accepted++;
        }
      }
      assertThat(accepted).isEqualTo(1);
    }
  }

  @Test
  void loadingKeepsChangesMadeBeforeItFinished() {
    service.focus(ALICE_SPEAKS, ChannelKey.WAR);
    store.snapshot =
        new ChatSnapshot(
            Map.of(
                ALICE, ChatProfile.fresh(ChannelKey.GLOBAL),
                BOB, ChatProfile.fresh(ChannelKey.WAR)),
            Map.of(BOB, Mute.starting(clock.instant(), Duration.ofHours(1), "grief", "Carol")));

    service.load().join();

    assertThat(service.profile(ALICE).focus()).isEqualTo(ChannelKey.WAR);
    assertThat(service.profile(BOB).focus()).isEqualTo(ChannelKey.WAR);
    assertThat(service.activeMute(BOB)).isPresent();
  }

  @Test
  void rendersWithThePrefixProviderAndEscapes() {
    var line = sent(service.prepare(ALICE_SPEAKS, ChannelKey.GLOBAL, "<red>hi"));

    assertThat(service.render(line)).isEqualTo("[G][Alice]: \\<red>hi");

    extensions.registerPrefixProvider(player -> "<gold>Mage</gold>");

    assertThat(service.render(line)).isEqualTo("[G][<gold>Mage</gold> Alice]: \\<red>hi");
    assertThat(service.renderExternal("D", "<b>bob", "yo\n§kthere"))
        .isEqualTo("[D][\\<b>bob]: yo there");
  }

  @Test
  void channelsListsStanding() {
    var channels = service.channels(ALICE_SPEAKS);

    assertThat(channels).hasSize(ChannelKey.values().length);
    assertThat(channels.getFirst())
        .isEqualTo(new ChannelStatus(ChannelKey.GLOBAL, ChannelAccess.GRANTED, true, false));
    assertThat(channels)
        .filteredOn(status -> status.channel() == ChannelKey.STAFF)
        .singleElement()
        .extracting(ChannelStatus::access)
        .isEqualTo(ChannelAccess.NO_PERMISSION);
  }

  @Test
  void extensionsRegisterOnce() {
    extensions.registerTownMembership(speaker -> Optional.empty());
    extensions.registerPrefixProvider(player -> "x");

    assertThatThrownBy(() -> extensions.registerTownMembership(speaker -> Optional.empty()))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> extensions.registerPrefixProvider(player -> "y"))
        .isInstanceOf(IllegalStateException.class);
  }
}
