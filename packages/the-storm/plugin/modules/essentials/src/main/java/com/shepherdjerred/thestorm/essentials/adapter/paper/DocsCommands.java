package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static io.papermc.paper.command.brigadier.Commands.argument;
import static io.papermc.paper.command.brigadier.Commands.literal;

import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.item.FieldGuideItems;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.essentials.adapter.files.FieldGuides;
import com.shepherdjerred.thestorm.essentials.adapter.files.FieldGuides.Topic;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.ItemLore;
import io.papermc.paper.datacomponent.item.WrittenBookContent;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import net.kyori.adventure.inventory.Book;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** Opens the field-guide menu and gives players copies of the guides they choose. */
final class DocsCommands {

  private static final String TOPIC = "topic";
  private static final int NON_COPYABLE_BOOK_GENERATION = 3;

  private final FieldGuides guides;
  private final Map<String, Topic> topics;
  private final Book menu;
  private final SealedWorlds sealed;

  DocsCommands(FieldGuides guides, SealedWorlds sealed) {
    this.guides = guides;
    this.sealed = sealed;
    var byId = new HashMap<String, Topic>();
    guides.topics().forEach(topic -> byId.put(topic.id(), topic));
    topics = Map.copyOf(byId);
    menu = DocsMenu.book(guides);
  }

  void register(CommandRegistrar commands) {
    commands.register(
        literal("docs")
            .requires(Cmd.permission(EssentialsPermissions.DOCS))
            .executes(context -> open(context.getSource().getSender()))
            .then(literal("list").executes(context -> list(context.getSource().getSender())))
            .then(
                argument(TOPIC, StringArgumentType.word())
                    .suggests(Cmd.suggest(topics::keySet))
                    .executes(this::showTopic)
                    .then(literal("book").executes(this::giveBook)))
            .build());
  }

  private int open(CommandSender sender) {
    if (sender instanceof Player player) {
      player.openBook(menu);
      DocsMenu.chatHint(player);
    } else {
      DocsMenu.chatIndex(sender, guides);
    }
    return Cmd.OK;
  }

  private int list(CommandSender sender) {
    DocsMenu.chatIndex(sender, guides);
    return Cmd.OK;
  }

  private int showTopic(CommandContext<CommandSourceStack> context) {
    var sender = context.getSource().getSender();
    var topic = topics.get(Cmd.string(context, TOPIC).toLowerCase(Locale.ROOT));
    if (topic == null) {
      return unknownTopic(sender);
    }
    DocsMenu.chatTopic(sender, topic);
    return Cmd.OK;
  }

  private int giveBook(CommandContext<CommandSourceStack> context) {
    var sender = context.getSource().getSender();
    var topic = topics.get(Cmd.string(context, TOPIC).toLowerCase(Locale.ROOT));
    if (topic == null) {
      return unknownTopic(sender);
    }
    if (!(sender instanceof Player player)) {
      Say.error(sender, DocsMenu.LABEL, "Only players can receive a guidebook.");
      return 0;
    }
    if (sealed.isSealed(player.getWorld())) {
      Say.error(sender, DocsMenu.LABEL, "Return to survival to pick up a guidebook.");
      return 0;
    }
    if (!player.getInventory().addItem(guidebook(topic)).isEmpty()) {
      Say.error(
          sender,
          DocsMenu.LABEL,
          "Your inventory is full. Make room for the guidebook and try again.");
      return 0;
    }
    Say.success(sender, DocsMenu.LABEL, "Added " + topic.title() + " to your inventory.");
    return Cmd.OK;
  }

  private static int unknownTopic(CommandSender sender) {
    Say.error(sender, DocsMenu.LABEL, "Unknown topic. Browse topics with /docs or /docs list.");
    return 0;
  }

  private static ItemStack guidebook(Topic topic) {
    var book = ItemStack.of(Material.WRITTEN_BOOK);
    book.setData(
        DataComponentTypes.WRITTEN_BOOK_CONTENT,
        WrittenBookContent.writtenBookContent(topic.title(), DocsMenu.AUTHOR)
            .generation(NON_COPYABLE_BOOK_GENERATION)
            .addPages(topic.pages().stream().map(Component::text).toList())
            .build());
    book.setData(
        DataComponentTypes.LORE,
        ItemLore.lore(
            List.of(
                guideLore("Personal reading copy"), guideLore("Dropping this book discards it"))));
    FieldGuideItems.mark(book);
    return book;
  }

  private static Component guideLore(String line) {
    return Component.text(line, NamedTextColor.GRAY).decoration(TextDecoration.ITALIC, false);
  }
}
