package com.shepherdjerred.thestorm.messages;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.tuple;

import com.shepherdjerred.thestorm.messages.config.MessagesConfig;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.ServerLinks;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;

final class MessagesModuleLinksTest {

  @Test
  void registersConfiguredServerLinksAndRemovesThemOnDisable() {
    var links = new RecordingServerLinks();
    var preexisting =
        links.addLink(Component.text("Status"), URI.create("https://status.example/"));
    var module = new MessagesModule();

    module.registerServerLinks(
        links,
        List.of(
            new MessagesConfig.ServerLink("Website", "https://ts-mc.net/", List.of("website")),
            new MessagesConfig.ServerLink("Discord", "https://discord.gg/TvTCcWnYUT", List.of())));

    assertThat(links.getLinks())
        .extracting(
            link -> PlainTextComponentSerializer.plainText().serialize(link.displayName()),
            ServerLinks.ServerLink::getUrl)
        .containsExactly(
            tuple("Status", URI.create("https://status.example/")),
            tuple("Website", URI.create("https://ts-mc.net/")),
            tuple("Discord", URI.create("https://discord.gg/TvTCcWnYUT")));

    module.disable();

    assertThat(links.getLinks()).containsExactly(preexisting);
  }

  private static final class RecordingServerLinks implements ServerLinks {

    private final List<ServerLink> entries = new ArrayList<>();

    @Override
    public @Nullable ServerLink getLink(Type type) {
      return entries.stream().filter(link -> link.getType() == type).findFirst().orElse(null);
    }

    @Override
    public List<ServerLink> getLinks() {
      return List.copyOf(entries);
    }

    @Override
    public ServerLink setLink(Type type, URI url) {
      entries.removeIf(link -> link.getType() == type);
      return addLink(type, url);
    }

    @Override
    public ServerLink addLink(Type type, URI url) {
      var entry = new Entry(type, Component.text(type.name()), url);
      entries.add(entry);
      return entry;
    }

    @Override
    public ServerLink addLink(Component displayName, URI url) {
      var entry = new Entry(null, displayName, url);
      entries.add(entry);
      return entry;
    }

    @Deprecated
    @Override
    public ServerLink addLink(String displayName, URI url) {
      throw new UnsupportedOperationException("use addLink(Component, URI)");
    }

    @Override
    public boolean removeLink(ServerLink link) {
      return entries.remove(link);
    }

    @Override
    public ServerLinks copy() {
      var copy = new RecordingServerLinks();
      copy.entries.addAll(entries);
      return copy;
    }
  }

  private record Entry(ServerLinks.@Nullable Type type, Component displayName, URI url)
      implements ServerLinks.ServerLink {

    @Override
    public ServerLinks.@Nullable Type getType() {
      return type;
    }

    @Override
    public Component displayName() {
      return displayName;
    }

    @Deprecated
    @Override
    public String getDisplayName() {
      throw new UnsupportedOperationException("use displayName()");
    }

    @Override
    public URI getUrl() {
      return url;
    }
  }
}
