package com.shepherdjerred.thestorm.essentials.paper;

import static com.shepherdjerred.thestorm.essentials.testing.PaperHarness.messages;
import static java.util.Objects.requireNonNull;
import static java.util.concurrent.CompletableFuture.failedFuture;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.PlayerJoinAnnouncementEvent;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.world.WorldExits;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqHomeImport;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqHomeStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqModerationLogStore;
import com.shepherdjerred.thestorm.essentials.domain.home.HistoricalHome;
import com.shepherdjerred.thestorm.essentials.domain.moderation.AuditEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.LoggedEntry;
import com.shepherdjerred.thestorm.essentials.domain.moderation.ModerationAction;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import io.papermc.paper.connection.PlayerConnection;
import io.papermc.paper.event.connection.PlayerConnectionValidateLoginEvent;
import java.io.IOException;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import tools.jackson.databind.json.JsonMapper;

/**
 * The Paper adapters on MockBukkit: commands reach essentials through Brigadier, as they would on a
 * server where they replace the vanilla commands of the same names.
 */
final class EssentialsPaperTest {

  @TempDir Path directory;
  PaperHarness harness;

  @AfterEach
  void stop() {
    if (harness != null) {
      harness.close();
    }
  }

  List<AuditEntry> log(UUID player) {
    return logged(player).stream().map(LoggedEntry::entry).toList();
  }

  /** Comfortably past the five seconds warnings wait after a join. */
  static final long AFTER_JOIN_TICKS = 160;

  List<LoggedEntry> logged(UUID player) {
    return new JooqModerationLogStore(harness.database).history(player, 10).join();
  }

  /** Runs ticks until {@code player} has been sent a message containing all of {@code parts}. */
  List<String> awaitLine(PlayerMock player, String... parts) {
    var seen = new ArrayList<String>();
    harness.until(() -> {
      seen.addAll(messages(player));
      return seen.stream().anyMatch(line -> List.of(parts).stream().allMatch(line::contains));
    });
    return seen;
  }

  private static PlayerConnection connection() {
    return PlayerConnection.class.cast(
        Proxy.newProxyInstance(
            PlayerConnection.class.getClassLoader(),
            new Class<?>[] {PlayerConnection.class},
            (proxy, method, arguments) -> {
              throw new UnsupportedOperationException(
                  "The admission fixture does not use " + method.getName());
            }));
  }

