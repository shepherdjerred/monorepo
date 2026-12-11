package com.shepherdjerred.thestorm.core.commands;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.mojang.brigadier.tree.CommandNode;
import com.mojang.brigadier.tree.LiteralCommandNode;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.command.CommandSender;
import org.junit.jupiter.api.Test;

final class CommandRegistrarTest {

  /** One call to Paper's registrar: the node's label, its description and its aliases. */
  record Registration(String label, String description, List<String> aliases) {}

  private final CommandDispatcher<CommandSourceStack> dispatcher = new CommandDispatcher<>();
  private final List<Registration> registrations = new ArrayList<>();
  private final List<String> filed = new ArrayList<>();
  private final List<Component> said = new ArrayList<>();

  /** Paper's registrar: records each root's label, description and aliases. */
  private final Commands paper =
      proxy(
          Commands.class,
          (method, args) -> {
            if (!"register".equals(method) || !(args[0] instanceof CommandNode<?> node))
              throw new UnsupportedOperationException(method);
            var aliases =
                args.length > 2 && args[2] instanceof Collection<?> labels
                    ? labels.stream().map(String::valueOf).toList()
                    : List.<String>of();
            registrations.add(new Registration(node.getName(), String.valueOf(args[1]), aliases));
            return Set.of(node.getName());
          });

  private final CommandSender sender =
      proxy(
          CommandSender.class,
          (method, args) -> {
            if ("sendMessage".equals(method)
                && args.length == 1
                && args[0] instanceof Component line) return said.add(line);
            throw new UnsupportedOperationException(method);
          });
  private final CommandSourceStack source =
      proxy(
          CommandSourceStack.class,
          (method, args) -> {
            if ("getSender".equals(method)) return sender;
            throw new UnsupportedOperationException(method);
          });
  private CatalogCommands catalog =
      new CatalogCommands(
          CommandCatalogTest.catalog(Map.of("commands/test.yml", CommandCatalogTest.TRAVEL)));

  /** Answers an interface method by name. */
  interface Call {
    Object answer(String method, Object[] args);
  }

  private static <T> T proxy(Class<T> type, Call call) {
    return type.cast(
        Proxy.newProxyInstance(
            type.getClassLoader(),
            new Class<?>[] {type},
            (instance, method, args) ->
                "toString".equals(method.getName())
                    ? type.getSimpleName()
                    : call.answer(method.getName(), args == null ? new Object[0] : args)));
  }

  private List<String> run(String input) throws CommandSyntaxException {
    for (var registration : registrations) {
      catalog.registered(registration.label()).ifPresent(dispatcher.getRoot()::addChild);
    }
    said.clear();
    dispatcher.execute(input, source);
    return said.stream().map(PlainTextComponentSerializer.plainText()::serialize).toList();
  }

  private LiteralCommandNode<CommandSourceStack> ticket(String label) {
    return Commands.literal(label)
        .executes(context -> {
          filed.add("usage");
          return 1;
        })
        .then(
            Commands.literal("view")
                .then(
                    Commands.argument("id", StringArgumentType.word())
                        .executes(context -> {
                          filed.add("view " + StringArgumentType.getString(context, "id"));
                          return 1;
                        })))
        .then(
            Commands.argument("text", StringArgumentType.greedyString())
                .executes(context -> {
                  filed.add(StringArgumentType.getString(context, "text"));
                  return 1;
                }))
        .build();
  }

  @Test
  void appliesTheCatalogSummaryAndAliases() throws CommandSyntaxException {
    catalog.on(paper).register(Commands.literal("spawn").executes(context -> 1).build());

    assertThat(registrations)
        .containsExactly(
            new Registration("spawn", "Go to the server spawn.", List.of("hub", "lobby")));
    var spawn = catalog.catalog().find("spawn").orElseThrow();
    assertThat(catalog.registered(spawn)).isPresent();
    assertThat(run("spawn help"))
        .containsExactly(
            "[Help]: /spawn — Go to the server spawn.",
            "  /spawn — Teleport to spawn.",
            "  Also: /hub, /lobby",
            "  More: https://docs.ts-mc.net/commands/travel/");
    assertThat(run("spawn ?")).hasSize(4);
  }

