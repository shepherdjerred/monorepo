package com.shepherdjerred.thestorm.discord.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.chat.app.ChatAuthor;
import com.shepherdjerred.thestorm.chat.app.ChatLine;
import com.shepherdjerred.thestorm.chat.app.GlobalChat;
import com.shepherdjerred.thestorm.chat.app.Subscription;
import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.moderation.StaffWarningAlerts;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.discord.domain.DiscordText;
import com.shepherdjerred.thestorm.discord.domain.InboundMessage;
import java.nio.file.Files;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;

final class DiscordRelayTest {

  private static final String MATCH_LINKS =
      "\n[LiveMap](https://livemap.ts-mc.net/) · [Stats](https://stats.ts-mc.net/)";

  static final DiscordConfig CONFIG =
      new DiscordConfig(
          "DISCORD_BOT_TOKEN",
          "DISCORD_CHANNEL_ID",
          "https://discord.gg/JWwcwpfHhq",
          "Online",
          "D",
          20,
          new DiscordMessages(
              "**{player}**: {message}",
              "[{channel}] **{player}**: {message}",
              "**{player}** joined",
              "**{player}** joined for the first time!",
              "**{player}** left",
              "{message}",
              "**{player}** got **{advancement}**",
              "The Storm is online",
              "The Storm is restarting for an update — back in a few minutes on ts-mc.net",
              "Online ({count}): {players}",
              "Nobody is online.",
              "New #{id} {server} {category} {priority} {reporter} at {location}: {text}",
              "Escalated #{id} {server} {category} {priority} {reporter} at {location}: {text}",
              "Reopened #{id} {server} {category} {priority} {reporter} at {location}: {text}",
              "Triaged #{id} {server} {category} {priority} {reporter} at {location}: {text}"
                  + " | {evidence}",
              "Warned {target} by {issuer} ({delivery}): {reason}",
              "**{player}** opened a Search and Destroy lobby",
              "Search and Destroy began on **{map}**: {players}",
              "S&D: {message}",
              "S&D: **{player}** is on a killstreak of **{kills}**!",
              "S&D: **{player}** is on a killstreak of **{kills}** ({reward})!",
              "S&D: **{players}** armed {target}!",
              "S&D: **{players}** defused {target}!",
              "S&D: **{team}**'s {bomb} exploded!",
              "S&D: **{player}** is last man standing for **{team}**!",
              "{map}: **{team}** won in {duration}. GG {winners}",
              "{map}: draw after {duration}: {players}",
              "**{player}** opened {arena}",
              "{arena} boss wave {wave}: {boss}",
              "{arena} ({tier}) over at {wave}: {players}",
              "{arena} ({tier}) record {wave}: {players}",
              "**{player}** founded {town}",
              "{town} claims {claims}",
              "**{player}** completed {quest}",
              "**{player}** {skill} {level}",
              "{event} until {until}"),
          new LobbyPing(List.of("123456789012345678"), 30),
          new Milestones(List.of(25, 50), 100),
          new OwnerConfig("160509172704739328"),
          new HostPresenceConfig(
              false,
              "455dad50-64e1-45ce-a45e-550b90c1d7b0",
              "XiguaJerred",
              "America/Los_Angeles",
              "10:00",
              "23:00",
              true,
              32,
              4,
              8,
              120,
              30,
              List.of("xiguajerred", "xigua", "jerred"),
              "http://localhost:3000",
              "STORM_BRAIN_BEARER_TOKEN",
              15000),
          new DiscordRoleConfig("Linked", "Town · ", java.util.Map.of()));

  private static final String ZWSP = String.valueOf((char) 0x200B);

  private final List<String> posts = new ArrayList<>();

  /** Notifying DMs as {@code <discord user> <text>}. */
  private final List<String> notified = new ArrayList<>();

  /** What a confirmed DM completes with; tests may fail it. */
  private java.util.concurrent.CompletableFuture<Void> confirmations =
      java.util.concurrent.CompletableFuture.completedFuture(null);

