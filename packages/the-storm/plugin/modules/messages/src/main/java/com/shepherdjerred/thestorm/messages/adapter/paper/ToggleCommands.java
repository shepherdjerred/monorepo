package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.messages.domain.Channel;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/**
 * {@code /toggle-tips}, {@code /toggle-ads} and {@code /toggle-games}: mute or unmute an
 * announcement channel. Only the channels that are actually announced get a command.
 */
public final class ToggleCommands {

  private final PreferenceStore preferences;
  private final Set<Channel> channels;

  public ToggleCommands(PreferenceStore preferences, Set<Channel> channels) {
    this.preferences = preferences;
    this.channels = channels.isEmpty() ? Set.of() : Set.copyOf(EnumSet.copyOf(channels));
  }

  /** Registers the command for each announced channel. */
  public void register(CommandRegistrar registrar) {
    for (var node : nodes()) {
      registrar.register(node);
    }
  }

  /** The command nodes, in channel order. */
  public List<LiteralCommandNode<CommandSourceStack>> nodes() {
    return EnumSet.allOf(Channel.class).stream()
        .filter(channels::contains)
        .map(this::node)
        .toList();
  }

  private LiteralCommandNode<CommandSourceStack> node(Channel channel) {
    var label = label(channel);
    return Commands.literal("toggle-" + channel.name().toLowerCase(Locale.ROOT))
        .requires(source -> source.getSender() instanceof Player)
        .executes(context -> {
          if (context.getSource().getSender() instanceof Player player) {
            var hears = preferences.toggle(player, channel).hears(channel);
            player.sendMessage(HouseStyle.info(label, state(subject(channel), hears)));
          }
          return Command.SINGLE_SUCCESS;
        })
        .build();
  }

  /** The announcement label for {@code channel}, such as {@code Tips}. */
  public static String label(Channel channel) {
    return switch (channel) {
      case TIPS -> MessagesCopy.labelTips();
      case ADS -> MessagesCopy.labelAds();
      case GAMES -> MessagesCopy.labelGames();
    };
  }

  /** What the toggle reply says is on or off. */
  private static String subject(Channel channel) {
    return switch (channel) {
      case TIPS, ADS -> label(channel);
      case GAMES -> MessagesCopy.toggleSubjectGames();
    };
  }

  private static Component state(String subject, boolean on) {
    return MiniCopy.render(
        on ? MessagesCopy.richToggleOn() : MessagesCopy.richToggleOff(),
        MiniCopy.text("label", subject));
  }
}
