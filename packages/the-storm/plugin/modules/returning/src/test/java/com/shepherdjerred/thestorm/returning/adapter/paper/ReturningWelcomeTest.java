package com.shepherdjerred.thestorm.returning.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.returning.app.LegacyPlayers;
import com.shepherdjerred.thestorm.returning.app.LegacyRegistry;
import com.shepherdjerred.thestorm.returning.app.Welcomes;
import com.shepherdjerred.thestorm.returning.domain.LegacyGrant;
import com.shepherdjerred.thestorm.towns.app.HeritageRead;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;
import java.util.function.BooleanSupplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.plugin.PluginDescriptionFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * The welcome back on MockBukkit with the real module, the shipped roster and returning.yml, a real
 * SQLite store, and in-memory mail, towns and flags.
 */
final class ReturningWelcomeTest {

  private static final PlainTextComponentSerializer PLAIN =
      PlainTextComponentSerializer.plainText();
  private static final UUID MIKSUU = UUID.fromString("00d48bd1-aee1-4a79-9ddb-b6f098613806");
  private static final UUID TACTICAL = UUID.fromString("0008b342-c2f9-45d8-b1f8-c512823c2e8c");

  @TempDir Path directory;

  private ServerMock server;
  private ReturningTestPlugin plugin;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    ReturningTestPlugin.directory = directory;
    plugin =
        MockBukkit.loadWith(
            ReturningTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", ReturningTestPlugin.class.getName()));
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void anArchivedPlayerIsWelcomedOnceInChatAndByLetter() throws Exception {
    var player = join(MIKSUU, "Miksuu");
    var chat = welcome(player);

    assertThat(chat)
        .containsExactly(
            "[Welcome back]: Welcome back, Miksuu! You were here in 2015.",
            " » You've earned the OG title — /title og <text> to make it yours.",
            " » Your old homes were restored — /homes",
            " » Join our Discord: https://discord.gg/JWwcwpfHhq — then run /link there and"
                + " /discord link <code> here.",
            " » Your old forum profile Miksuu is preserved: register at https://ts-mc.net/register/"
                + " and post in Private Support → Account Recovery.",
            " » A copy of this welcome is in your mail: /mail");
    var letter = only(plugin.letters.posted);
    assertThat(letter.sender()).isEqualTo(Letters.SERVER);
    assertThat(letter.senderName()).isEqualTo("The Storm");
    assertThat(letter.recipient()).isEqualTo(MIKSUU);
    assertThat(letter.text())
        .isEqualTo(
            String.join(
                "\n\n",
                "Welcome back, Miksuu! You were here in 2015.",
                "You've earned the OG title — /title og <text> to make it yours.",
                "Your old homes were restored — /homes",
                "Join our Discord: https://discord.gg/JWwcwpfHhq — then run /link there and"
                    + " /discord link <code> here.",
                "Your old forum profile Miksuu is preserved: register at"
                    + " https://ts-mc.net/register/ and post in Private Support → Account"
                    + " Recovery."));
    assertThat(welcomes().welcomed(MIKSUU).get(5, TimeUnit.SECONDS)).isTrue();

    player.disconnect();
    player.reconnect();
    settle();
    assertThat(drain(player)).isEmpty();
    assertThat(plugin.letters.posted).hasSize(1);
  }

  @Test
  void theWelcomeCarriesClickableCommandsAndLinks() {
    var player = join(MIKSUU, "Miksuu");
    var components = new ArrayList<Component>();
    until(() -> {
      for (var next = player.nextComponentMessage();
          next != null;
          next = player.nextComponentMessage()) {
        components.add(next);
      }
      return components.size() >= 6;
    });

    assertThat(clicks(components))
        .contains(
            ClickEvent.suggestCommand("/title og "),
            ClickEvent.runCommand("/homes"),
            ClickEvent.openUrl("https://discord.gg/JWwcwpfHhq"),
            ClickEvent.suggestCommand("/discord link "),
            ClickEvent.openUrl("https://ts-mc.net/register/"),
            ClickEvent.runCommand("/mail"));
  }

  @Test
  void eachTownBranchAndTheGenericForumLine() {
    plugin.towns.towns.put(
        TACTICAL,
        new HeritageRead.PlayerTowns(
            List.of(), List.of(town("riverton", "<red>River</red> Town"), town("port", "Port"))));
    var reclaim = welcome(join(TACTICAL, "Tacticalpole01"));
    assertThat(reclaim)
        .contains(
            " » <red>River</red> Town, Port are preserved and unclaimed — open a /ticket to"
                + " reclaim them.",
            " » Had a forum account? Register at https://ts-mc.net/register/ and post in Private"
                + " Support → Account Recovery to get it back.");

    plugin.towns.towns.put(
        MIKSUU, new HeritageRead.PlayerTowns(List.of(town("oak", "Oak Vale")), List.of()));
    assertThat(welcome(join(MIKSUU, "Miksuu")))
        .contains(" » Your town Oak Vale is waiting — /town");
  }

  @Test
  void oneReclaimableTownIsSingular() {
    plugin.towns.towns.put(
        TACTICAL, new HeritageRead.PlayerTowns(List.of(), List.of(town("riverton", "Riverton"))));
    assertThat(welcome(join(TACTICAL, "Tacticalpole01")))
        .contains(" » Riverton is preserved and unclaimed — open a /ticket to reclaim it.");
  }

  @Test
  void aRenamedPlayerAndAStaffGrantAreGreetedByName() throws Exception {
    assertThat(welcome(join(MIKSUU, "NewMiks")).getFirst())
        .isEqualTo("[Welcome back]: Welcome back, Miksuu, now NewMiks! You were here in 2015.");

    var granted = UUID.randomUUID();
    ((LegacyRegistry) plugin.services.require(LegacyPlayers.class))
        .add(
            new LegacyGrant(
                granted, "Granted", Optional.empty(), LegacyGrant.CONSOLE, ReturningTestPlugin.NOW))
        .get(5, TimeUnit.SECONDS);
    var lines = welcome(join(granted, "Granted"));
    assertThat(lines.getFirst()).isEqualTo("[Welcome back]: Welcome back, Granted!");
    assertThat(lines).anyMatch(line -> line.startsWith(" » Had a forum account?"));
  }

  @Test
  void withTheWelcomeFlagOffNothingIsSentOrRecorded() throws Exception {
    plugin.flags.put(ManagedGameplay.RETURNING_WELCOME, false);
    var player = join(MIKSUU, "Miksuu");
    settle();

    assertThat(drain(player)).isEmpty();
    assertThat(plugin.letters.posted).isEmpty();
    assertThat(welcomes().welcomed(MIKSUU).get(5, TimeUnit.SECONDS)).isFalse();
  }

  @Test
  void withTheTitleFlagOffTheOgLineIsLeftOut() {
    plugin.flags.put(ManagedGameplay.LEGACY_TITLES, false);
    assertThat(welcome(join(MIKSUU, "Miksuu"))).noneMatch(line -> line.contains("OG title"));
  }

  @Test
  void aRefusedLetterShowsNothingAndTheNextJoinTriesAgain() throws Exception {
    plugin.letters.refusal.set(Optional.of("That mailbox is full."));
    var player = join(MIKSUU, "Miksuu");
    settle();
    assertThat(drain(player)).isEmpty();
    assertThat(welcomes().welcomed(MIKSUU).get(5, TimeUnit.SECONDS)).isFalse();

    plugin.letters.refusal.set(Optional.empty());
    player.disconnect();
    player.reconnect();
    assertThat(welcome(player).getFirst())
        .isEqualTo("[Welcome back]: Welcome back, Miksuu! You were here in 2015.");
    assertThat(plugin.letters.posted).hasSize(1);
  }

  @Test
  void aPreviouslyPostedLetterIsReusedWhenTheWelcomeRecordIsMissing() throws Exception {
    var player = join(MIKSUU, "Miksuu");
    welcome(player);
    var letter = only(plugin.letters.posted);

    // Reproduce the durable state left by a successful post followed by a failed welcome record.
    welcomes().reset(MIKSUU).get(5, TimeUnit.SECONDS);
    player.disconnect();
    player.reconnect();
    welcome(player);

    assertThat(welcomes().welcomed(MIKSUU).get(5, TimeUnit.SECONDS)).isTrue();
    assertThat(plugin.letters.posted).containsExactly(letter);
  }

  @Test
  void aPlayerWhoIsNotLegacyIsNotWelcomed() {
    var player = join(UUID.randomUUID(), "Newbie");
    settle();
    assertThat(drain(player)).isEmpty();
    assertThat(plugin.letters.posted).isEmpty();
  }

  @Test
  void resetForgetsTheWelcomeSoItIsSentAgain() throws Exception {
    var player = join(MIKSUU, "Miksuu");
    welcome(player);

    welcomes().reset(MIKSUU).get(5, TimeUnit.SECONDS);
    assertThat(welcomes().welcomed(MIKSUU).get(5, TimeUnit.SECONDS)).isFalse();
  }

  private Welcomes welcomes() {
    return plugin.welcomes();
  }

  private static HeritageRead.TownRef town(String name, String displayName) {
    return new HeritageRead.TownRef(UUID.randomUUID(), name, displayName);
  }

  private PlayerMock join(UUID id, String name) {
    var player = new PlayerMock(server, name, id);
    server.addPlayer(player);
    return player;
  }

  /** Ticks until the welcome's last chat line arrives, and returns every line as plain text. */
  private List<String> welcome(PlayerMock player) {
    var lines = new ArrayList<String>();
    until(() -> {
      lines.addAll(drain(player));
      return !lines.isEmpty() && lines.getLast().startsWith(" » A copy of this welcome");
    });
    return List.copyOf(lines);
  }

  private static <T> T only(List<T> items) {
    assertThat(items).hasSize(1);
    return items.getFirst();
  }

  private static List<ClickEvent<?>> clicks(List<Component> components) {
    var found = new ArrayList<ClickEvent<?>>();
    for (var component : components) {
      collect(component, found);
    }
    return found;
  }

  private static void collect(Component component, List<ClickEvent<?>> found) {
    if (component.clickEvent() != null) {
      found.add(component.clickEvent());
    }
    component.children().forEach(child -> collect(child, found));
  }

  private static List<String> drain(PlayerMock player) {
    var seen = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      seen.add(PLAIN.serialize(message));
    }
    return seen;
  }

  private void until(BooleanSupplier condition) {
    var limit = Duration.ofSeconds(15);
    var deadline = System.nanoTime() + limit.toNanos();
    while (!condition.getAsBoolean()) {
      if (System.nanoTime() > deadline) {
        throw new AssertionError("condition not met within " + limit);
      }
      server.getScheduler().performOneTick();
      LockSupport.parkNanos(Duration.ofMillis(1).toNanos());
    }
  }

  private void settle() {
    for (int i = 0; i < 40; i++) {
      server.getScheduler().performOneTick();
      LockSupport.parkNanos(Duration.ofMillis(5).toNanos());
    }
  }
}