  @Test
  void staffHelpHasNoDocsLink() throws CommandSyntaxException {
    catalog.on(paper).register(Commands.literal("kick").executes(context -> 1).build());

    assertThat(run("kick help"))
        .containsExactly(
            "[Help]: /kick — Kick a player.", "  /kick <player> [reason] — Kick a player.");
  }

  @Test
  void freeTextRootsAnswerHelpButKeepLongerText() throws CommandSyntaxException {
    catalog.on(paper).register(ticket("ticket"));

    assertThat(run("ticket help"))
        .startsWith(
            "[Help]: /ticket — Report a problem to staff.", "  Describe what happened and where.");
    assertThat(run("ticket ?")).first().asString().startsWith("[Help]: /ticket");
    assertThat(filed).isEmpty();

    assertThat(run("ticket help I'm stuck")).isEmpty();
    assertThat(run("ticket ? where is spawn")).isEmpty();
    assertThat(run("ticket my house burned")).isEmpty();
    run("ticket view 12");
    run("ticket");
    assertThat(filed)
        .containsExactly(
            "help I'm stuck", "? where is spawn", "my house burned", "view 12", "usage");
  }

  @Test
  void separatelyRegisteredLabelsEachGetHelp() throws CommandSyntaxException {
    catalog.on(paper).registerEachLabel("ticket", this::ticket);

    assertThat(registrations)
        .containsExactly(
            new Registration("ticket", "Report a problem to staff.", List.of()),
            new Registration("report", "Report a problem to staff.", List.of()));
    assertThat(run("report help")).first().asString().startsWith("[Help]: /ticket");
    run("report help me");
    assertThat(filed).containsExactly("help me");
  }

  @Test
  void helpIsAvailableWhenTheSiblingsFreeTextIsRestricted() throws CommandSyntaxException {
    catalog
        .on(paper)
        .register(
            Commands.literal("ticket")
                .then(
                    Commands.argument("text", StringArgumentType.greedyString())
                        .requires(_ -> false)
                        .executes(context -> {
                          filed.add(StringArgumentType.getString(context, "text"));
                          return 1;
                        }))
                .build());

    assertThat(run("ticket help")).first().asString().startsWith("[Help]: /ticket");
    assertThat(run("ticket ?")).first().asString().startsWith("[Help]: /ticket");
    assertThatThrownBy(() -> run("ticket help hello")).isInstanceOf(CommandSyntaxException.class);
    assertThat(filed).isEmpty();
  }

  @Test
  void aRootWithoutAnEntryFailsStartup() {
    var registrar = catalog.on(paper);

    assertThatThrownBy(() -> registrar.register(Commands.literal("fly").build()))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("/fly has no entry");
    assertThatThrownBy(() -> registrar.register(Commands.literal("hub").build()))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("alias of /spawn");
    assertThatThrownBy(() -> registrar.registerEachLabel("spawn", label -> ticket("ticket")))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("built /ticket for the label /spawn");
  }

  @Test
  void aBespokeHelpSubcommandIsRejected() {
    var node =
        Commands.literal("spawn").then(Commands.literal("help").executes(context -> 1)).build();

    assertThatThrownBy(() -> catalog.on(paper).register(node))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("defines its own 'help'");
  }

  @Test
  void loadsTheCoreCategoriesFromTheClassPath() {
    catalog = CatalogCommands.load(getClass().getClassLoader());

    assertThat(catalog.catalog().categories())
        .extracting(CommandCategory::id)
        .containsExactly(
            "start", "travel", "land", "economy", "games", "progression", "social", "staff");
  }
}
