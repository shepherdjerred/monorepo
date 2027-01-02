package com.shepherdjerred.thestorm.mail.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.suggestion.Suggestion;
import com.shepherdjerred.thestorm.chat.app.MessagingPolicy;
import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.expansion.ExpansionSettings;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.mail.adapter.db.JooqLetters;
import com.shepherdjerred.thestorm.mail.app.Letters;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.BooleanSupplier;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.command.CommandSender;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class MailCommandsTest {
  private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
  private static final Letters.Limits LIMITS = new Letters.Limits(2000, 10, 1);

  @TempDir Path directory;
  private ServerMock server;
  private StormDatabase database;
  private JooqLetters letters;
  private ModuleContext context;
  private final Map<UUID, String> names = new HashMap<>();
  private final Set<UUID> friendIds = new HashSet<>();
  private final Set<UUID> ignoring = new HashSet<>();
  private final Set<String> closed = new HashSet<>();
  private final List<MessagingPolicy.BatchAttempt> checked = new ArrayList<>();
  private final List<String> delivered = new ArrayList<>();

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    database = StormDatabase.open(directory.resolve("mail.db"));
    database.migrate("mail", getClass().getClassLoader());
    letters = new JooqLetters(database);
    var services = new Services();
    services.provide(ExpansionSettings.class, new ExpansionSettings(2000, 10, 1, 10, 8, 8, 5));
    services.provide(
        ManagedGameplay.class,
        new ManagedGameplay(
            (key, id) -> CompletableFuture.completedFuture(!closed.contains(key + ":" + id)),
            () -> {}));
    services.provide(MessagingPolicy.class, policy());
    services.provide(Friends.class, friends());
    var playerDirectory =
        new PlayerDirectory() {
          @Override
          public CompletableFuture<Optional<KnownPlayer>> byName(String name) {
            return CompletableFuture.completedFuture(
                names.entrySet().stream()
                    .filter(entry -> entry.getValue().equalsIgnoreCase(name))
                    .map(entry -> new KnownPlayer(entry.getKey(), entry.getValue(), NOW))
                    .findFirst());
          }

          @Override
          public CompletableFuture<Optional<KnownPlayer>> byId(UUID id) {
            return CompletableFuture.completedFuture(
                Optional.ofNullable(names.get(id)).map(name -> new KnownPlayer(id, name, NOW)));
          }
        };
    services.provide(PlayerDirectory.class, playerDirectory);
    var plugin = MockBukkit.createMockPlugin();
    context = testContext(plugin, database, services, directory);
  }

  static ModuleContext testContext(
      org.bukkit.plugin.java.JavaPlugin plugin,
      StormDatabase database,
      Services services,
      Path directory) {
    return new ModuleContext(
        plugin,
        plugin.getLifecycleManager(),
        directScheduler(),
        new DirectComputePool(),
        database,
        services,
        directory,
        () -> NOW,
        RandomGenerator.getDefault(),
        plugin.getComponentLogger(),
        ProductAnalytics.disabled());
  }

  @AfterEach
  void stop() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void mailStaysInTheMailboxInsideASealedWorld() {
    assertThat(MailCommands.withholds(true)).isTrue();
    assertThat(MailCommands.withholds(false)).isFalse();
  }

  @Test
  void aFriendLetterReportsWhoGotItAndWhoWasSkippedWithoutSayingWhy() {
    var sender = server.addPlayer("Viewer");
    var amy = befriend(server.addPlayer("Amy"));
    var bea = befriendOffline("Bea");
    var cy = befriend(server.addPlayer("Cy"));
    var di = befriend(server.addPlayer("Di"));
    var ed = befriend(server.addPlayer("Ed"));
    ignoring.add(cy.getUniqueId());
    closed.add(ManagedGameplay.LETTERS + ":" + di.getUniqueId());
    await(
        letters.send(
            new Letters.Letter(
                UUID.randomUUID(),
                UUID.randomUUID(),
                "Other",
                ed.getUniqueId(),
                "Full",
                NOW,
                false),
            LIMITS));

    friendLetters().send(sender, "hello friends");
    var lines = await(sender, 2);

    assertThat(lines)
        .containsExactly(
            "Letter sent to Amy, Bea (2).",
            "Not delivered to: Cy (cannot receive letters), Di (cannot receive letters),"
                + " Ed (mailbox full).");
    assertThat(await(letters.inbox(amy.getUniqueId())))
        .extracting(Letters.Letter::text)
        .containsExactly("hello friends");
    assertThat(await(letters.inbox(bea)))
        .extracting(Letters.Letter::text)
        .containsExactly("hello friends");
    assertThat(await(letters.inbox(cy.getUniqueId()))).isEmpty();
    assertThat(await(letters.inbox(di.getUniqueId()))).isEmpty();
    assertThat(await(letters.inbox(ed.getUniqueId()))).hasSize(1);
    assertThat(checked).hasSize(1);
    assertThat(checked.getFirst().addressees())
        .extracting(MessagingPolicy.Addressee::id)
        .containsExactlyInAnyOrder(amy.getUniqueId(), bea, cy.getUniqueId(), ed.getUniqueId());
    assertThat(delivered)
        .as("batch acceptance owns repeat state; completion must not overwrite newer text")
        .isEmpty();
    assertThat(
            net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText()
                .serialize(java.util.Objects.requireNonNull(amy.nextComponentMessage())))
        .isEqualTo("[Mail]: A letter from Viewer arrived. Click here or use /mail to read it.");
  }

  @Test
  void theReplyNamesRecipientsAndSkippedFriends() {
    var sender = server.addPlayer("Viewer");
    var amy = befriend(server.addPlayer("Amy"));
    var cy = befriend(server.addPlayer("Cy"));
    ignoring.add(cy.getUniqueId());

    friendLetters().send(sender, "hi");
    var lines = await(sender, 2);

    assertThat(lines)
        .containsExactly(
            "Letter sent to Amy (1).", "Not delivered to: Cy (cannot receive letters).");
    assertThat(
            net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText()
                .serialize(java.util.Objects.requireNonNull(amy.nextComponentMessage())))
        .isEqualTo("[Mail]: A letter from Viewer arrived. Click here or use /mail to read it.");
  }

  @Test
  void aMailboxThatIsFullIsReportedAndTheOthersStillGetTheLetter() {
    var sender = server.addPlayer("Viewer");
    var amy = befriend(server.addPlayer("Amy"));
    var bea = befriendOffline("Bea");
    await(
        letters.send(
            new Letters.Letter(
                UUID.randomUUID(), UUID.randomUUID(), "Other", bea, "Full", NOW, false),
            LIMITS));

    friendLetters().send(sender, "hi");
    var lines = await(sender, 2);

    assertThat(lines)
        .containsExactly("Letter sent to Amy (1).", "Not delivered to: Bea (mailbox full).");
    assertThat(await(letters.inbox(amy.getUniqueId()))).hasSize(1);
  }

  @Test
  void aSecondFriendLetterWithinTheIntervalIsRefusedOnce() {
    var sender = server.addPlayer("Viewer");
    befriend(server.addPlayer("Amy"));
    friendLetters().send(sender, "first");
    await(sender, 1);

    friendLetters().send(sender, "second");

    assertThat(await(sender, 1)).containsExactly("Wait 10 seconds between letters.");
  }

  @Test
  void aPolicyRefusalIsRelayedAndNothingIsWritten() {
    var sender = server.addPlayer("Viewer");
    var amy = befriend(server.addPlayer("Amy"));

    friendLetters().send(sender, "rude text");

    assertThat(await(sender, 1)).containsExactly("That letter breaks the chat rules.");
    assertThat(await(letters.inbox(amy.getUniqueId()))).isEmpty();
  }

  @Test
  void aSenderWithoutFriendsIsToldHowToAddSome() {
    var sender = server.addPlayer("Viewer");

    friendLetters().send(sender, "hello");

    assertThat(sender.nextMessage())
        .isEqualTo("You have no friends to mail. Add some with /friend add <player>.");
  }

  @Test
  void mailSendCompletesFriendsFirstIncludingOfflineFriends() {
    var viewer = server.addPlayer("Viewer");
    befriend(server.addPlayer("Zed"));
    server.addPlayer("Amy");
    befriend(server.addPlayer("Mia"));
    befriendOffline("Bea");
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    var root = Commands.literal("mail");
    new LetterCommands(context, letters).decorate(root);
    dispatcher.getRoot().addChild(root.build());
    var source = source(viewer);

    var all = dispatcher.getCompletionSuggestions(dispatcher.parse("mail send ", source)).join();
    var some = dispatcher.getCompletionSuggestions(dispatcher.parse("mail send b", source)).join();

    // Brigadier clients may re-sort what they are sent; the server's order is what is asserted.
    assertThat(all.getList())
        .extracting(Suggestion::getText)
        .containsExactly("Mia", "Zed", "Bea", "Amy");
    assertThat(some.getList()).extracting(Suggestion::getText).containsExactly("Bea");
  }

  @Test
  void mailFriendsIsAnArgumentTakingLiteralBesideSend() {
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    var root = Commands.literal("mail");
    new LetterCommands(context, letters).decorate(root);
    dispatcher.getRoot().addChild(root.build());

    var parsed = dispatcher.parse("mail friends hello there", source(server.addPlayer("Viewer")));

    assertThat(parsed.getReader().canRead()).isFalse();
    assertThat(parsed.getContext().getArguments()).containsKey("text");
  }

  @Test
  void theReadButtonLooksClickableAndOpensTheLetter() {
    var id = UUID.randomUUID();
    var letter =
        new Letters.Letter(id, UUID.randomUUID(), "Amy", UUID.randomUUID(), "hi", NOW, false);

    var button = LetterCommands.entry(letter).children().getLast();

    assertThat(button.clickEvent()).isEqualTo(ClickEvent.runCommand("/mail read " + id));
    assertThat(button.color()).isEqualTo(NamedTextColor.GREEN);
    assertThat(button.hoverEvent())
        .isEqualTo(HoverEvent.showText(Component.text("Open this letter from Amy")));
  }

  @Test
  void staffMailComesFromTheServerAndReachesOfflinePlayers() throws Exception {
    var bea = befriendOffline("Bea");
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    var root = Commands.literal("mail");
    new LetterCommands(context, letters).decorate(root);
    dispatcher.getRoot().addChild(root.build());
    var console = server.getConsoleSender();

    dispatcher.execute("mail staff Bea Your camp is safe.", source(console));
    waitFor(() -> !await(letters.inbox(bea)).isEmpty());

    var letter = await(letters.inbox(bea)).getFirst();
    assertThat(letter.sender()).isEqualTo(Letters.SERVER);
    assertThat(letter.senderName()).isEqualTo("The Storm");
    assertThat(letter.text()).isEqualTo("Your camp is safe.");
  }

  @Test
  void onlyStaffMaySendAsTheServerAndTheConsoleHasNoMailbox() {
    var root = Commands.literal("mail");
    new LetterCommands(context, letters).decorate(root);
    var node = root.build();
    var player = source(server.addPlayer("Viewer"));
    var console = source(server.getConsoleSender());

    assertThat(node.getChild("staff").canUse(player)).isFalse();
    assertThat(node.getChild("staff").canUse(console)).isTrue();
    assertThat(node.getChild("send").canUse(player)).isTrue();
    assertThat(node.getChild("send").canUse(console)).isFalse();
  }

  @Test
  void staffMailExplainsAnUnknownPlayerAndAFullMailbox() {
    var staff = server.addPlayer("Mod");
    befriendOffline("Bea");
    var staffLetters = new StaffLetters(context, letters, LIMITS);

    staffLetters.send(staff, "Nobody", "hi");
    assertThat(await(staff, 1)).containsExactly("No player with that username has joined.");
    staffLetters.send(staff, "Bea", "first");
    assertThat(await(staff, 1)).containsExactly("Letter sent to Bea from The Storm.");
    staffLetters.send(staff, "Bea", "second");
    assertThat(await(staff, 1)).containsExactly("That mailbox is full.");
  }

  private FriendLetters friendLetters() {
    return new FriendLetters(context, letters, LIMITS, new MainThreadCallbacks(context));
  }

  private PlayerMock befriend(PlayerMock friend) {
    friendIds.add(friend.getUniqueId());
    names.put(friend.getUniqueId(), friend.getName());
    return friend;
  }

  private UUID befriendOffline(String name) {
    var id = UUID.nameUUIDFromBytes(name.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    friendIds.add(id);
    names.put(id, name);
    return id;
  }

  private Friends friends() {
    return new Friends() {
      @Override
      public boolean areFriends(UUID a, UUID b) {
        return friendIds.contains(a) || friendIds.contains(b);
      }

      @Override
      public Set<UUID> friendsOf(UUID player) {
        return Set.copyOf(friendIds);
      }

      @Override
      public boolean autoAcceptsTeleportFrom(UUID target, UUID requester) {
        return false;
      }

      @Override
      public Optional<String> knownName(UUID player) {
        return Optional.ofNullable(names.get(player));
      }
    };
  }

  private MessagingPolicy policy() {
    return new MessagingPolicy() {
      @Override
      public Result<String, String> letter(Attempt attempt) {
        throw new UnsupportedOperationException();
      }

      @Override
      public Result<BatchVerdict, String> letterToMany(BatchAttempt attempt) {
        checked.add(attempt);
        if (attempt.text().contains("rude"))
          return Result.err("That letter breaks the chat rules.");
        var deliverable = new ArrayList<UUID>();
        var refused = new ArrayList<UUID>();
        for (var addressee : attempt.addressees())
          (ignoring.contains(addressee.id()) ? refused : deliverable).add(addressee.id());
        return Result.ok(new BatchVerdict(attempt.text(), deliverable, refused));
      }

      @Override
      public void delivered(UUID sender, String text) {
        delivered.add(text);
      }
    };
  }

  private static Scheduler directScheduler() {
    return new Scheduler() {
      @Override
      public void runOnMainThread(Runnable task) {
        task.run();
      }

      @Override
      public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
        throw new UnsupportedOperationException();
      }

      @Override
      public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
        throw new UnsupportedOperationException();
      }

      @Override
      public Executor mainThread() {
        return Runnable::run;
      }
    };
  }

  static CommandSourceStack source(CommandSender viewer) {
    return (CommandSourceStack)
        java.lang.reflect.Proxy.newProxyInstance(
            CommandSourceStack.class.getClassLoader(),
            new Class<?>[] {CommandSourceStack.class},
            (proxy, method, args) -> {
              if ("getSender".equals(method.getName())) return viewer;
              throw new UnsupportedOperationException(method.getName());
            });
  }

  /** The next {@code count} messages the player received, waiting for them to arrive. */
  static List<String> await(PlayerMock player, int count) {
    var lines = new ArrayList<String>();
    waitFor(() -> {
      var line = player.nextMessage();
      while (line != null) {
        lines.add(line);
        line = player.nextMessage();
      }
      return lines.size() >= count;
    });
    return lines;
  }

  private static void waitFor(BooleanSupplier condition) {
    var deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
    while (!condition.getAsBoolean()) {
      if (System.nanoTime() > deadline) throw new AssertionError("timed out");
      Thread.onSpinWait();
    }
  }

  static <T> T await(CompletableFuture<T> future) {
    return future.orTimeout(10, java.util.concurrent.TimeUnit.SECONDS).join();
  }
}
