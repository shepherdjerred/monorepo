package com.shepherdjerred.thestorm.safety.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.safety.ContentSubmission;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.safety.app.EvidenceStore;
import com.shepherdjerred.thestorm.safety.domain.EvidenceBefore;
import com.shepherdjerred.thestorm.safety.domain.SafetyCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.plugin.java.JavaPlugin;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.command.brigadier.PaperCommandsMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class EvidenceCommandsTest {
  private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
  private static final UUID ALICE = new UUID(2, 2);

  @TempDir Path directory;

  private final Evidence store = new Evidence();
  private final List<String> lookups = new ArrayList<>();
  private ServerMock server;
  private StormDatabase database;
  private JavaPlugin plugin;
  private PlayerMock staff;
  private CommandDispatcher<CommandSourceStack> dispatcher;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    server.addSimpleWorld("world");
    plugin = MockBukkit.createMockPlugin("TheStorm");
    database = StormDatabase.open(directory.resolve("safety.db"));
    var context =
        new ModuleContext(
            plugin,
            plugin.getLifecycleManager(),
            new PaperScheduler(plugin),
            new DirectComputePool(),
            database,
            new Services(),
            directory,
            InstantSource.fixed(NOW),
            RandomGenerator.getDefault(),
            plugin.getComponentLogger(),
            ProductAnalytics.disabled());
    var paper = new PaperCommandsMock();
    paper.setCurrentContext(plugin);
    paper.newDispatcher();
    new EvidenceCommands(context, store, new Directory())
        .register(CatalogCommands.load(getClass().getClassLoader()).on(paper));
    dispatcher = paper.getDispatcher();
    staff = server.addPlayer("Staff");
    staff.addAttachment(plugin, "thestorm.safety.evidence", true);
    while (staff.nextComponentMessage() != null) {
      // Drop what joining sent.
    }
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
    database.close();
  }

  private void enter(PlayerMock player, String input) throws CommandSyntaxException {
    dispatcher.execute(input, new TestCommandSource(player));
    server.getScheduler().performTicks(3);
  }

  /** Everything {@code player} was told since the last call, as plain text. */
  private static List<String> told(PlayerMock player) {
    var messages = new ArrayList<String>();
    for (var next = player.nextComponentMessage();
        next != null;
        next = player.nextComponentMessage())
      messages.add(PlainTextComponentSerializer.plainText().serialize(next));
    return messages;
  }

  /** Runs a search that reads evidence and returns its answer, which follows the notice. */
  private Component run(String input) throws CommandSyntaxException {
    enter(staff, input);
    assertThat(staff.nextComponentMessage())
        .isEqualTo(Component.text(SafetyCopy.adminEvidenceSearching()));
    var reply = staff.nextComponentMessage();
    assertThat(reply).isNotNull();
    assertThat(staff.nextComponentMessage()).isNull();
    return java.util.Objects.requireNonNull(reply);
  }

  private String runForText(String input) throws CommandSyntaxException {
    return PlainTextComponentSerializer.plainText().serialize(run(input));
  }

  /** Every search is audited before its rows are read and marked as viewed after. */
  private void assertAudited(String asked, String query) {
    assertThat(store.calls)
        .containsExactly(
            "attempt " + staff.getUniqueId() + " " + asked, query, "event evidence-viewed");
  }

  @Test
  void aSearchWithoutADateTakesItsTextAsWritten() throws CommandSyntaxException {
    assertThat(run("safety search Ali some before:2026-11-25 words"))
        .isEqualTo(Component.text("today's rows"));
    assertAudited("Ali some before:2026-11-25 words", "search Ali|some before:2026-11-25 words|20");
    assertThat(lookups).isEmpty();
  }

  @Test
  void aSearchWithoutTextStillMatchesPartOfAName() throws CommandSyntaxException {
    assertThat(run("safety search Ali")).isEqualTo(Component.text("today's rows"));
    assertAudited("Ali ", "search Ali||20");
  }

  @Test
  void aDatedSearchSaysUtcAndOffersTheNextPage() throws CommandSyntaxException {
    store.older = Optional.of(new EvidenceBefore(Instant.parse("2026-11-20T10:00:00Z"), 7));
    assertThat(runForText("safety search Alice before:2026-11-25 two words"))
        .contains("dated rows", "UTC")
        .contains("Alice (ID " + ALICE + ")")
        .contains("/safety search " + ALICE + " before:2026-11-20T10:00:00Z#7 two words");
    assertAudited(
        "Alice before:2026-11-25 two words",
        "searchBefore " + ALICE + "|before:2026-11-25T00:00:00Z|two words|20");
  }

  @Test
  void theLastPageSaysThereIsNothingOlder() throws CommandSyntaxException {
    assertThat(runForText("safety search " + ALICE + " before:2026-11-25"))
        .contains("Alice (ID " + ALICE + ")", "no older matching records", "UTC")
        .doesNotContain("/safety search");
    assertThat(store.calls).contains("searchBefore " + ALICE + "|before:2026-11-25T00:00:00Z||20");
    assertThat(lookups).isEmpty();
  }

  @Test
  void aReusedNameShowsWhoseRecordsTheseAre() throws CommandSyntaxException {
    assertThat(runForText("safety search OldAlice before:2026-11-25"))
        .contains("Records of Alice (ID " + ALICE + ")");
  }

  @Test
  void anIdThatNeverJoinedIsStillSearched() throws CommandSyntaxException {
    var unknown = new UUID(5, 5);
    assertThat(runForText("safety search " + unknown + " before:2026-11-25"))
        .contains("Unknown player (ID " + unknown + ")");
  }

  @Test
  void aBadDateOrUnknownPlayerReadsNoEvidence() throws CommandSyntaxException {
    enter(staff, "safety search Alice before:yesterday");
    assertThat(told(staff))
        .singleElement()
        .asString()
        .contains("yesterday isn't a valid date", "UTC");
    enter(staff, "safety search Ali before:2026-11-25");
    assertThat(told(staff)).singleElement().asString().contains("No player named Ali");
    assertThat(store.calls).isEmpty();
  }

  @Test
  void aSecondSearchWaitsForTheFirst() throws CommandSyntaxException {
    var slow = new CompletableFuture<String>();
    store.rows = slow;
    enter(staff, "safety search Ali");
    assertThat(told(staff)).containsExactly(SafetyCopy.adminEvidenceSearching());
    var calls = List.copyOf(store.calls);

    enter(staff, "safety search Bob");
    enter(staff, "safety search Alice before:2026-11-25");
    assertThat(told(staff))
        .containsExactly(
            SafetyCopy.adminEvidenceAlreadySearching(), SafetyCopy.adminEvidenceAlreadySearching());
    assertThat(store.calls).isEqualTo(calls);

    slow.complete("slow rows");
    server.getScheduler().performTicks(3);
    assertThat(told(staff)).containsExactly("slow rows");
    assertThat(run("safety search Bob")).isEqualTo(Component.text("slow rows"));
  }

  @Test
  void oneStaffMembersSearchDoesNotHoldUpAnother() throws CommandSyntaxException {
    store.rows = new CompletableFuture<>();
    enter(staff, "safety search Ali");
    var other = server.addPlayer("OtherStaff");
    other.addAttachment(plugin, "thestorm.safety.evidence", true);
    var _ = told(other);

    store.rows = CompletableFuture.completedFuture("other rows");
    enter(other, "safety search Ali");
    assertThat(told(other)).containsExactly(SafetyCopy.adminEvidenceSearching(), "other rows");
  }

  @Test
  void aFailedSearchLetsTheNextOneRun() throws CommandSyntaxException {
    store.rows = CompletableFuture.failedFuture(new IllegalStateException("disk"));
    assertThat(runForText("safety search Ali")).contains("Evidence query failed");
    store.rows = CompletableFuture.completedFuture("rows again");
    assertThat(run("safety search Ali")).isEqualTo(Component.text("rows again"));
  }

  private final class Directory implements PlayerDirectory {
    @Override
    public CompletableFuture<Optional<KnownPlayer>> byName(String name) {
      lookups.add(name);
      return CompletableFuture.completedFuture(
          name.equals("Alice") || name.equals("OldAlice")
              ? Optional.of(new KnownPlayer(ALICE, "Alice", NOW))
              : Optional.empty());
    }

    @Override
    public CompletableFuture<Optional<KnownPlayer>> byId(UUID uuid) {
      return CompletableFuture.completedFuture(
          uuid.equals(ALICE)
              ? Optional.of(new KnownPlayer(ALICE, "Alice", NOW))
              : Optional.empty());
    }
  }

  /** Records the calls the command makes, in order, and answers with fixed rows. */
  private static final class Evidence implements EvidenceStore {
    private final List<String> calls = new ArrayList<>();
    private Optional<EvidenceBefore> older = Optional.empty();
    private CompletableFuture<String> rows = CompletableFuture.completedFuture("today's rows");

    @Override
    public CompletableFuture<Void> attempt(ContentSubmission submission, Instant at) {
      calls.add("attempt " + submission.player() + " " + submission.text());
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Void> event(
        UUID submission, String outcome, String details, Instant at) {
      calls.add("event " + outcome);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<String> search(String player, String text, int limit) {
      calls.add("search " + player + "|" + text + "|" + limit);
      return rows;
    }

    @Override
    public CompletableFuture<Page> searchBefore(
        UUID player, EvidenceBefore before, String text, int limit) {
      calls.add("searchBefore " + player + "|" + before.option() + "|" + text + "|" + limit);
      return CompletableFuture.completedFuture(new Page("dated rows", older));
    }

    @Override
    public CompletableFuture<Void> observations(List<Observation> observations) {
      throw new UnsupportedOperationException();
    }

    @Override
    public CompletableFuture<List<Entry>> recent(UUID player, Instant since, int limit) {
      throw new UnsupportedOperationException();
    }

    @Override
    public CompletableFuture<Integer> strikes(UUID player, String outcome, Instant since) {
      throw new UnsupportedOperationException();
    }

    @Override
    public CompletableFuture<Integer> advertisingWarnings(
        UUID player, Instant since, Instant before) {
      throw new UnsupportedOperationException();
    }

    @Override
    public CompletableFuture<List<Entry>> context(String audience, Instant since, int limit) {
      throw new UnsupportedOperationException();
    }
  }
}
