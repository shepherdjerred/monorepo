package com.shepherdjerred.thestorm.core.expansion;

import static java.util.UUID.randomUUID;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

final class ManagedGameplayTest {
  @Test
  void clientSurfacesWaitForTheirFirstDecisionAndHonorExplicitFalse() {
    var actor = randomUUID();
    var response = new CompletableFuture<Boolean>();
    var gameplay = new ManagedGameplay((key, id) -> response, () -> {});

    assertThat(gameplay.clientSurfacesEnabled(actor)).isFalse();
    response.complete(false);
    assertThat(gameplay.clientSurfaces(actor).join()).isFalse();
    assertThat(gameplay.clientSurfacesEnabled(actor)).isFalse();
  }

  @Test
  void approvedDefaultsApplyOnlyToOutagesAndNeverOverrideFalse() {
    var actor = randomUUID();
    var response =
        new AtomicReference<CompletableFuture<Boolean>>(
            CompletableFuture.failedFuture(
                new FlagProviderUnavailableException(new java.io.IOException("offline"))));
    var gameplay =
        new ManagedGameplay(
            (key, id) -> response.get(),
            () -> {},
            InstantSource.system(),
            new ManagedGameplay.OutageDefaults(
                false,
                java.util.Set.of(
                    ManagedGameplay.STAFF, ManagedGameplay.IDENTITY, ManagedGameplay.LETTERS)));
    assertThat(gameplay.enabled(ManagedGameplay.STAFF, actor).join()).isTrue();
    assertThatThrownBy(() -> gameplay.enabled(ManagedGameplay.IP, actor).join())
        .hasRootCauseMessage("offline");
    response.set(CompletableFuture.completedFuture(false));
    assertThat(gameplay.enabled(ManagedGameplay.STAFF, actor).join()).isFalse();
    response.set(
        CompletableFuture.failedFuture(
            new FlagProviderUnavailableException(new java.io.IOException("offline"))));
    assertThat(gameplay.enabled(ManagedGameplay.STAFF, actor).join()).isFalse();
    response.set(CompletableFuture.failedFuture(new IllegalStateException("invalid response")));
    assertThatThrownBy(() -> gameplay.enabled(ManagedGameplay.STAFF, actor).join())
        .hasRootCauseMessage("invalid response");
  }

  @Test
  void outageAnswersSurviveCacheExpiryAndCleanupForOtherActors() {
    var actor = randomUUID();
    var other = randomUUID();
    var now = new AtomicReference<>(Instant.EPOCH);
    var response = new AtomicReference<>(CompletableFuture.completedFuture(false));
    var gameplay =
        new ManagedGameplay(
            (key, id) -> response.get(),
            () -> {},
            (InstantSource) now::get,
            new ManagedGameplay.OutageDefaults(false, java.util.Set.of(ManagedGameplay.STAFF)));
    assertThat(gameplay.enabled(ManagedGameplay.STAFF, actor).join()).isFalse();
    now.set(Instant.EPOCH.plusSeconds(31));
    response.set(CompletableFuture.completedFuture(true));
    assertThat(gameplay.enabled(ManagedGameplay.STAFF, other).join()).isTrue();
    assertThat(gameplay.cachedEnabled(ManagedGameplay.STAFF, actor)).isEmpty();
    response.set(
        CompletableFuture.failedFuture(
            new FlagProviderUnavailableException(new java.io.IOException("offline"))));
    assertThat(gameplay.enabled(ManagedGameplay.STAFF, actor).join()).isFalse();
    assertThat(gameplay.enabled(ManagedGameplay.STAFF, other).join()).isTrue();
    assertThat(gameplay.enabled(ManagedGameplay.STAFF, randomUUID()).join()).isTrue();
  }

  @Test
  void successfulFalseNeverFallsThroughToTheDefault() {
    var actor = randomUUID();
    var gameplay =
        new ManagedGameplay((key, id) -> CompletableFuture.completedFuture(false), () -> {});
    assertThat(
            gameplay
                .enabledOrDefault(
                    ManagedGameplay.CONTENT_SAFETY,
                    actor,
                    true,
                    failure -> {
                      throw new AssertionError("Successful false is not an outage");
                    })
                .join())
        .isFalse();
    assertThat(gameplay.cachedEnabled(ManagedGameplay.CONTENT_SAFETY, actor)).contains(false);
  }

