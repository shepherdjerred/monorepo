package com.shepherdjerred.thestorm.spells.adapter.paper;

import static com.mojang.brigadier.arguments.IntegerArgumentType.getInteger;
import static com.mojang.brigadier.arguments.IntegerArgumentType.integer;
import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.spells.domain.Paging;
import com.shepherdjerred.thestorm.spells.domain.RefusalText;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellsConfig;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import io.papermc.paper.command.brigadier.argument.ArgumentTypes;
import io.papermc.paper.command.brigadier.argument.resolvers.selector.PlayerSelectorArgumentResolver;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * {@code /spells}: opens the spell menu for a player (a console gets the first page of the list);
 * {@code /spells list [page]} lists the spells a page at a time and whether the sender can use
 * each; {@code /spells bind <spell>} gives a focus for a spell the sender knows; {@code /spells
 * info <spell>} describes one; administrators' {@code /spells scroll <spell> <player> [amount]}
 * gives single-use scrolls.
 */
final class SpellsCommand {

  /** Spells per page of {@code /spells list}: one chat screen with its header and footer. */
  static final int LIST_PAGE = 10;

  private static final String SPELL = "spell";
  private static final String PLAYER = "player";
  private static final String AMOUNT = "amount";
  private static final String PAGE = "page";

  private final SpellsConfig config;
  private final SpellItems items;
  private final Binder binder;
  private final SpellMenu menu;
  private final Say say;

  /**
   * What the command acts through.
   *
   * @param items scrolls
   * @param binder foci
   * @param menu the chest menu
   */
  record Parts(SpellItems items, Binder binder, SpellMenu menu) {}

  SpellsCommand(SpellsConfig config, Parts parts, Say say) {
    this.config = config;
    this.items = parts.items();
    this.binder = parts.binder();
    this.menu = parts.menu();
    this.say = say;
  }

  void register(CommandRegistrar commands) {
    commands.register(node());
  }

  private LiteralCommandNode<CommandSourceStack> node() {
    return Commands.literal("spells")
        .executes(context -> open(context.getSource().getSender()))
        .then(
            Commands.literal("list")
                .executes(context -> list(context.getSource().getSender(), 1))
                .then(
                    Commands.argument(PAGE, integer(1))
                        .executes(context ->
                            list(context.getSource().getSender(), getInteger(context, PAGE)))))
        .then(
            Commands.literal("bind")
                .then(
                    Commands.argument(SPELL, word())
                        .suggests((context, builder) ->
                            suggest(builder, kind -> knows(context.getSource().getSender(), kind)))
                        .executes(context ->
                            bind(context.getSource().getSender(), getString(context, SPELL)))))
        .then(
            Commands.literal("info")
                .then(
                    Commands.argument(SPELL, word())
                        .suggests((context, builder) -> suggest(builder, kind -> true))
                        .executes(context ->
                            info(context.getSource().getSender(), getString(context, SPELL)))))
        .then(
            Commands.literal("scroll")
                .requires(source -> source.getSender().hasPermission(Access.ADMIN))
                .then(
                    Commands.argument(SPELL, word())
                        .suggests((context, builder) -> suggest(builder, kind -> true))
                        .then(
                            Commands.argument(PLAYER, ArgumentTypes.player())
                                .executes(context -> scroll(context, 1))
                                .then(
                                    Commands.argument(
                                            AMOUNT, integer(1, config.scroll().maxStack()))
                                        .executes(context ->
                                            scroll(context, getInteger(context, AMOUNT)))))))
        .then(
            Commands.literal("book")
                .requires(source -> source.getSender().hasPermission(Access.ADMIN))
                .then(
                    Commands.argument(SPELL, word())
                        .suggests((context, builder) ->
                            suggest(
                                builder, kind -> items.discoverableSpellIds().contains(kind.id())))
                        .then(
                            Commands.argument(PLAYER, ArgumentTypes.player())
                                .executes(context -> book(context, 1))
                                .then(
                                    Commands.argument(
                                            AMOUNT, integer(1, config.scroll().maxStack()))
                                        .executes(context ->
                                            book(context, getInteger(context, AMOUNT)))))))
        .build();
  }

  private CompletableFuture<Suggestions> suggest(
      SuggestionsBuilder builder, Predicate<SpellKind> include) {
    var prefix = builder.getRemainingLowerCase();
    enabled().stream()
        .filter(include)
        .map(SpellKind::id)
        .filter(id -> id.startsWith(prefix))
        .forEach(builder::suggest);
    return builder.buildFuture();
  }

  /** The enabled spells, in {@link SpellKind} order. */
  private List<SpellKind> enabled() {
    return Arrays.stream(SpellKind.values())
        .filter(kind -> config.spells().entry(kind).enabled())
        .toList();
  }

  /** True when {@code sender} is a player who may bind {@code kind}. */
  private boolean knows(CommandSender sender, SpellKind kind) {
    return sender instanceof Player player && binder.access(player, kind).isEmpty();
  }

