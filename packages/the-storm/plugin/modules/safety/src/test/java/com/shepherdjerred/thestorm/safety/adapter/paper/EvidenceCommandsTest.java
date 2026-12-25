package com.shepherdjerred.thestorm.safety.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.safety.ContentSubmission;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.safety.app.EvidenceStore;
import com.shepherdjerred.thestorm.safety.domain.EvidenceBefore;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGeneratorFactory;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

final class EvidenceCommandsTest {
  private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
  private static final UUID STAFF = new UUID(1, 1);
  private static final UUID ALICE = new UUID(2, 2);

  private final EvidenceStore store = mock(EvidenceStore.class);
  private final PlayerDirectory players = mock(PlayerDirectory.class);
  private final Player staff = mock(Player.class);
  private final CommandDispatcher<CommandSourceStack> dispatcher = new CommandDispatcher<>();

  @BeforeEach
  void setUp() {
    var context = mock(ModuleContext.class);
    var scheduler = mock(Scheduler.class);
    when(scheduler.mainThread()).thenReturn(Runnable::run);
    when(context.scheduler()).thenReturn(scheduler);
    when(context.time()).thenReturn(InstantSource.fixed(NOW));
    when(context.random()).thenReturn(RandomGeneratorFactory.of("L64X128MixRandom").create(1));
    when(staff.getUniqueId()).thenReturn(STAFF);
    when(staff.getName()).thenReturn("Staff");
    when(staff.hasPermission("thestorm.safety.evidence")).thenReturn(true);
    when(store.attempt(any(), any())).thenReturn(CompletableFuture.completedFuture(null));
    when(store.event(any(), any(), any(), any()))
        .thenReturn(CompletableFuture.completedFuture(null));
    when(store.search(any(), any(), anyInt()))
        .thenReturn(CompletableFuture.completedFuture("today's rows"));
    when(players.byName(anyString()))
        .thenReturn(CompletableFuture.completedFuture(Optional.empty()));
    when(players.byName("Alice"))
        .thenReturn(
            CompletableFuture.completedFuture(Optional.of(new KnownPlayer(ALICE, "Alice", NOW))));
    var commands = mock(Commands.class);
    new EvidenceCommands(context, store, players)
        .register(CatalogCommands.load(getClass().getClassLoader()).on(commands));
    ArgumentCaptor<LiteralCommandNode<CommandSourceStack>> root = ArgumentCaptor.captor();
    verify(commands).register(root.capture(), anyString(), any());
    dispatcher.getRoot().addChild(root.getValue());
  }

  private Component run(String input) throws Exception {
    var source = mock(CommandSourceStack.class);
    when(source.getSender()).thenReturn(staff);
    dispatcher.execute(input, source);
    var reply = ArgumentCaptor.forClass(Component.class);
    verify(staff).sendMessage(reply.capture());
    return reply.getValue();
  }

  private String audited() {
    var audit = ArgumentCaptor.forClass(ContentSubmission.class);
    verify(store).attempt(audit.capture(), eq(NOW));
    verify(store).event(audit.getValue().id(), "evidence-viewed", "", NOW);
    assertThat(audit.getValue().player()).isEqualTo(STAFF);
    return audit.getValue().text();
  }

  @Test
  void aSearchWithoutADateSendsTheSameQueryAuditAndReplyAsBefore() throws Exception {
    assertThat(run("safety search Ali some before:2026-11-25 words"))
        .isEqualTo(Component.text("today's rows"));
    verify(store).search("Ali", "some before:2026-11-25 words", 20);
    verify(store, never()).searchBefore(any(), any(), any(), anyInt());
    verify(players, never()).byName(any());
    assertThat(audited()).isEqualTo("Ali some before:2026-11-25 words");
  }

  @Test
  void aSearchWithoutTextStillMatchesPartOfAName() throws Exception {
    assertThat(run("safety search Ali")).isEqualTo(Component.text("today's rows"));
    verify(store).search("Ali", "", 20);
    assertThat(audited()).isEqualTo("Ali ");
  }

  @Test
  void aDatedSearchSaysUtcAndOffersTheNextPage() throws Exception {
    var older = new EvidenceBefore(Instant.parse("2026-11-20T10:00:00Z"), 7);
    when(store.searchBefore(any(), any(), any(), anyInt()))
        .thenReturn(
            CompletableFuture.completedFuture(new EvidenceStore.Page("rows", Optional.of(older))));
    var text =
        PlainTextComponentSerializer.plainText()
            .serialize(run("safety search Alice before:2026-11-25 two words"));
    verify(store)
        .searchBefore(
            ALICE, new EvidenceBefore(Instant.parse("2026-11-25T00:00:00Z"), 0), "two words", 20);
    assertThat(text)
        .contains("rows", "UTC")
        .contains("/safety search Alice before:2026-11-20T10:00:00Z#7 two words");
    assertThat(audited()).isEqualTo("Alice before:2026-11-25 two words");
  }

  @Test
  void theLastPageSaysThereIsNothingOlder() throws Exception {
    when(store.searchBefore(any(), any(), any(), anyInt()))
        .thenReturn(
            CompletableFuture.completedFuture(new EvidenceStore.Page("rows", Optional.empty())));
    var text =
        PlainTextComponentSerializer.plainText()
            .serialize(run("safety search " + ALICE + " before:2026-11-25"));
    verify(store).searchBefore(eq(ALICE), any(), eq(""), eq(20));
    assertThat(text).contains("no older matching records", "UTC").doesNotContain("/safety search");
  }

  @Test
  void aBadDateOrUnknownPlayerReadsNoEvidence() throws Exception {
    assertThat(
            PlainTextComponentSerializer.plainText()
                .serialize(run("safety search Alice before:yesterday")))
        .contains("yesterday isn't a valid date", "UTC");
    org.mockito.Mockito.clearInvocations(staff);
    assertThat(
            PlainTextComponentSerializer.plainText()
                .serialize(run("safety search Ali before:2026-11-25")))
        .contains("No player named Ali");
    verify(store, never()).searchBefore(any(), any(), any(), anyInt());
  }
}
