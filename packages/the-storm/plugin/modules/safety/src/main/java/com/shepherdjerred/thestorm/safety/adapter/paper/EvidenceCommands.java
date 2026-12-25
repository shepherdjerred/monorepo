package com.shepherdjerred.thestorm.safety.adapter.paper;

import com.mojang.brigadier.arguments.StringArgumentType;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.safety.ContentSubmission;
import com.shepherdjerred.thestorm.safety.app.EvidenceStore;
import com.shepherdjerred.thestorm.safety.domain.ContentRules;
import com.shepherdjerred.thestorm.safety.domain.EvidenceBefore;
import com.shepherdjerred.thestorm.safety.domain.SafetyCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * Explicit staff-only evidence access, including private messages. Every query is itself audited.
 */
public final class EvidenceCommands {
  private static final int LIMIT = 20;

  private final ModuleContext context;
  private final EvidenceStore store;
  private final PlayerDirectory players;

  /** Who has a search running: each holds a database connection. Main thread only. */
  private final Set<UUID> searching = new HashSet<>();

  public EvidenceCommands(ModuleContext context, EvidenceStore store, PlayerDirectory players) {
    this.context = context;
    this.store = store;
    this.players = players;
  }

  public void register(CommandRegistrar registrar) {
    registrar.register(
        Commands.literal("safety")
            .requires(source -> source.getSender().hasPermission("thestorm.safety.evidence"))
            .then(
                Commands.literal("search")
                    .then(
                        Commands.argument("player", StringArgumentType.word())
                            .executes(command ->
                                search(
                                    command.getSource().getSender(),
                                    StringArgumentType.getString(command, "player"),
                                    ""))
                            .then(
                                Commands.argument("text", StringArgumentType.greedyString())
                                    .executes(command ->
                                        search(
                                            command.getSource().getSender(),
                                            StringArgumentType.getString(command, "player"),
                                            StringArgumentType.getString(command, "text"))))))
            .build());
  }

  private int search(CommandSender sender, String player, String text) {
    if (text.startsWith(EvidenceBefore.PREFIX)) return searchBefore(sender, player, text);
    answer(
        sender,
        player + " " + text,
        () ->
            store
                .search(player.equals("*") ? "" : player, ContentRules.redact(text), LIMIT)
                .thenApply(Component::text));
    return 1;
  }

  private int searchBefore(CommandSender sender, String player, String option) {
    var parts = option.substring(EvidenceBefore.PREFIX.length()).split(" ", 2);
    var words = parts.length == 1 ? "" : parts[1].strip();
    var parsed = EvidenceBefore.parse(parts[0]);
    if (parsed.isEmpty()) {
      sender.sendMessage(Component.text(SafetyCopy.adminEvidenceInvalidDate(parts[0])));
      return 0;
    }
    var before = parsed.orElseThrow();
    var _ =
        subject(player)
            .whenCompleteAsync(
                (found, failure) -> {
                  if (failure != null) {
                    var id = ContentSubmission.newId(context.random());
                    context.logger().error("Evidence player lookup failed: {}", id, failure);
                    sender.sendMessage(Component.text(SafetyCopy.adminEvidenceQueryFailed(id)));
                  } else if (found.isEmpty())
                    sender.sendMessage(
                        Component.text(SafetyCopy.adminEvidenceUnknownPlayer(player)));
                  else
                    answer(
                        sender,
                        player + " " + option,
                        () ->
                            store
                                .searchBefore(
                                    found.orElseThrow().id(),
                                    before,
                                    ContentRules.redact(words),
                                    LIMIT)
                                .thenApply(page -> page(found.orElseThrow(), before, words, page)));
                },
                context.scheduler().mainThread());
    return 1;
  }

  /** The account a dated search reads, shown in its reply so staff can tell a reused name. */
  private record Subject(UUID id, String name) {}

  private CompletableFuture<Optional<Subject>> subject(String player) {
    UUID id;
    try {
      id = UUID.fromString(player);
    } catch (IllegalArgumentException name) {
      return players
          .byName(player)
          .thenApply(known -> known.map(found -> new Subject(found.uuid(), found.lastName())));
    }
    // Evidence can exist for an ID that never finished joining, so an unknown one is still read.
    return players
        .byId(id)
        .thenApply(known ->
            Optional.of(
                new Subject(id, known.map(KnownPlayer::lastName).orElse(PlayerNames.UNKNOWN))));
  }

  private static Component page(
      Subject subject, EvidenceBefore before, String words, EvidenceStore.Page page) {
    var reply =
        Component.text()
            .append(Component.text(page.rows()))
            .append(Component.newline())
            .append(
                Component.text(
                    SafetyCopy.adminEvidenceBeforePage(
                        subject.name(), subject.id(), before.time())))
            .append(Component.newline());
    if (page.older().isEmpty())
      return reply.append(Component.text(SafetyCopy.adminEvidenceBeforeEnd())).build();
    // The ID, not the typed name, so another account can't take over between pages.
    var command =
        ("/safety search " + subject.id() + " " + page.older().orElseThrow().option() + " " + words)
            .strip();
    return reply
        .append(
            Component.text(SafetyCopy.adminEvidenceBeforeOlder(command))
                .clickEvent(ClickEvent.suggestCommand(command)))
        .build();
  }

  /**
   * Audits {@code asked}, runs the query and shows its result to a player. Refuses a second search
   * while the sender's last one runs. Call it on the main thread.
   */
  private void answer(
      CommandSender sender, String asked, Supplier<CompletableFuture<? extends Component>> query) {
    var actor = sender instanceof Player human ? human.getUniqueId() : new UUID(0, 0);
    if (searching.contains(actor)) {
      sender.sendMessage(Component.text(SafetyCopy.adminEvidenceAlreadySearching()));
      return;
    }
    var id = ContentSubmission.newId(context.random());
    var audit =
        new ContentSubmission(
            id,
            actor,
            sender.getName(),
            "evidence-access",
            "staff",
            ContentRules.redact(asked),
            "",
            "");
    var answer =
        store
            .attempt(audit, context.time().instant())
            .thenCompose(done -> query.get())
            .thenCompose(result ->
                store
                    .event(id, "evidence-viewed", "", context.time().instant())
                    .thenApply(done -> result));
    searching.add(actor);
    sender.sendMessage(Component.text(SafetyCopy.adminEvidenceSearching()));
    var _ =
        answer.whenCompleteAsync(
            (result, failure) -> {
              searching.remove(actor);
              if (failure != null) {
                context.logger().error("Evidence query failed: {}", id, failure);
                sender.sendMessage(Component.text(SafetyCopy.adminEvidenceQueryFailed(id)));
              } else if (sender instanceof Player) sender.sendMessage(result);
              else sender.sendMessage(Component.text(SafetyCopy.adminEvidenceConsoleLimited(id)));
            },
            context.scheduler().mainThread());
  }
}