  @Test
  void importedLocationsUseNormalHomeCommands() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var player = harness.server.addPlayer("Returner");
    player.setOp(true);
    var old = new Position("world", 2.5, 5, 2.5, 0, 0);
    new JooqHomeImport(harness.database)
        .importHomes(List.of(new HistoricalHome(player.getUniqueId(), "2015", old)))
        .join();
    player.performCommand("homes");
    harness.awaitMessage(player, "home");
    player.performCommand("delhome home");
    harness.until(
        () -> new JooqHomeStore(harness.database).homes(player.getUniqueId()).join().isEmpty());
  }

  @Test
  void maintenanceAdmissionIsOwnerScopedAndDoesNotEvictAnOnlineHuman() throws IOException {
    harness = PaperHarness.start(directory, new FakeWallets());
    var player = harness.server.addPlayer("Builder");
    var console = harness.server.getConsoleSender();
    harness.server.dispatchCommand(console, "storm-maintenance begin 2026q4");
    assertThat(console.nextMessage()).contains("\"state\":\"occupied\"", "\"players\":1");
    assertThat(player.isOnline()).isTrue();
    var before = new PlayerConnectionValidateLoginEvent(connection(), null);
    harness.server.getPluginManager().callEvent(before);
    assertThat(before.isAllowed()).isTrue();
    player.disconnect();
    harness.server.dispatchCommand(console, "storm-maintenance begin 2026q4");
    var response = new JsonMapper().readTree(console.nextMessage());
    var contract =
        new JsonMapper().readTree(Files.readString(Path.of("../../../maintenance-status.json")));
    assertThat(response.get("schemaVersion").intValue())
        .isEqualTo(contract.get("schemaVersion").intValue());
    assertThat(response.get("state").stringValue()).isEqualTo("ready");
    assertThat(response.get("owner").stringValue())
        .matches(contract.get("ownerPattern").stringValue());
    var blocked = new PlayerConnectionValidateLoginEvent(connection(), null);
    harness.server.getPluginManager().callEvent(blocked);
    assertThat(blocked.isAllowed()).isFalse();
    assertThat(
            PlainTextComponentSerializer.plainText()
                .serialize(requireNonNull(blocked.getKickMessage())))
        .contains("maintenance");
    harness.server.dispatchCommand(console, "storm-maintenance end another-owner");
    assertThat(console.nextMessage()).contains("\"state\":\"conflict\"");
    harness.server.dispatchCommand(console, "storm-maintenance end 2026q4");
    assertThat(console.nextMessage()).contains("\"state\":\"open\"");
    var after = new PlayerConnectionValidateLoginEvent(connection(), null);
    harness.server.getPluginManager().callEvent(after);
    assertThat(after.isAllowed()).isTrue();
  }

  @Test
  void kickIsOursAndIsAudited() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var griefer = harness.server.addPlayer("Griefer");

    var handled =
        harness.server.dispatchCommand(harness.server.getConsoleSender(), "kick Griefer spamming");

    assertThat(handled).isTrue();
    harness.until(() -> !griefer.isOnline());
    assertThat(griefer.isOnline()).isFalse();
    harness.until(() -> !log(griefer.getUniqueId()).isEmpty());
    assertThat(log(griefer.getUniqueId()))
        .singleElement()
        .satisfies(entry -> {
          assertThat(entry.action()).isEqualTo(ModerationAction.KICK);
          assertThat(entry.reason()).isEqualTo("spamming");
        });
  }

  @Test
  void banIsOursAndKicksOnceRecorded() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var griefer = harness.server.addPlayer("Griefer");
    assertThat(griefer.isOnline()).as("the ban target joined successfully").isTrue();

    harness.server.dispatchCommand(
        harness.server.getConsoleSender(), "tempban Griefer 3d griefing");

    harness.until(() -> !griefer.isOnline());
    assertThat(log(griefer.getUniqueId()))
        .singleElement()
        .satisfies(entry -> {
          assertThat(entry.action()).isEqualTo(ModerationAction.BAN);
          assertThat(entry.expiresAt()).isPresent();
        });
  }

  @Test
  void exemptPlayersCannotBeKickedOrBanned() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var moderator = harness.server.addPlayer("Moderator");
    moderator.setOp(true);
    var admin = harness.server.addPlayer("Admin");
    admin.setOp(true);
    messages(moderator);

    moderator.performCommand("ban Admin abuse");
    moderator.performCommand("kick Admin abuse");

    var observed = new ArrayList<String>();
    harness.until(() -> {
      observed.addAll(messages(moderator));
      return observed.stream().filter(m -> m.contains("exempt")).count() == 2;
    });
    assertThat(observed).filteredOn(m -> m.contains("exempt")).hasSize(2);
    assertThat(admin.isOnline()).isTrue();
    assertThat(log(admin.getUniqueId())).isEmpty();
  }

  @Test
  void onlyTheConsoleMayBanAnOfflinePlayer() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var moderator = harness.server.addPlayer("Moderator");
    moderator.setOp(true);
    var absent = UUID.fromString("00000000-0000-0000-0000-0000000000ff");
    messages(moderator);

    moderator.performCommand("ban " + absent + " griefing");

    var observed = new ArrayList<String>();
    harness.until(() -> {
      observed.addAll(messages(moderator));
      return observed.stream().anyMatch(m -> m.contains("Use the console"));
    });
    assertThat(observed).anyMatch(m -> m.contains("Use the console"));
    harness.server.dispatchCommand(
        harness.server.getConsoleSender(), "ban " + absent + " griefing");
    harness.until(() -> !log(absent).isEmpty());
  }

  @Test
  void theBanListNamesOfflinePlayersAndNeverShowsAnId() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var moderator = harness.server.addPlayer("Moderator");
    moderator.setOp(true);
    var known = UUID.fromString("00000000-0000-0000-0000-0000000000aa");
    var stranger = UUID.fromString("00000000-0000-0000-0000-0000000000bb");
    harness.players.recordJoin(known, "Griefer", java.time.Instant.EPOCH).join();
    var console = harness.server.getConsoleSender();
    harness.server.dispatchCommand(console, "ban " + known + " griefing");
    harness.server.dispatchCommand(console, "ban " + stranger + " spam");
    harness.until(() -> !log(known).isEmpty() && !log(stranger).isEmpty());
    messages(moderator);

    moderator.performCommand("banlist");

    var observed = new ArrayList<String>();
    harness.until(() -> {
      observed.addAll(messages(moderator));
      return observed.stream()
          .anyMatch(m -> m.contains("Unknown player (permanent") && m.contains("spam"));
    });
    assertThat(observed).anyMatch(m -> m.contains("Griefer (permanent") && m.contains("griefing"));
    assertThat(observed)
        .anyMatch(m -> m.contains("Unknown player (permanent") && m.contains("spam"));
    assertThat(observed)
        .noneMatch(m -> m.contains(known.toString()) || m.contains(stranger.toString()));
  }

  @Test
  void aWarningReachesAnOnlinePlayerAtOnceAndIsListedInHistory() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var moderator = harness.server.addPlayer("Moderator");
    moderator.setOp(true);
    var rowdy = harness.server.addPlayer("Rowdy");
    messages(moderator);
    messages(rowdy);

    moderator.performCommand("warn Rowdy spamming caps in chat");

    awaitLine(rowdy, "Staff warned you: spamming caps in chat", "from Moderator");
    assertThat(rowdy.isOnline()).isTrue();
    awaitLine(moderator, "Moderator warned Rowdy: spamming caps in chat");
    harness.until(() -> logged(rowdy.getUniqueId()).getFirst().deliveredAt().isPresent());
    assertThat(log(rowdy.getUniqueId()))
        .singleElement()
        .satisfies(entry -> {
          assertThat(entry.action()).isEqualTo(ModerationAction.WARN);
          assertThat(entry.actor().name()).isEqualTo("Moderator");
          assertThat(entry.reason()).isEqualTo("spamming caps in chat");
        });

    moderator.performCommand("history Rowdy");

    awaitLine(moderator, "warn by Moderator (seen 2026-09-25 12:00 UTC): spamming caps in chat");
  }

  @Test
  void anOfflinePlayerSeesTheirWarningOnceAfterTheirNextJoin() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var moderator = harness.server.addPlayer("Moderator");
    moderator.setOp(true);
    var rowdy = harness.server.addPlayer("Rowdy");
    rowdy.disconnect();
    messages(moderator);

    moderator.performCommand("warn Rowdy griefing near spawn");

    awaitLine(moderator, "Moderator warned Rowdy (offline", "griefing near spawn");
    moderator.performCommand("history Rowdy");
    awaitLine(moderator, "warn by Moderator (not seen yet): griefing near spawn");
    assertThat(logged(rowdy.getUniqueId()).getFirst().deliveredAt()).isEmpty();

    rowdy.reconnect();
    harness.server.getScheduler().performTicks(20);
    assertThat(messages(rowdy))
        .as("warnings wait until the arrival messages have landed")
        .noneMatch(line -> line.contains("Staff warned you"));

    awaitLine(rowdy, "Staff warned you: griefing near spawn", "from Moderator");
    harness.until(() -> logged(rowdy.getUniqueId()).getFirst().deliveredAt().isPresent());
    rowdy.disconnect();
    rowdy.reconnect();
    harness.server.getScheduler().performTicks(AFTER_JOIN_TICKS);
    assertThat(messages(rowdy)).noneMatch(line -> line.contains("Staff warned you"));
  }

  @Test
  void warnNeedsAKnownPlayerAndAReason() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var moderator = harness.server.addPlayer("Moderator");
    moderator.setOp(true);
    var rowdy = harness.server.addPlayer("Rowdy");
    var stranger = UUID.fromString("00000000-0000-0000-0000-0000000000cc");
    messages(moderator);
    messages(rowdy);

    moderator.performCommand("warn Nobody spamming");
    awaitLine(moderator, "No player called Nobody has joined The Storm.");
    moderator.performCommand("warn " + stranger + " spamming");
    awaitLine(moderator, "No player with id " + stranger + " has joined.");
    moderator.performCommand("warn Rowdy");
    awaitLine(moderator, "Say what the warning is for: /warn Rowdy <reason>");

    harness.server.getScheduler().performTicks(20);
    assertThat(log(rowdy.getUniqueId())).isEmpty();
    assertThat(log(stranger)).isEmpty();
    assertThat(messages(rowdy)).noneMatch(line -> line.contains("Staff warned you"));
  }

  @Test
  void warnNeedsItsPermission() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var player = harness.server.addPlayer("Player");
    var rowdy = harness.server.addPlayer("Rowdy");
    messages(rowdy);

    assertThat(player.hasPermission("thestorm.essentials.warn")).isFalse();
    player.performCommand("warn Rowdy spamming");

    harness.server.getScheduler().performTicks(20);
    assertThat(log(rowdy.getUniqueId())).isEmpty();
    assertThat(messages(rowdy)).noneMatch(line -> line.contains("Staff warned you"));
  }

  /** Wallets whose ledger is down: every transfer fails. */
  static final class BrokenWallets extends FakeWallets {
    final AtomicInteger attempts = new AtomicInteger();

    @Override
    public CompletableFuture<Result<Receipt, EconomyError>> transfer(
        AccountId from, AccountId to, Money amount, String reason) {
      attempts.incrementAndGet();
      return failedFuture(new IllegalStateException("ledger down"));
    }
  }

  @Test
  void aFailedPaymentReleasesTheTeleportLock() {
    var wallets = new BrokenWallets();
    harness = PaperHarness.start(directory, wallets);
    var walker = harness.server.addPlayer("Walker");
    // Spawn chunks stay loaded on a real server; MockBukkit cannot load chunks asynchronously.
    harness.server.getWorld("world").loadChunk(0, 0);
    messages(walker);

    walker.performCommand("spawn");
    var first = harness.awaitMessage(walker, "Something went wrong");
    walker.performCommand("spawn");
    var second = harness.awaitMessage(walker, "Something went wrong");

    assertThat(wallets.attempts).hasValue(2);
    assertThat(first).noneMatch(m -> m.contains("already under way"));
    assertThat(second).noneMatch(m -> m.contains("already under way"));
  }

  @Test
  void aSealedWorldRefusesTeleportsAndHomes() {
    harness = PaperHarness.start(directory, new FakeWallets());
    harness.sealed.seal("arena");
    var arena = harness.server.addSimpleWorld("arena");
    arena.loadChunk(0, 0);
    var alice = harness.server.addPlayer("Alice");
    alice.teleport(new Location(arena, 0.5, 5, 0.5));
    messages(alice);

    alice.performCommand("spawn");
    assertThat(harness.awaitMessage(alice, "You can't teleport there"))
        .anyMatch(m -> m.contains("you can't teleport out of this world."));
    assertThat(alice.getWorld()).isSameAs(arena);

    alice.performCommand("sethome base");
    assertThat(messages(alice)).anyMatch(m -> m.contains("You can't set a home in this world."));

    var bob = harness.server.addPlayer("Bob");
    messages(bob);
    bob.performCommand("tpa Alice");
    alice.performCommand("tpaccept Bob");
    assertThat(harness.awaitMessage(bob, "You can't teleport there"))
        .anyMatch(m -> m.contains("that world is closed to teleports."));
    assertThat(bob.getWorld().getName()).isEqualTo("world");
  }

  @Test
  void spawnInASealedWorldWithAnExitTakesTheExitAndOtherTeleportsNameIt() {
    harness = PaperHarness.start(directory, new FakeWallets());
    harness.sealed.seal("creative");
    var creative = harness.server.addSimpleWorld("creative");
    creative.loadChunk(0, 0);
    var left = new ArrayList<String>();
    harness.exits.register(
        "creative",
        new WorldExits.Exit() {
          @Override
          public void leave(org.bukkit.entity.Player player) {
            left.add(player.getName());
          }

          @Override
          public Component hint() {
            return Component.text("Type /creative leave to go back.");
          }
        });
    var alice = harness.server.addPlayer("Alice");
    alice.teleport(new Location(creative, 0.5, 5, 0.5));
    messages(alice);

    alice.performCommand("spawn");
    alice.performCommand("hub");
    alice.performCommand("lobby");
    assertThat(left).containsExactly("Alice", "Alice", "Alice");
    assertThat(messages(alice)).noneMatch(m -> m.contains("You can't teleport"));
    assertThat(alice.getWorld()).isSameAs(creative);

    var bob = harness.server.addPlayer("Bob");
    messages(bob);
    alice.performCommand("tpa Bob");
    bob.performCommand("tpaccept Alice");
    assertThat(harness.awaitMessage(alice, "You can't teleport there"))
        .anyMatch(m ->
            m.contains("you can't teleport out of this world. Type /creative leave to go back."));
    assertThat(alice.getWorld()).isSameAs(creative);
    assertThat(left).hasSize(3);
  }

  @Test
  void spawnInASealedWorldWithoutAnExitIsStillRefusedWithoutAHint() {
    harness = PaperHarness.start(directory, new FakeWallets());
    harness.sealed.seal("arena");
    var arena = harness.server.addSimpleWorld("arena");
    arena.loadChunk(0, 0);
    var alice = harness.server.addPlayer("Alice");
    alice.teleport(new Location(arena, 0.5, 5, 0.5));
    messages(alice);

    alice.performCommand("spawn");
    assertThat(harness.awaitMessage(alice, "You can't teleport there"))
        .anyMatch(m -> m.endsWith("you can't teleport out of this world."));
  }

  @Test
  void aTpaCannotBeSwappedForATpahere() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var alice = harness.server.addPlayer("Alice");
    var bob = harness.server.addPlayer("Bob");
    messages(alice);
    messages(bob);

    alice.performCommand("tpa Bob");
    assertThat(messages(bob)).anyMatch(m -> m.contains("Alice wants to teleport to you"));
    alice.performCommand("tpahere Bob");
    assertThat(messages(alice)).anyMatch(m -> m.contains("You already asked to teleport to them"));

    bob.performCommand("tpaccept Alice 999");
    assertThat(messages(bob)).anyMatch(m -> m.contains("no longer open"));
  }

  @Test
  void tpaAcceptorHearsWhenAConsumedRequestCannotComplete() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var alice = harness.server.addPlayer("Alice");
    var bob = harness.server.addPlayer("Bob");
    harness.server.getWorld("world").loadChunk(0, 0);
    messages(alice);
    messages(bob);

    alice.performCommand("tpa Bob");
    messages(bob);
    bob.performCommand("tpaccept Alice");

    assertThat(harness.awaitMessage(bob, "teleport request was cancelled"))
        .anyMatch(message -> message.contains("teleport request was cancelled"));
  }

  @Test
  void aTargetWhoIgnoresTheRequesterNeverHearsTheRequest() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var alice = harness.server.addPlayer("Alice");
    var bob = harness.server.addPlayer("Bob");
    harness.services.provide(
        com.shepherdjerred.thestorm.core.players.IgnoreLookup.class,
        (recipient, sender) ->
            recipient.equals(bob.getUniqueId()) && sender.equals(alice.getUniqueId()));
    messages(alice);
    messages(bob);

    alice.performCommand("tpa Bob");
    alice.performCommand("tpahere Bob");

    assertThat(messages(alice))
        .filteredOn(m -> m.startsWith("[Teleport]"))
        .containsExactly(
            "[Teleport]: Teleport request not delivered.",
            "[Teleport]: Teleport request not delivered.");
    assertThat(messages(bob)).noneMatch(m -> m.contains("Alice"));
    bob.performCommand("tpa Alice");
    assertThat(messages(alice)).anyMatch(m -> m.contains("Bob wants to teleport to you"));
  }

  @Test
  void aPlayerWithdrawsTheirOwnRequestsWithTpacancel() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var alice = harness.server.addPlayer("Alice");
    var bob = harness.server.addPlayer("Bob");
    var carol = harness.server.addPlayer("Carol");
    carol.performCommand("tpa Alice");
    alice.performCommand("tpa Bob");
    messages(alice);
    messages(bob);

    alice.performCommand("tpcancel");

    assertThat(messages(alice)).contains("[Teleport]: Withdrew your teleport request to Bob.");
    assertThat(messages(bob)).contains("[Teleport]: Alice withdrew their teleport request.");
    bob.performCommand("tpaccept Alice");
    assertThat(messages(bob)).anyMatch(m -> m.contains("You have no teleport request from them"));
    alice.performCommand("tpacancel");
    assertThat(messages(alice)).anyMatch(m -> m.contains("no teleport requests to withdraw"));
    alice.performCommand("tpaccept Carol");
    assertThat(messages(carol)).anyMatch(m -> m.contains("Alice accepted your request"));
  }

  @Test
  void onlyStaffNameAPlayerToClearTheirRequests() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var alice = harness.server.addPlayer("Alice");
    var bob = harness.server.addPlayer("Bob");
    var staff = harness.server.addPlayer("Staff");
    staff.setOp(true);
    alice.performCommand("tpa Bob");
    messages(bob);

    bob.performCommand("tpacancel Alice");
    assertThat(messages(bob)).noneMatch(m -> m.contains("was cancelled"));

    staff.performCommand("tpacancel Bob");
    assertThat(harness.awaitMessage(staff, "was cancelled"))
        .contains("Every teleport request to or from Bob was cancelled.");
    bob.performCommand("tpaccept Alice");
    assertThat(messages(bob)).anyMatch(m -> m.contains("You have no teleport request from them"));
  }

  @Test
  void kitExplainsTheStarterKit() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var alice = harness.server.addPlayer("Alice");
    messages(alice);

    alice.performCommand("kits");

    assertThat(messages(alice))
        .contains(
            "[Kits]: Starter kit: every new player receives it once, on their first join.",
            "[Kits]: Reopen the welcome book any time with /guide.");
  }

  @Test
  void staffVisibilityFramesAndDefersCustomFirstJoinMessages() {
    harness = PaperHarness.start(directory, new FakeWallets());
    var observer = harness.server.addPlayer("Observer");
    harness.server.getScheduler().performOneTick();
    messages(observer);

    var probe = new FirstJoinProbe();
    harness
        .server
        .getPluginManager()
        .registerEvents(probe, harness.server.getPluginManager().getPlugins()[0]);

    var newcomer = harness.server.addPlayer("Newcomer");
    harness.until(() -> probe.announcements.size() == 1);
    assertThat(probe.announcements.getFirst().player().getUniqueId())
        .isEqualTo(newcomer.getUniqueId());
    assertThat(probe.announcements.getFirst().visible()).isTrue();
    assertThat(probe.announcements.getFirst().firstJoin()).isTrue();
    assertThat(harness.awaitMessage(observer, "joined for the first time!"))
        .anyMatch(line -> line.equals("[Server]: Newcomer joined for the first time!"));

    newcomer.disconnect();
    messages(observer);
    newcomer.reconnect();
    harness.until(() -> probe.announcements.size() == 2);
    assertThat(probe.announcements.get(1).visible()).isTrue();
    assertThat(probe.announcements.get(1).firstJoin()).isFalse();
    assertThat(harness.awaitMessage(observer, "has joined the Server!"))
        .anyMatch(line -> line.equals("[Server]: Newcomer has joined the Server!"))
        .noneMatch(line -> line.contains("joined for the first time!"));
  }

  static final class FirstJoinProbe implements Listener {
    final List<PlayerJoinAnnouncementEvent> announcements = new ArrayList<>();

    @EventHandler
    void onJoin(PlayerJoinEvent event) {
      if (!event.getPlayer().hasPlayedBefore() && event.joinMessage() != null) {
        event.joinMessage(
            Component.text(event.getPlayer().getName() + " joined for the first time!"));
      }
    }

    @EventHandler
    void onAnnouncement(PlayerJoinAnnouncementEvent event) {
      announcements.add(event);
    }
  }
}