  private int open(CommandSender sender) {
    if (sender instanceof Player player) {
      menu.open(player);
      return Command.SINGLE_SUCCESS;
    }
    return list(sender, 1);
  }

  private int list(CommandSender sender, int page) {
    var spells = enabled();
    var paging = Paging.of(spells.size(), page, LIST_PAGE);
    if (paging.isEmpty()) {
      var pages = Paging.of(spells.size(), 1, LIST_PAGE).orElseThrow().pages();
      say.error(sender, SpellsCopy.commandListNoPage(page, pages));
      return 0;
    }
    var shown = paging.get();
    say.info(
        sender,
        sender instanceof Player
            ? SpellsCopy.commandListHeaderPlayer()
            : SpellsCopy.commandListHeaderAll());
    for (var kind : shown.slice(spells)) {
      var entry = config.spells().entry(kind);
      var status =
          entry.learned()
              ? SpellsCopy.commandListStatusQuest(RefusalText.roman(entry.tier()))
              : SpellsCopy.commandListStatus(RefusalText.roman(entry.tier()));
      sender.sendMessage(
          Component.text(
                  " " + kind.id() + " ",
                  knows(sender, kind) ? NamedTextColor.GREEN : NamedTextColor.GRAY)
              .append(SpellItems.text(entry.look().name()))
              .append(Component.text(" · " + status, NamedTextColor.DARK_GRAY)));
    }
    say.info(
        sender,
        shown.hasNext()
            ? SpellsCopy.commandListNext(shown.page(), shown.pages(), shown.page() + 1)
            : SpellsCopy.commandListPage(shown.page(), shown.pages()));
    return Command.SINGLE_SUCCESS;
  }

  private int bind(CommandSender sender, String id) {
    if (!(sender instanceof Player player)) {
      say.error(sender, SpellsCopy.commandBindPlayersOnly());
      return 0;
    }
    var kind = SpellKind.byId(id);
    if (kind.isEmpty()) {
      say.error(sender, SpellsCopy.commandUnknownSpell(id));
      return 0;
    }
    return binder.request(player, kind.get(), say) ? Command.SINGLE_SUCCESS : 0;
  }

  private int info(CommandSender sender, String id) {
    var kind = SpellKind.byId(id);
    if (kind.isEmpty()) {
      say.error(sender, SpellsCopy.commandUnknownSpell(id));
      return 0;
    }
    var entry = config.spells().entry(kind.get());
    sender.sendMessage(SpellItems.text(entry.look().name()));
    for (var line : entry.look().lore()) {
      sender.sendMessage(SpellItems.text(line));
    }
    var cost =
        entry.reagents().isEmpty()
            ? SpellsCopy.commandInfoCostNothing()
            : RefusalText.reagents(entry.reagents());
    say.info(
        sender,
        SpellsCopy.commandInfoSummary(
            RefusalText.roman(entry.tier()),
            entry.learned() ? SpellsCopy.commandInfoLearnedSuffix() : "",
            cost,
            RefusalText.seconds(entry.cooldown()),
            entry.enabled() ? "" : SpellsCopy.commandInfoDisabledSuffix()));
    return Command.SINGLE_SUCCESS;
  }

  private int scroll(CommandContext<CommandSourceStack> context, int amount)
      throws CommandSyntaxException {
    var sender = context.getSource().getSender();
    var id = getString(context, SPELL);
    var kind = SpellKind.byId(id);
    if (kind.isEmpty()) {
      say.error(sender, SpellsCopy.commandUnknownSpell(id));
      return 0;
    }
    List<Player> targets =
        context
            .getArgument(PLAYER, PlayerSelectorArgumentResolver.class)
            .resolve(context.getSource());
    for (var target : targets) {
      var scrolls = items.scrollOf(kind.get(), amount);
      for (var left : target.getInventory().addItem(scrolls).values()) {
        target.getWorld().dropItemNaturally(target.getEyeLocation(), left);
      }
      say.success(sender, SpellsCopy.adminGaveScroll(target.getName(), amount, id));
    }
    return Command.SINGLE_SUCCESS;
  }

  private int book(CommandContext<CommandSourceStack> context, int amount)
      throws CommandSyntaxException {
    var sender = context.getSource().getSender();
    var id = getString(context, SPELL);
    var book = items.book(id, amount);
    if (book.isEmpty()) {
      say.error(sender, "That spell has no discovery book: " + id);
      return 0;
    }
    List<Player> targets =
        context
            .getArgument(PLAYER, PlayerSelectorArgumentResolver.class)
            .resolve(context.getSource());
    for (var target : targets) {
      for (var left : target.getInventory().addItem(book.orElseThrow().clone()).values()) {
        target.getWorld().dropItemNaturally(target.getEyeLocation(), left);
      }
      say.success(sender, "Gave " + target.getName() + " " + amount + " " + id + " spellbook(s).");
    }
    return Command.SINGLE_SUCCESS;
  }
}
