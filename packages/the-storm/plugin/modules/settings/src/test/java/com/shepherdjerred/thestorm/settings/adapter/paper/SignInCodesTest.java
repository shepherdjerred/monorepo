package com.shepherdjerred.thestorm.settings.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.settings.adapter.http.AccountWire;
import com.shepherdjerred.thestorm.settings.adapter.paper.SignInCodes.Given;
import com.shepherdjerred.thestorm.settings.adapter.paper.SignInCodes.Unavailable;
import com.shepherdjerred.thestorm.settings.adapter.paper.SignInCodes.Wait;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.junit.jupiter.api.Test;

final class SignInCodesTest {

  private static final UUID PLAYER = new UUID(0, 1);
  private static final UUID OTHER = new UUID(0, 2);
  private static final AccountWire.Code CODE = new AccountWire.Code("H7K-3QX-9WM");

  private final List<String> calls = new ArrayList<>();
  private Instant now = Instant.EPOCH;
  private CompletableFuture<Optional<AccountWire.Code>> reply =
      CompletableFuture.completedFuture(Optional.of(CODE));
  private CompletableFuture<Void> drop = CompletableFuture.completedFuture(null);
  private final SignInCodes codes =
      new SignInCodes(
          new SignInCodes.Service(
              link -> {
                calls.add(link);
                return reply;
              },
              () -> {
                calls.add("drop");
                return drop;
              }),
          () -> now,
          Runnable::run,
          ComponentLogger.logger(SignInCodesTest.class));

  @Test
  void aPlayerWaitsBeforeAskingAgainAndOthersDoNot() {
    assertThat(codes.ask(PLAYER, "first")).isCompletedWithValue(new Given(CODE));
    assertThat(codes.ask(PLAYER, "second")).isCompletedWithValue(new Wait());
    assertThat(codes.ask(OTHER, "other")).isCompletedWithValue(new Given(CODE));
    now = now.plus(SignInCodes.PAUSE);
    assertThat(codes.ask(PLAYER, "third")).isCompletedWithValue(new Given(CODE));
    assertThat(calls).containsExactly("first", "other", "third");
  }

  @Test
  void theKindAndTheWarningComeBeforeTheCode() {
    assertThat(SignInCodes.lines("Steve", "account.example.com/code", CODE))
        .containsExactly(
            "This code signs you in to your settings as Steve. Anyone you tell this code can get"
                + " into your account. Staff will never ask for it.",
            "Go to account.example.com/code and type H7K-3QX-9WM. It works once and expires in 5"
                + " minutes.");
  }

  @Test
  void theServiceCanAlsoAskAPlayerToWait() {
    reply = CompletableFuture.completedFuture(Optional.empty());
    assertThat(codes.ask(PLAYER, "first")).isCompletedWithValue(new Wait());
  }

  @Test
  void switchingOffStopsAskingAndThenCancelsEveryCodeOnce() {
    codes.switched(false);
    assertThat(codes.ask(PLAYER, "late")).isCompletedWithValue(new Unavailable());
    codes.switched(false);
    assertThat(calls).containsExactly("drop");

    codes.switched(true);
    assertThat(codes.ask(PLAYER, "again")).isCompletedWithValue(new Given(CODE));
    codes.switched(false);
    assertThat(calls).containsExactly("drop", "again", "drop");
  }

  @Test
  void codesAlreadyAskedForArriveBeforeTheCancellationAndAreNotShown() {
    reply = new CompletableFuture<>();
    var asked = codes.ask(PLAYER, "slow");
    codes.switched(false);
    assertThat(calls).containsExactly("slow");
    reply.complete(Optional.of(CODE));
    assertThat(asked).isCompletedWithValue(new Unavailable());
    assertThat(calls).containsExactly("slow", "drop");
  }

  @Test
  void nobodyAsksWhileCodesAreBeingCancelledEvenIfItIsSwitchedBackOn() {
    drop = new CompletableFuture<>();
    codes.switched(false);
    codes.switched(true);
    assertThat(codes.ask(PLAYER, "early")).isCompletedWithValue(new Unavailable());
    drop.complete(null);
    assertThat(codes.ask(PLAYER, "later")).isCompletedWithValue(new Given(CODE));
  }

  @Test
  void aFailedCancellationIsTriedAgain() {
    drop = CompletableFuture.failedFuture(new IllegalStateException("Synthetic failure"));
    codes.switched(false);
    drop = CompletableFuture.completedFuture(null);
    codes.switched(false);
    codes.switched(false);
    assertThat(calls).containsExactly("drop", "drop");
  }

  @Test
  void aFailedRequestSaysItIsUnavailableAndDoesNotStopTheCancellation() {
    reply = CompletableFuture.failedFuture(new IllegalStateException("Synthetic failure"));
    assertThat(codes.ask(PLAYER, "first")).isCompletedWithValue(new Unavailable());
    codes.switched(false);
    assertThat(calls).containsExactly("first", "drop");
  }
}