  private final List<String> relayed = new ArrayList<>();
  private final List<Runnable> mainThread = new ArrayList<>();
  private final List<String> online = new ArrayList<>();
  private final List<Duration> later = new ArrayList<>();
  private final List<String> presences = new ArrayList<>();
  private final java.util.Map<UUID, Long> dmTargets = new java.util.HashMap<>();
  private final java.util.Map<Long, UUID> linked = new java.util.HashMap<>();

  private final GlobalChat chat =
      new GlobalChat() {
        @Override
        public Subscription subscribe(Consumer<ChatLine> listener) {
          return () -> {};
        }

        @Override
        public void broadcastExternal(String source, String author, String text) {
          relayed.add(source + "|" + author + "|" + text);
        }
      };

  /** Queues main-thread work so tests can prove the hop happens. */
  private final Scheduler scheduler =
      new Scheduler() {
        @Override
        public void runOnMainThread(Runnable task) {
          mainThread.add(task);
        }

        @Override
        public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
          later.add(delay);
          mainThread.add(task);
          return () -> {};
        }

        @Override
        public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
          throw new UnsupportedOperationException();
        }

        @Override
        public Executor mainThread() {
          return this::runOnMainThread;
        }
      };

  private Instant now = Instant.parse("2026-10-11T12:00:00Z");

  /** Records quiet posts as they are and pings as {@code PING[roles] text}. */
  private final DiscordGateway gateway =
      new DiscordGateway() {
        @Override
        public void post(String text) {
          posts.add(text);
        }

        @Override
        public void postTracked(UUID submissionId, String text) {
          posts.add("TRACKED[" + submissionId + "] " + text);
        }

        @Override
        public void retract(UUID submissionId) {
          posts.add("RETRACT[" + submissionId + "]");
        }

        @Override
        public void ping(String text, List<String> roles) {
          posts.add("PING" + roles + " " + text);
        }

        @Override
        public void presence(String text) {
          presences.add(text);
        }

        @Override
        public void dm(long discordUser, String text) {
          posts.add("DM" + discordUser + " " + text);
        }

        @Override
        public void dmNotify(long discordUser, String text) {
          notified.add(discordUser + " " + text);
        }

        @Override
        public java.util.concurrent.CompletableFuture<Void> dmNotifyConfirmed(
            long discordUser, String text) {
          notified.add(discordUser + " " + text);
          return confirmations;
        }
      };

  private final DiscordRelay relay =
      new DiscordRelay(
          CONFIG,
          gateway,
          new DiscordRelay.Game(chat, scheduler, () -> List.copyOf(online), () -> now),
          new LinkedAccounts() {
            @Override
            public Optional<Long> dmTarget(UUID player, DmCategory category) {
              return Optional.ofNullable(dmTargets.get(player));
            }

            @Override
            public Optional<UUID> playerOf(long discordUser) {
              return Optional.ofNullable(linked.get(discordUser));
            }
          });

  private void runMainThread() {
    var tasks = List.copyOf(mainThread);
    mainThread.clear();
    tasks.forEach(Runnable::run);
  }

  @Test
  void postsGameChatEscaped() {
    relay.onChatLine(
        new ChatLine(
            Instant.EPOCH,
            new ChatAuthor.InGame(UUID.randomUUID(), "cool_guy"),
            "@everyone **free** stuff"));

    assertThat(posts)
        .containsExactly("**cool\\_guy**: @" + ZWSP + "everyone \\*\\*free\\*\\* stuff");
  }

  @Test
  void tracksAndRetractsSubmissionIdentifiedChatLines() {
    var registeredRetraction = new java.util.concurrent.atomic.AtomicReference<Consumer<UUID>>();
    relay.contentSafety(
        new com.shepherdjerred.thestorm.core.safety.ContentSafety() {
          @Override
          public java.util.concurrent.CompletableFuture<
                  com.shepherdjerred.thestorm.core.safety.ContentReview>
              check(com.shepherdjerred.thestorm.core.safety.ContentSubmission submission) {
            throw new UnsupportedOperationException();
          }

          @Override
          public java.util.concurrent.CompletableFuture<Void> finish(
              UUID submission, String outcome) {
            return java.util.concurrent.CompletableFuture.completedFuture(null);
          }

          @Override
          public java.util.concurrent.CompletableFuture<Void> observe(
              com.shepherdjerred.thestorm.core.safety.ContentSubmission submission,
              String outcome) {
            return java.util.concurrent.CompletableFuture.completedFuture(null);
          }

          @Override
          public java.util.concurrent.CompletableFuture<Void> overturn(
              UUID submission, UUID staff) {
            return java.util.concurrent.CompletableFuture.completedFuture(null);
          }

          @Override
          public void penalties(
              java.util.function.Function<
                      com.shepherdjerred.thestorm.core.safety.ContentPenalty,
                      java.util.concurrent.CompletableFuture<Void>>
                  handler) {}

          @Override
          public void reviews(
              java.util.function.BiFunction<
                      com.shepherdjerred.thestorm.core.safety.ContentSubmission,
                      com.shepherdjerred.thestorm.core.safety.ContentReview,
                      java.util.concurrent.CompletableFuture<Void>>
                  handler) {}

          @Override
          public void commandRoutes(java.util.function.BiFunction<UUID, String, String> routes) {}

          @Override
          public String command(UUID player, String original) {
            return original;
          }

          @Override
          public void audiences(java.util.function.BiFunction<UUID, String, String> provider) {}

          @Override
          public String audience(UUID player, String text) {
            return "global";
          }

          @Override
          public void mutes(
              java.util.function.Function<UUID, java.util.concurrent.CompletableFuture<Boolean>>
                  muted) {}

          @Override
          public void evidenceContext(
              String key, java.util.function.Function<UUID, String> provider) {}

          @Override
          public java.util.Map<String, String> evidenceContext(UUID player) {
            return java.util.Map.of();
          }

          @Override
          public void retractions(Consumer<UUID> handler) {
            registeredRetraction.set(handler);
          }
        });

    var submissionId = UUID.randomUUID();
    relay.onChatLine(
        new ChatLine(
            Instant.EPOCH,
            new ChatAuthor.InGame(UUID.randomUUID(), "Alice"),
            "hello world",
            true,
            Optional.of(submissionId),
            com.shepherdjerred.thestorm.chat.app.ChatChannel.GLOBAL));
    registeredRetraction.get().accept(submissionId);

    assertThat(posts)
        .containsExactly(
            "TRACKED[" + submissionId + "] **Alice**: hello world",
            "RETRACT[" + submissionId + "]");
  }

  @Test
  void doesNotEchoRelayedLines() {
    relay.onChatLine(new ChatLine(Instant.EPOCH, new ChatAuthor.External("D", "bob"), "hi"));

    assertThat(posts).isEmpty();
  }

  private static final long OWNER = 160509172704739328L;

  private static final TicketDetails TICKET =
      new TicketDetails(
          7,
          "survival",
          "grief",
          "urgent",
          "cool_guy",
          "@everyone **help** my chest",
          Optional.of(new TicketDetails.Location("world_nether", 10, 64, -20)));

  @Test
  void sendsEachTicketEventToTheOwnerOnlyWithTheFullReport() {
    var at = "at world\\_nether 10, 64, -20";
    var text = "@" + ZWSP + "everyone \\*\\*help\\*\\* my chest";

    relay.onTicketOpened(TICKET);
    assertThat(posts).as("nothing reaches the channel").isEmpty();
    assertThat(notified)
        .as("CONFIG turns host presence off; ticket DMs do not depend on it")
        .containsExactly(OWNER + " New #7 survival grief urgent cool\\_guy " + at + ": " + text);

    notified.clear();
    relay.onTicketEscalated(TICKET);
    assertThat(posts).isEmpty();
    assertThat(notified)
        .containsExactly(
            OWNER + " Escalated #7 survival grief urgent cool\\_guy " + at + ": " + text);

    notified.clear();
    relay.onTicketReopened(TICKET);
    assertThat(posts).isEmpty();
    assertThat(notified)
        .containsExactly(
            OWNER + " Reopened #7 survival grief urgent cool\\_guy " + at + ": " + text);

    notified.clear();
    relay.onTicketTriaged(TICKET, "Logs show **Bob** took it");
    assertThat(posts).isEmpty();
    assertThat(notified)
        .containsExactly(
            OWNER
                + " Triaged #7 survival grief urgent cool\\_guy "
                + at
                + ": "
                + text
                + " | Logs show \\*\\*Bob\\*\\* took it");
  }

  @Test
  void tellsTheOwnerAboutOnlineAndOfflineWarningsOnly() {
    var online =
        relay.onStaffWarning(
            new StaffWarningAlerts.Alert("cool_guy", "Moderator", "@everyone **spam**", true));
    var offline =
        relay.onStaffWarning(
            new StaffWarningAlerts.Alert("Wanderer", "Console", "griefing near spawn", false));

    assertThat(online).isCompleted();
    assertThat(offline).isCompleted();
    assertThat(posts).as("nothing reaches the channel").isEmpty();
    assertThat(notified)
        .containsExactly(
            OWNER
                + " Warned cool\\_guy by Moderator (shown to them now): @"
                + ZWSP
                + "everyone \\*\\*spam\\*\\*",
            OWNER
                + " Warned Wanderer by Console (offline; shown when they next join): griefing"
                + " near spawn");
  }

  @Test
  void aRefusedWarningDmFailsItsFuture() {
    confirmations =
        java.util.concurrent.CompletableFuture.failedFuture(
            new IllegalStateException("Cannot send messages to this user"));

    var sent =
        relay.onStaffWarning(new StaffWarningAlerts.Alert("Rowdy", "Moderator", "caps", true));

    assertThat(sent).isCompletedExceptionally();
  }

  @Test
  void saysWhenATicketHasNoLocation() {
    relay.onTicketOpened(
        new TicketDetails(8, "survival", "bug", "normal", "bob", "stuck", Optional.empty()));

    assertThat(posts).isEmpty();
    assertThat(notified)
        .containsExactly(OWNER + " New #8 survival bug normal bob at no location: stuck");
  }

  @Test
  void keepsTicketDmsWithinDiscordsLimit() {
    relay.onTicketTriaged(TICKET, "e".repeat(5000));

    assertThat(notified).hasSize(1);
    var dm = notified.getFirst().substring(Long.toString(OWNER).length() + 1);
    assertThat(dm).endsWith("e".repeat(DiscordRelay.MAX_TICKET_EVIDENCE - 1) + "…");
    assertThat(dm.length()).isLessThanOrEqualTo(DiscordText.DISCORD_LIMIT);
  }

  @Test
  void rendersTheShippedTicketDm() throws Exception {
    var shipped =
        switch (StrictYaml.parse(
            "discord.yml", Files.readString(DiscordConfigTest.SHIPPED), DiscordConfig.class)) {
          case Result.Ok<DiscordConfig, List<Problem>>(var value) -> value;
          case Result.Err<DiscordConfig, List<Problem>>(var problems) ->
              throw new AssertionError(problems.toString());
        };
    var shippedRelay =
        new DiscordRelay(
            shipped,
            gateway,
            new DiscordRelay.Game(chat, scheduler, () -> List.copyOf(online), () -> now),
            new LinkedAccounts() {
              @Override
              public Optional<Long> dmTarget(UUID player, DmCategory category) {
                return Optional.empty();
              }

              @Override
              public Optional<UUID> playerOf(long discordUser) {
                return Optional.empty();
              }
            });

    shippedRelay.onTicketOpened(TICKET);
    assertThat(
            shippedRelay.onStaffWarning(
                new StaffWarningAlerts.Alert(
                    "Wanderer", "Moderator", "griefing near spawn", false)))
        .isCompleted();

    assertThat(posts).isEmpty();
    assertThat(notified)
        .containsExactly(
            OWNER
                + " **New ticket #7** on survival: grief, urgent\n"
                + "From **cool\\_guy** at world\\_nether 10, 64, -20\n"
                + "> @"
                + ZWSP
                + "everyone \\*\\*help\\*\\* my chest\n"
                + "Review it in game: `/ticket view 7`",
            OWNER
                + " **Moderator warned Wanderer** (offline; shown when they next join)\n"
                + "> griefing near spawn\n"
                + "Check it in game with `/history`");
  }

  @Test
  void relaysDiscordIntoGlobalOnTheMainThread() {
    relay.onDiscordMessage(new InboundMessage("bob", "hello\nthere **friend**", false, 0));

    assertThat(relayed).as("nothing touches the game off the main thread").isEmpty();
    runMainThread();
    assertThat(relayed).containsExactly("D|bob|hello there friend");
  }

  @Test
  void dropsDiscordMessagesOnceStopping() {
    relay.onDiscordMessage(new InboundMessage("bob", "queued before stop", false, 0));
    relay.stopRelaying();
    relay.onDiscordMessage(new InboundMessage("bob", "sent during stop", false, 0));

    assertThat(mainThread).as("nothing new is scheduled once stopping").hasSize(1);
    runMainThread();
    assertThat(relayed).as("a hop queued before stop is dropped when it runs").isEmpty();
  }

  @Test
  void listAnswersWithoutTheGameOnceStopping() {
    var replies = new ArrayList<String>();
    relay.stopRelaying();

    relay.listPlayers(replies::add);

    assertThat(mainThread).isEmpty();
    assertThat(replies).containsExactly("The Storm is restarting for an update — back in a few minutes on ts-mc.net");
  }

  @Test
  void skipsBotsAndCutsLongMessages() {
    relay.onDiscordMessage(new InboundMessage("bridge", "echo", true, 0));
    relay.onDiscordMessage(new InboundMessage("bob", "x".repeat(50), false, 0));
    runMainThread();

    assertThat(relayed).singleElement().asString().startsWith("D|bob|" + "x".repeat(19));
  }

  @Test
  void postsServerEvents() {
    var alice = UUID.randomUUID();
    relay.onJoin("Alice");
    relay.onLeave("Alice");
    relay.onDeath("Alice was slain by Zombie", alice, "Alice");
    relay.onDeath(" ", alice, "Alice");
    relay.onAdvancement("Alice", "story/mine_stone", "Stone Age", true);
    relay.onAdvancement("Alice", "recipes/misc/torch", "", false);
    relay.onAdvancement("Alice", "story/secret", "Hidden", false);
    relay.addSeasonalEvents(() -> List.of(new SeasonalEvent("Storm*night*", "Nov 2")));
    relay.onServerStarted();
    relay.onSeasonalGoalMilestone("Winter *Vigil*", "Light the Vigil reached 100 lanterns.");

    assertThat(posts)
        .containsExactly(
            "**Alice** joined",
            "**Alice** left",
            "Alice was slain by Zombie\n[LiveMap](https://livemap.ts-mc.net/?player=Alice)"
                + " · [Stats](https://stats.ts-mc.net/player/"
                + alice
                + ")",
            "**Alice** got **Stone Age**",
            "The Storm is online",
            "Storm\\*night\\* until Nov 2",
            "**Winter \\*Vigil\\*** · Light the Vigil reached 100 lanterns.");
    assertThat(relay.stopMessage()).isEqualTo("The Storm is restarting for an update — back in a few minutes on ts-mc.net");
    assertThat(relay.status()).isEqualTo("Online");
  }

  @Test
  void listsPlayersOnTheMainThread() {
    var replies = new ArrayList<String>();
    online.add("Bob");
    online.add("alice");

    relay.listPlayers(replies::add);

    assertThat(replies).isEmpty();
    runMainThread();
    assertThat(replies).containsExactly("Online (2): alice, Bob");

    online.clear();
    relay.listPlayers(replies::add);
    runMainThread();
    assertThat(replies).last().isEqualTo("Nobody is online.");
  }

  @Test
  void postsSearchAndDestroyLobbiesAndResults() {
    relay.onRwfLobbyOpened("Alice_");
    relay.onRwfMatchEnded(
        new SndMatchResult(
            "Desert *Ruins*",
            Optional.of("Red Team"),
            List.of("bob", "Alice"),
            List.of("bob", "Alice", "Carol"),
            Duration.ofSeconds(725),
            List.of()));
    relay.onRwfMatchEnded(
        new SndMatchResult(
            "Docks",
            Optional.empty(),
            List.of(),
            List.of("Carol", "alice"),
            Duration.ofSeconds(42),
            List.of()));

    assertThat(posts)
        .containsExactly(
            "PING[123456789012345678] <@&123456789012345678> **Alice\\_** opened a Search and"
                + " Destroy lobby",
            "Desert \\*Ruins\\*: **Red Team** won in 12m 5s. GG Alice, bob" + MATCH_LINKS,
            "Docks: draw after 42s: alice, Carol" + MATCH_LINKS);
  }

  @Test
  void pingsEachGamesLobbyOncePerCooldown() {
    relay.onRwfLobbyOpened("Alice");
    relay.onArenaLobbyOpened("Rustworks", "Bob");
    now = now.plus(Duration.ofMinutes(29));
    relay.onRwfLobbyOpened("Carol");
    now = now.plus(Duration.ofMinutes(1));
    relay.onRwfLobbyOpened("Dave");

    assertThat(posts)
        .containsExactly(
            "PING[123456789012345678] <@&123456789012345678> **Alice** opened a Search and Destroy"
                + " lobby",
            "PING[123456789012345678] <@&123456789012345678> **Bob** opened Rustworks",
            "**Carol** opened a Search and Destroy lobby",
            "PING[123456789012345678] <@&123456789012345678> **Dave** opened a Search and Destroy"
                + " lobby");
  }

  @Test
  void postsArenaBossWavesRunsAndRecords() {
    relay.onArenaBossWave("Rust*works*", 30, "The Foreman");
    relay.onArenaRunEnded(
        new ArenaRunResult(
            "Rustworks",
            "Ominous II",
            List.of(
                new ArenaRunResult.Player(UUID.randomUUID(), "bob", 31),
                new ArenaRunResult.Player(UUID.randomUUID(), "Alice", 34)),
            false));
    relay.onArenaRunEnded(
        new ArenaRunResult(
            "Rustworks",
            "Ominous II",
            List.of(new ArenaRunResult.Player(UUID.randomUUID(), "Carol", 50)),
            true));

    assertThat(posts)
        .containsExactly(
            "Rust\\*works\\* boss wave 30: The Foreman",
            "Rustworks (Ominous II) over at 34: Alice (34), bob (31)" + MATCH_LINKS,
            "Rustworks (Ominous II) record 50: Carol (50)" + MATCH_LINKS);
  }

  @Test
  void postsTownQuestAndSkillMilestones() {
    var town = UUID.randomUUID();
    var alice = UUID.randomUUID();
    var bob = UUID.randomUUID();
    var map = "https://livemap.ts-mc.net/#world:8:64:-8:250:0:0:0:0:perspective";
    relay.onTownFounded("Rivers*end*", alice, "Alice", map);
    relay.onTownGrew(town, "Riversend", 24, map);
    relay.onTownGrew(town, "Riversend", 25, map);
    relay.onTownGrew(town, "Riversend", 25, map);
    relay.onQuestMilestone(bob, "Bob", "The Storm Watch");
    relay.onSkillLevelUp("Carol", "Mining", 98, 99);
    relay.onSkillLevelUp("Carol", "Mining", 99, 201);

    assertThat(posts)
        .containsExactly(
            "**Alice** founded Rivers\\*end\\*\n[LiveMap]("
                + map
                + ") · [Stats](https://stats.ts-mc.net/player/"
                + alice
                + ")",
            "Riversend claims 25\n[LiveMap](" + map + ") · [Stats](https://stats.ts-mc.net/)",
            "**Bob** completed The Storm Watch\n[LiveMap](https://livemap.ts-mc.net/?player=Bob)"
                + " · [Stats](https://stats.ts-mc.net/player/"
                + bob
                + ")",
            "**Carol** Mining 200");
  }

  @Test
  void presenceSumsUpPlayersAndGamesAtMostOncePerInterval() {
    online.add("Alice");
    relay.onJoin("Alice");
    relay.onActivity("rwf", Optional.of("S&D: 6 playing"));
    runMainThread();
    assertThat(presences).containsExactly("1 online · S&D: 6 playing");
    assertThat(later).containsExactly(Duration.ZERO);

    now = now.plusSeconds(5);
    relay.onActivity("arena:rustworks", Optional.of("Rustworks: wave 41"));
    relay.onActivity("arena:rustworks", Optional.of("Rustworks: wave 41"));
    assertThat(later)
        .as("one pending refresh, held to the interval")
        .hasSize(2)
        .last()
        .isEqualTo(Duration.ofSeconds(15));
    runMainThread();
    assertThat(presences).last().isEqualTo("1 online · Rustworks: wave 41 · S&D: 6 playing");

    online.clear();
    now = now.plusSeconds(30);
    relay.onActivity("rwf", Optional.empty());
    relay.onActivity("arena:rustworks", Optional.empty());
    runMainThread();
    assertThat(presences).last().isEqualTo("Online");
  }

  @Test
  void moduleCommandsRegisterOnceAndCannotShadowBuiltIns() {
    var changes = new ArrayList<String>();
    relay.onCommandsChanged(() -> changes.add("changed"));
    var top =
        new DiscordCommand(
            "arena-top",
            "Best waves",
            List.of(new DiscordCommand.Option("arena", "Which arena", false)),
            Duration.ZERO,
            (request, reply) -> reply.accept("top " + request.options()));

    relay.addCommand(top);

    assertThat(relay.commands()).containsExactly(top);
    assertThat(relay.command("arena-top")).contains(top);
    assertThat(changes).containsExactly("changed");
    org.assertj.core.api.Assertions.assertThatThrownBy(() -> relay.addCommand(top))
        .isInstanceOf(IllegalArgumentException.class);
    org.assertj.core.api.Assertions.assertThatThrownBy(() ->
            relay.addCommand(
                new DiscordCommand("list", "x", List.of(), Duration.ZERO, (o, r) -> {})))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void statusListsPlayersAndGamesOnTheMainThread() {
    var replies = new ArrayList<String>();
    online.add("Alice");
    relay.onActivity("rwf", Optional.of("S&D: 2 playing"));
    mainThread.clear();

    relay.status(replies::add);
    assertThat(replies).isEmpty();
    runMainThread();

    assertThat(replies).containsExactly("Online (1): Alice\n• S&D: 2 playing");
  }

  @Test
  void resultsAreSentToPlayersWhoAskedForThem() {
    var alice = UUID.randomUUID();
    var bob = UUID.randomUUID();
    dmTargets.put(alice, 42L);

    relay.onRwfMatchEnded(
        new SndMatchResult(
            "Docks",
            Optional.empty(),
            List.of(),
            List.of("Alice", "Bob"),
            Duration.ofSeconds(42),
            List.of(alice, bob)));
    relay.onArenaRunEnded(
        new ArenaRunResult(
            "Rustworks",
            "Ominous I",
            List.of(
                new ArenaRunResult.Player(bob, "Bob", 3),
                new ArenaRunResult.Player(alice, "Alice", 4)),
            false));

    assertThat(posts)
        .containsExactly(
            "Docks: draw after 42s: Alice, Bob" + MATCH_LINKS,
            "DM42 Docks: draw after 42s: Alice, Bob",
            "Rustworks (Ominous I) over at 4: Alice (4), Bob (3)" + MATCH_LINKS,
            "DM42 Rustworks (Ominous I) over at 4: Alice (4), Bob (3)");
  }

  @Test
  void writeCommandsKnowTheLinkedPlayerAndCoolDownPerUser() {
    var alice = UUID.randomUUID();
    linked.put(42L, alice);
    var replies = new ArrayList<String>();
    var mail =
        new DiscordCommand(
            "mail",
            "Send a letter",
            List.of(),
            Duration.ofSeconds(30),
            (request, reply) ->
                reply.accept(
                    request.discordUser()
                        + " as "
                        + request.player().map(UUID::toString).orElse("nobody")));

    relay.answer(mail, java.util.Map.of(), 42L, replies::add);
    relay.answer(mail, java.util.Map.of(), 7L, replies::add);
    now = now.plusSeconds(10);
    relay.answer(mail, java.util.Map.of(), 42L, replies::add);
    now = now.plusSeconds(20);
    relay.answer(mail, java.util.Map.of(), 42L, replies::add);

    assertThat(replies)
        .containsExactly(
            "42 as " + alice,
            "7 as nobody",
            "Wait 20s before using /mail again.",
            "42 as " + alice);
  }

  @Test
  void postsNonGlobalChannelsWithPrefixAndTracksSubmissions() {
    var submissionId = UUID.randomUUID();
    relay.onChatLine(
        new ChatLine(
            Instant.EPOCH,
            new ChatAuthor.InGame(UUID.randomUUID(), "Alice"),
            "push blue",
            true,
            Optional.of(submissionId),
            com.shepherdjerred.thestorm.chat.app.ChatChannel.TEAM));
    relay.onChatLine(
        new ChatLine(
            Instant.EPOCH,
            new ChatAuthor.InGame(UUID.randomUUID(), "Bob"),
            "nice try",
            false,
            Optional.empty(),
            com.shepherdjerred.thestorm.chat.app.ChatChannel.DEAD));
    relay.onChatLine(
        new ChatLine(
            Instant.EPOCH,
            new ChatAuthor.InGame(UUID.randomUUID(), "Cara"),
            "meet at spawn",
            false,
            Optional.empty(),
            com.shepherdjerred.thestorm.chat.app.ChatChannel.WAR));

    assertThat(posts)
        .containsExactly(
            "TRACKED[" + submissionId + "] [Team] **Alice**: push blue",
            "[Dead] **Bob**: nice try",
            "[War] **Cara**: meet at spawn");
  }

  @Test
  void postsEscapedFirstJoinMessage() {
    relay.onFirstJoin("New_Player");

    assertThat(posts).containsExactly("**New\\_Player** joined for the first time!");
  }

  @Test
  void postsRwfHumanMatchEventsEscaped() {
    relay.onRwfMatchStarted("Docks", List.of("Bob", "Alice_1"));
    relay.onRwfDeath(
        new SndDeathEvent("%Killed% was shot by %Killer%", "cool_guy", Optional.of("pro_sniper")));
    relay.onRwfDeath(
        new SndDeathEvent("%Killed% tried to swim in lava", "cool_guy", Optional.of("pro_sniper")));
    relay.onRwfDeath(new SndDeathEvent("%Killed% fell to their death", "Alice", Optional.empty()));
    relay.onRwfKillstreak("Alice_1", 3, Optional.empty());
    relay.onRwfKillstreak("Alice_1", 4, Optional.of("supply crate"));
    relay.onRwfBombArmed(List.of("Bob", "Alice_1"), "Blue Team's bomb");
    relay.onRwfBombDefused(List.of("Alice_1"), "their bomb");
    relay.onRwfBombExploded("Blue Team", false);
    relay.onRwfBombExploded("Red Team", true);
    relay.onRwfLastManStanding("Alice_1", "Red Team");

    assertThat(posts)
        .containsExactly(
            "Search and Destroy began on **Docks**: Alice\\_1, Bob",
            "S&D: **cool\\_guy** was shot by **pro\\_sniper**",
            "S&D: **cool\\_guy** tried to swim in lava (by **pro\\_sniper**)",
            "S&D: **Alice** fell to their death",
            "S&D: **Alice\\_1** is on a killstreak of **3**!",
            "S&D: **Alice\\_1** is on a killstreak of **4** (supply crate)!",
            "S&D: **Alice\\_1, Bob** armed Blue Team's bomb!",
            "S&D: **Alice\\_1** defused their bomb!",
            "S&D: **Blue Team**'s bomb exploded!",
            "S&D: **Red Team**'s nuke exploded!",
            "S&D: **Alice\\_1** is last man standing for **Red Team**!");
  }
}