  @Test
  void providerOutagesUseAnObservedDefaultWithTheNormalCacheLifetime() {
    var actor = randomUUID();
    var now = new AtomicReference<>(Instant.EPOCH);
    var seen = new AtomicReference<Throwable>();
    var gameplay =
        new ManagedGameplay(
            (key, id) ->
                CompletableFuture.failedFuture(
                    new FlagProviderUnavailableException(
                        new java.io.IOException("provider offline"))),
            () -> {},
            false,
            (InstantSource) now::get);
    assertThat(
            gameplay
                .enabledOrDefault(ManagedGameplay.CONTENT_SAFETY, actor, false, seen::set)
                .join())
        .isFalse();
    assertThat(seen.get()).isInstanceOf(FlagProviderUnavailableException.class);
    assertThat(gameplay.cachedEnabled(ManagedGameplay.CONTENT_SAFETY, actor)).contains(false);
    now.set(Instant.EPOCH.plusSeconds(31));
    assertThat(gameplay.cachedEnabled(ManagedGameplay.CONTENT_SAFETY, actor)).isEmpty();
  }

  @Test
  void brokenFlagContractsDoNotBecomeDisabledAnswers() {
    var actor = randomUUID();
    var gameplay =
        new ManagedGameplay(
            (key, id) ->
                CompletableFuture.failedFuture(
                    new IllegalStateException("rollout response lacks enabled")),
            () -> {});
    assertThatThrownBy(() ->
            gameplay
                .enabledOrDefault(ManagedGameplay.CONTENT_SAFETY, actor, false, failure -> {})
                .join())
        .hasRootCauseMessage("rollout response lacks enabled");
    assertThat(gameplay.cachedEnabled(ManagedGameplay.CONTENT_SAFETY, actor)).isEmpty();
  }

  @Test
  void completedRolloutsAreCachedBrieflyForNonblockingBoundaries() {
    var now = new AtomicReference<>(Instant.EPOCH);
    var actor = randomUUID();
    var gameplay =
        new ManagedGameplay(
            (key, id) -> CompletableFuture.completedFuture(true),
            () -> {},
            false,
            (InstantSource) now::get);

    assertThat(gameplay.cachedEnabled(ManagedGameplay.IP, actor)).isEmpty();
    assertThat(gameplay.enabled(ManagedGameplay.IP, actor).join()).isTrue();
    assertThat(gameplay.cachedEnabled(ManagedGameplay.IP, actor)).contains(true);

    now.set(Instant.EPOCH.plus(Duration.ofSeconds(31)));

    assertThat(gameplay.cachedEnabled(ManagedGameplay.IP, actor)).isEmpty();
    assertThat(gameplay.lastKnownEnabled(ManagedGameplay.IP, actor)).contains(true);
  }

  @Test
  void nonblockingReadsDeduplicateBackgroundRefreshesAndRetainLastKnownAnswers() {
    var now = new AtomicReference<>(Instant.EPOCH);
    var actor = randomUUID();
    var calls = new java.util.concurrent.atomic.AtomicInteger();
    var pending = new AtomicReference<CompletableFuture<Boolean>>();
    var gameplay =
        new ManagedGameplay(
            (key, id) -> {
              calls.incrementAndGet();
              return pending.get();
            },
            () -> {},
            false,
            (InstantSource) now::get);

    var initial = new CompletableFuture<Boolean>();
    pending.set(initial);
    assertThat(
            gameplay.nonblockingEnabled(
                ManagedGameplay.ASYNC_CHAT_MODERATION, actor, true, failure -> {}))
        .isTrue();
    assertThat(
            gameplay.nonblockingEnabled(
                ManagedGameplay.ASYNC_CHAT_MODERATION, actor, true, failure -> {}))
        .isTrue();
    assertThat(calls.get()).isEqualTo(1);

    initial.complete(false);
    assertThat(
            gameplay.nonblockingEnabled(
                ManagedGameplay.ASYNC_CHAT_MODERATION, actor, true, failure -> {}))
        .isFalse();

    now.set(Instant.EPOCH.plusSeconds(31));
    var refresh = new CompletableFuture<Boolean>();
    pending.set(refresh);
    assertThat(
            gameplay.nonblockingEnabled(
                ManagedGameplay.ASYNC_CHAT_MODERATION, actor, true, failure -> {}))
        .isFalse();
    refresh.complete(true);
    assertThat(
            gameplay.nonblockingEnabled(
                ManagedGameplay.ASYNC_CHAT_MODERATION, actor, false, failure -> {}))
        .isTrue();
  }
}
