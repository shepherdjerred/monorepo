package com.shepherdjerred.thestorm.discord.app;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.chat.app.ChatAuthor;
import com.shepherdjerred.thestorm.chat.app.ChatChannel;
import com.shepherdjerred.thestorm.chat.app.ChatLine;
import com.shepherdjerred.thestorm.chat.app.GlobalChat;
import com.shepherdjerred.thestorm.chat.app.Subscription;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import java.lang.reflect.Proxy;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;
import org.slf4j.helpers.NOPLogger;

final class HostPresenceServiceTest {

  private static final UUID HOST_UUID = UUID.fromString("455dad50-64e1-45ce-a45e-550b90c1d7b0");
  private static final long OWNER_DISCORD = 160509172704739328L;
  private static final Instant NOON_PST = Instant.parse("2026-12-05T20:00:00Z"); // 12:00 PST
  private static final Instant NIGHT_PST = Instant.parse("2026-12-05T14:00:00Z"); // 06:00 PST

  private static HostPresenceConfig config() {
    return new HostPresenceConfig(
        true,
        HOST_UUID.toString(),
        "XiguaJerred",
        "America/Los_Angeles",
        "10:00",
        "23:00",
        true,
        32,
        4,
        4,
        120,
        30,
        List.of("xiguajerred", "xigua", "jerred"),
        "http://localhost:3000",
        "STORM_BRAIN_BEARER_TOKEN",
        15000);
  }

  private static final class Harness {
    Instant now = NOON_PST;
    boolean flagEnabled = true;
    final HostPresence hostPresence = new HostPresence();
    final Map<UUID, HostWelcomeRecord> rows = new HashMap<>();
    final Map<UUID, String> online = new HashMap<>();
    final List<String> broadcastAsHost = new ArrayList<>();
    final List<String> notifyDms = new ArrayList<>();
    final List<String> quietDms = new ArrayList<>();
    final List<String> reactions = new ArrayList<>();
    final List<Runnable> delayed = new ArrayList<>();
    WelcomeClient welcomeClient =
        request ->
            CompletableFuture.completedFuture(
                new WelcomeClient.Response(
                    "hey "
                        + request.playerName()
                        + ", welcome to the storm! lmk if you hit any bugs",
                    "gpt-6-luna",
                    5));

    final HostWelcomeStore store =
        new HostWelcomeStore() {
          @Override
          public CompletableFuture<Optional<HostWelcomeRecord>> find(UUID player) {
            return CompletableFuture.completedFuture(Optional.ofNullable(rows.get(player)));
          }

          @Override
          public CompletableFuture<Void> save(HostWelcomeRecord record) {
            rows.put(record.player(), record);
            return CompletableFuture.completedFuture(null);
          }

          @Override
          public CompletableFuture<Void> extendWatch(UUID player, Instant newWatchUntil) {
            rows.computeIfPresent(
                player,
                (id, existing) ->
                    newWatchUntil.isAfter(existing.watchUntil())
                        ? new HostWelcomeRecord(
                            existing.player(),
                            existing.playerName(),
                            existing.firstSeen(),
                            existing.welcomedAt(),
                            existing.welcomeText(),
                            newWatchUntil)
                        : existing);
            return CompletableFuture.completedFuture(null);
          }

          @Override
          public CompletableFuture<List<String>> recentWelcomes(int limit) {
            return CompletableFuture.completedFuture(
                rows.values().stream()
                    .flatMap(r -> r.welcomeText().stream())
                    .limit(limit)
                    .toList());
          }

          @Override
          public CompletableFuture<List<HostWelcomeRecord>> activeWatches(Instant at) {
            return CompletableFuture.completedFuture(
                rows.values().stream().filter(r -> at.isBefore(r.watchUntil())).toList());
          }

          @Override
          public CompletableFuture<Void> reset(UUID player) {
            rows.remove(player);
            return CompletableFuture.completedFuture(null);
          }
        };

    final DiscordGateway gateway =
        new DiscordGateway() {
          @Override
          public void post(String text) {}

          @Override
          public void ping(String text, List<String> roles) {}

          @Override
          public void presence(String text) {}

          @Override
          public void dm(long discordUser, String text) {
            if (discordUser == OWNER_DISCORD) quietDms.add(text);
          }

          @Override
          public void dmNotify(long discordUser, String text) {
            if (discordUser == OWNER_DISCORD) notifyDms.add(text);
          }

          @Override
          public java.util.concurrent.CompletableFuture<Void> dmNotifyConfirmed(
              long discordUser, String text) {
            throw new AssertionError("host presence never sends a confirmed DM");
          }

          @Override
          public void react(long channelId, long messageId, String unicodeEmoji) {
            reactions.add(channelId + ":" + messageId + ":" + unicodeEmoji);
          }
        };

