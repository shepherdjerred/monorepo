package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.domain.Channel;
import com.shepherdjerred.thestorm.messages.domain.ShuffleBag;
import java.util.List;
import java.util.function.Supplier;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import org.bukkit.Server;

/**
 * Broadcasts one announcement per run, such as {@code [Tips]: ...}, to every online player who has
 * not muted the channel. Messages come up in shuffled rounds. Runs on the main thread from the
 * scheduler.
 */
public final class Announcer implements Runnable {

  private final Channel channel;
  private final String label;
  private final Supplier<List<Component>> messages;
  private final Audience audience;
  private ShuffleBag bag;
  private int bagSize;

  /**
   * Where announcements go and how the next one is picked.
   *
   * @param server the online players
   * @param preferences each player's muted channels
   * @param random shuffles each round
   */
  public record Audience(Server server, PreferenceStore preferences, RandomGenerator random) {}

  public Announcer(Channel channel, String label, List<Component> messages, Audience audience) {
    this(channel, label, () -> List.copyOf(messages), audience);
  }

  public Announcer(
      Channel channel, String label, Supplier<List<Component>> messages, Audience audience) {
    this.channel = channel;
    this.label = label;
    this.messages = messages;
    this.audience = audience;
    var initial = messages.get();
    this.bagSize = Math.max(1, initial.size());
    this.bag = ShuffleBag.of(this.bagSize);
  }

  @Override
  public void run() {
    var pool = messages.get();
    if (pool.isEmpty()) return;
    if (pool.size() != bagSize) {
      bagSize = pool.size();
      bag = ShuffleBag.of(bagSize);
    }
    var draw = bag.draw(audience.random());
    bag = draw.next();
    var announcement = HouseStyle.info(label, pool.get(draw.index()));
    for (var player : audience.server().getOnlinePlayers()) {
      if (audience.preferences().read(player).hears(channel)) {
        player.sendMessage(announcement);
      }
    }
  }
}
