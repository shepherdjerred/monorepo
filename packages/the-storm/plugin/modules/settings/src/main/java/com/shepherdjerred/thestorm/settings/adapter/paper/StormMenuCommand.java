package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.ArrayList;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** Entry points delegate to the existing player commands so their permissions still apply. */
public final class StormMenuCommand {
  private final StormMenu menu;

  public StormMenuCommand(StormMenu menu) {
    this.menu = menu;
  }

  public void register(CommandRegistrar registrar) {
    var root =
        Commands.literal("menu")
            .requires(source -> source.getSender().hasPermission(SettingsCommand.PERMISSION))
            .executes(context -> SettingsCommand.asPlayer(context, this::home));
    for (var style : MenuStyle.values()) {
      root.then(
          Commands.literal(style.id())
              .executes(
                  context -> SettingsCommand.asPlayer(context, player -> select(player, style))));
    }
    registrar.register(root.build());
  }

  private void home(Player player) {
    var actions = new ArrayList<Action>();
    if (menu.available("claim"))
      actions.add(link("here", Material.COMPASS, SettingsCopy.stormHere(), "claim menu"));
    if (menu.available("town"))
      actions.add(link("towns", Material.OAK_DOOR, SettingsCopy.stormTowns(), "town menu"));
    if (menu.available("lock"))
      actions.add(link("locks", Material.CHEST, SettingsCopy.stormLocks(), "lock menu"));
    if (menu.available("friend"))
      actions.add(
          link("friends", Material.PLAYER_HEAD, SettingsCopy.stormFriends(), "friend menu"));
    actions.add(link("recap", Material.WRITABLE_BOOK, SettingsCopy.recapTitle(), "recap"));
    actions.add(link("settings", Material.COMPARATOR, SettingsCopy.label(), "settings"));
    if (menu.available("skills"))
      actions.add(
          link("skills", Material.EXPERIENCE_BOTTLE, SettingsCopy.stormSkills(), "skills menu"));
    if (menu.available("perks"))
      actions.add(link("perks", Material.NETHER_STAR, SettingsCopy.stormPerks(), "perks"));
    if (menu.available("spells"))
      actions.add(link("spells", Material.ENCHANTED_BOOK, SettingsCopy.stormSpells(), "spells"));
    if (AccessCommands.allowed(player)) {
      actions.add(link("support", Material.SPYGLASS, SettingsCopy.accessTitle(), "accessadmin"));
    }
    var style =
        new Action(
            "style", Material.PAINTING, Component.text(SettingsCopy.stormStyle()), this::styles);
    menu.open(
        player,
        new Screen(
            Component.text(SettingsCopy.stormTitle()),
            Component.text(SettingsCopy.stormHome()),
            actions,
            Optional.of(style)));
  }

  private static Action link(String id, Material icon, String label, String command) {
    return new Action(id, icon, Component.text(label), player -> player.performCommand(command));
  }

  private void styles(Player player) {
    var choices = new ArrayList<Action>();
    var bedrock = StormMenu.bedrock(player);
    if (!bedrock) {
      choices.add(
          choice(MenuStyle.ILLUSTRATED, Material.PAINTING, SettingsCopy.stormIllustrated()));
    }
    choices.add(choice(MenuStyle.PLAIN, Material.PAPER, SettingsCopy.stormPlain()));
    choices.add(choice(MenuStyle.INVENTORY, Material.CHEST, SettingsCopy.stormInventory()));
    menu.open(
        player,
        new Screen(
            Component.text(SettingsCopy.stormStyle()),
            Component.text(bedrock ? SettingsCopy.stormBedrock() : SettingsCopy.stormStyles()),
            choices,
            Optional.of(
                new Action(
                    "back",
                    Material.ARROW,
                    Component.text(SettingsCopy.stormBack()),
                    this::home))));
  }

  private Action choice(MenuStyle style, Material icon, String label) {
    return new Action(style.id(), icon, Component.text(label), player -> select(player, style));
  }

  private void select(Player player, MenuStyle style) {
    if (style == MenuStyle.ILLUSTRATED && StormMenu.bedrock(player)) {
      styles(player);
      return;
    }
    if (!menu.save(player, style)) {
      home(player);
    }
  }
}