    final GlobalChat chat =
        new GlobalChat() {
          @Override
          public Subscription subscribe(Consumer<ChatLine> listener) {
            return () -> {};
          }

          @Override
          public void broadcastExternal(String source, String author, String text) {}

          @Override
          public void broadcastAsPlayer(UUID playerId, String playerName, String text) {
            broadcastAsHost.add(playerName + ": " + text);
          }
        };

    final Scheduler scheduler =
        new Scheduler() {
          @Override
          public void runOnMainThread(Runnable task) {
            task.run();
          }

          @Override
          public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
            delayed.add(task);
            return () -> delayed.remove(task);
          }

          @Override
          public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
            return () -> {};
          }

          @Override
          public Executor mainThread() {
            return Runnable::run;
          }
        };

    Logger logger = NOPLogger.NOP_LOGGER;

    HostPresenceService service() {
      return new HostPresenceService(
          config(),
          new OwnerConfig(Long.toString(OWNER_DISCORD)),
          new HostPresenceService.Ports(
              hostPresence,
              store,
              request -> welcomeClient.generate(request),
              gateway,
              chat,
              logger),
          new HostPresenceService.Game() {
            @Override
            public boolean isPlayerOnline(UUID playerId) {
              return online.containsKey(playerId);
            }

            @Override
            public List<String> visibleHumanNames() {
              return List.copyOf(online.values());
            }

            @Override
            public Scheduler scheduler() {
              return scheduler;
            }

            @Override
            public InstantSource time() {
              return () -> now;
            }

            @Override
            public RandomGenerator random() {
              return new java.util.Random(1);
            }

            @Override
            public CompletableFuture<Boolean> flagEnabled(UUID actor) {
              return CompletableFuture.completedFuture(flagEnabled);
            }
          });
    }

    void flushDelayed() {
      var tasks = List.copyOf(delayed);
      delayed.clear();
      tasks.forEach(Runnable::run);
    }
  }

  @Test
  void activatesDuringWakingHoursWelcomesFirstJoinForwardsChatAndRelaysOwnerReplies() {
    var h = new Harness();
    var service = h.service();
    service.start();
    assertThat(h.hostPresence.isActiveFor(HOST_UUID)).isTrue();

    var alice = UUID.randomUUID();
    h.online.put(alice, "Alice");
    service.onPlayerJoin(alice, "Alice", false, 0);

    // Delayed 4 seconds before sending welcome
    assertThat(h.broadcastAsHost).isEmpty();
    h.now = h.now.plusSeconds(5);
    h.flushDelayed();

    assertThat(h.broadcastAsHost)
        .containsExactly("XiguaJerred: hey Alice, welcome to the storm! lmk if you hit any bugs");
    assertThat(h.notifyDms).hasSize(1);
    assertThat(h.notifyDms.getFirst()).contains("Alice").contains("Welcomed in Global");
    assertThat(requireNonNull(h.rows.get(alice)).welcomedAt()).isPresent();

    // Alice talks in Global -> forwarded with push notification
    service.onChatLine(
        new ChatLine(
            h.now,
            new ChatAuthor.InGame(alice, "Alice"),
            "hey how do i claim land?",
            false,
            Optional.empty(),
            ChatChannel.GLOBAL));
    assertThat(h.notifyDms).hasSize(2);
    assertThat(h.notifyDms.get(1)).isEqualTo("**[Global] Alice**: hey how do i claim land?");

    // Jerred replies in Discord DM -> broadcast in Global as XiguaJerred + checkmark reaction
    service.onOwnerDm(OWNER_DISCORD, 999L, 1234L, "use /town new or /guide!");
    assertThat(h.broadcastAsHost).hasSize(2);
    assertThat(h.broadcastAsHost.get(1)).isEqualTo("XiguaJerred: use /town new or /guide!");
    assertThat(h.reactions).containsExactly("999:1234:\u2705");

    // Stranger DMing the bot is ignored
    service.onOwnerDm(777777777777777777L, 888L, 555L, "spoofed reply");
    assertThat(h.broadcastAsHost).hasSize(2);
  }

  @Test
  void doesNotWelcomeOnRejoinAfterMissingFirstJoinWelcome() {
    var h = new Harness();
    var service = h.service();
    service.start();

    var bob = UUID.randomUUID();
    h.online.put(bob, "Bob");
    service.onPlayerJoin(bob, "Bob", false, 0);
    // Bob leaves before the 4s delay elapses
    h.online.remove(bob);
    h.now = h.now.plusSeconds(5);
    h.flushDelayed();

    assertThat(h.broadcastAsHost).isEmpty();
    assertThat(requireNonNull(h.rows.get(bob)).welcomedAt()).isEmpty();

    // Bob rejoins later: outreach is first-join only, so no welcome
    h.now = h.now.plusSeconds(600);
    h.online.put(bob, "Bob");
    service.onPlayerJoin(bob, "Bob", true, 1);
    h.now = h.now.plusSeconds(5);
    h.flushDelayed();

    assertThat(h.broadcastAsHost).isEmpty();
  }

  @Test
  void suppressesVirtualPresenceWhenRealHostJoinsAndResumesOnQuit() {
    var h = new Harness();
    var service = h.service();
    service.start();
    assertThat(h.hostPresence.isActiveFor(HOST_UUID)).isTrue();

    h.online.put(HOST_UUID, "XiguaJerred");
    service.onPlayerJoin(HOST_UUID, "XiguaJerred", true, 1000);
    assertThat(h.hostPresence.active()).isEmpty();

    h.online.remove(HOST_UUID);
    service.onPlayerQuit(HOST_UUID, "XiguaJerred");
    h.flushDelayed();
    assertThat(h.hostPresence.isActiveFor(HOST_UUID)).isTrue();
  }

  @Test
  void handlesOverridesEmptyServerGuardBrainFailureAndMentions() {
    var h = new Harness();
    h.now = NIGHT_PST;
    var service = h.service();
    service.start();
    assertThat(h.hostPresence.active()).isEmpty();

    // !back forces ON outside waking hours
    service.onOwnerDm(OWNER_DISCORD, 1L, 1L, "!back");
    assertThat(h.hostPresence.isActiveFor(HOST_UUID)).isTrue();

    // Replying when nobody is online warns instead of broadcasting
    service.onOwnerDm(OWNER_DISCORD, 1L, 2L, "hello?");
    assertThat(h.broadcastAsHost).isEmpty();
    assertThat(h.quietDms.getLast()).contains("Nobody is online");

    // Non-new player mentioning XiguaJerred is forwarded
    var veteran = UUID.randomUUID();
    h.online.put(veteran, "Vet");
    service.onChatLine(
        new ChatLine(
            h.now,
            new ChatAuthor.InGame(veteran, "Vet"),
            "hey xigua quick question",
            false,
            Optional.empty(),
            ChatChannel.GLOBAL));
    assertThat(h.notifyDms).containsExactly("**[Global] Vet**: hey xigua quick question");

    // Brain failure logs loudly (no silent canned fallback) and still notifies Jerred
    h.welcomeClient = req -> CompletableFuture.failedFuture(new IllegalStateException("502"));
    var newbie = UUID.randomUUID();
    h.online.put(newbie, "Newbie");
    service.onPlayerJoin(newbie, "Newbie", false, 0);
    assertThat(h.broadcastAsHost).isEmpty();
    assertThat(h.notifyDms.getLast()).contains("Newbie").contains("auto-welcome failed");

    // !away forces OFF
    service.onOwnerDm(OWNER_DISCORD, 1L, 3L, "!away");
    assertThat(h.hostPresence.active()).isEmpty();
  }

  @Test
  void logsWarnForExpectedUpstreamWelcomeFailuresAndErrorForUnexpectedFailures() {
    var h = new Harness();
    var logs = new ArrayList<String>();
    h.logger =
        (Logger)
            Proxy.newProxyInstance(
                Logger.class.getClassLoader(),
                new Class<?>[] {Logger.class},
                (proxy, method, args) -> {
                  if ("warn".equals(method.getName()) || "error".equals(method.getName())) {
                    logs.add(method.getName() + ":" + Arrays.toString(args));
                  }
                  return method.getReturnType() == boolean.class ? true : null;
                });
    var service = h.service();
    service.start();

    h.welcomeClient =
        req ->
            CompletableFuture.failedFuture(
                new CompletionException(
                    new WelcomeClient.UpstreamException(
                        502, "storm-brain welcome returned HTTP 502: upstream error")));
    var first = UUID.randomUUID();
    h.online.put(first, "UpstreamOne");
    service.onPlayerJoin(first, "UpstreamOne", false, 0);

    h.welcomeClient =
        req ->
            CompletableFuture.failedFuture(
                new CompletionException(
                    new WelcomeClient.UpstreamException(
                        "storm-brain welcome call failed",
                        new HttpTimeoutException("request timed out"))));
    var second = UUID.randomUUID();
    h.online.put(second, "TimeoutTwo");
    service.onPlayerJoin(second, "TimeoutTwo", false, 0);

    var contractBug = new IllegalStateException("storm-brain welcome response was invalid");
    h.welcomeClient = req -> CompletableFuture.failedFuture(new CompletionException(contractBug));
    var third = UUID.randomUUID();
    h.online.put(third, "ContractThree");
    service.onPlayerJoin(third, "ContractThree", false, 0);

    assertThat(logs).hasSize(3);
    assertThat(logs.getFirst()).startsWith("warn:").contains("UpstreamOne").contains("HTTP 502");
    assertThat(logs.get(1))
        .startsWith("warn:")
        .contains("TimeoutTwo")
        .contains("HttpTimeoutException");
    assertThat(logs.get(2))
        .startsWith("error:")
        .contains("ContractThree")
        .contains("storm-brain welcome response was invalid");
  }
}
