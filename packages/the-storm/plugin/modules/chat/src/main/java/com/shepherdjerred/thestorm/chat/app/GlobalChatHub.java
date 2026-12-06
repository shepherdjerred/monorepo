package com.shepherdjerred.thestorm.chat.app;

import com.shepherdjerred.thestorm.chat.domain.AcceptedMessage;
import com.shepherdjerred.thestorm.chat.domain.ChannelKey;
import com.shepherdjerred.thestorm.chat.domain.ChatText;
import com.shepherdjerred.thestorm.chat.domain.Speaker;
import java.time.InstantSource;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;

/** The {@link GlobalChat} port: fans player chat out to bridges and shows relayed lines. */
public final class GlobalChatHub implements GlobalChat {

  private final ChatService service;
  private final ChatOutput output;
  private final InstantSource time;
  private final Consumer<RuntimeException> listenerFailures;
  private final List<Entry> listeners = new CopyOnWriteArrayList<>();

  /**
   * @param listenerFailures told when a listener throws; the other listeners still run and the
   *     player's message is still delivered
   */
  public GlobalChatHub(
      ChatService service,
      ChatOutput output,
      InstantSource time,
      Consumer<RuntimeException> listenerFailures) {
    this.service = service;
    this.output = output;
    this.time = time;
    this.listenerFailures = listenerFailures;
  }

  @Override
  public Subscription subscribe(Consumer<ChatLine> listener) {
    return subscribe(Set.of(ChatChannel.GLOBAL), listener);
  }

  @Override
  public Subscription subscribe(Set<ChatChannel> channels, Consumer<ChatLine> listener) {
    var entry = new Entry(Set.copyOf(channels), listener);
    listeners.add(entry);
    return () -> listeners.remove(entry);
  }

  @Override
  public void broadcastExternal(String source, String author, String text) {
    if (!service.ready()) {
      return;
    }
    var cleaned = ChatText.clean(text);
    if (cleaned.isEmpty()) {
      throw new IllegalArgumentException("relayed messages must not be blank");
    }
    output.deliverExternal(service.renderExternal(source, author, cleaned));
    notify(
        new ChatLine(
            time.instant(),
            new ChatAuthor.External(ChatText.clean(source), ChatText.clean(author)),
            cleaned));
  }

  @Override
  public void broadcastAsPlayer(UUID playerId, String playerName, String text) {
    if (!service.ready()) {
      return;
    }
    var cleaned = ChatText.clean(text);
    if (cleaned.isEmpty()) {
      throw new IllegalArgumentException("player messages must not be blank");
    }
    var now = time.instant();
    var speaker = new Speaker(playerId, ChatText.clean(playerName), true, true);
    var outgoing =
        new OutgoingLine(
            ChannelKey.GLOBAL,
            speaker,
            new AcceptedMessage(cleaned, now, false),
            Set.of(),
            false,
            Optional.empty(),
            Optional.empty());
    output.deliverPlayerLine(outgoing);
    notify(
        new ChatLine(
            now,
            new ChatAuthor.InGame(speaker.id(), speaker.name()),
            cleaned,
            true,
            Optional.empty(),
            ChatChannel.GLOBAL));
  }

  /**
   * Tells listeners about a delivered player message in their subscribed channels. Emotes stay in
   * game.
   */
  public void published(OutgoingLine line) {
    if (line.emote()) {
      return;
    }
    var publication =
        line.publication().or(com.shepherdjerred.thestorm.core.safety.ContentPublication::current);
    notify(
        new ChatLine(
            line.at(),
            new ChatAuthor.InGame(line.speaker().id(), line.speaker().name()),
            line.text(),
            publication
                .map(com.shepherdjerred.thestorm.core.safety.ContentPublication.Context::screened)
                .orElse(false),
            publication.flatMap(
                com.shepherdjerred.thestorm.core.safety.ContentPublication.Context::submissionId),
            ChatChannel.of(line.channel())));
  }

  private void notify(ChatLine line) {
    for (var entry : listeners) {
      if (!entry.channels().contains(line.channel())) {
        continue;
      }
      try {
        entry.listener().accept(line);
      } catch (RuntimeException e) {
        listenerFailures.accept(e);
      }
    }
  }

  private record Entry(Set<ChatChannel> channels, Consumer<ChatLine> listener) {}
}
