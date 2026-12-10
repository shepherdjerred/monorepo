package com.shepherdjerred.thestorm.stats.adapter.http;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.stats.app.SkinProfileResolver.Lookup;
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

final class MojangSkinResolverTest {

  private static final UUID PLAYER = UUID.fromString("11111111-2222-4333-8444-555555555555");
  private static final String HASH =
      "1a4af718455d4aab528e7a61f86fa25e6a369d1768dcb13f7df319a713eb810b";

  private final AtomicInteger status = new AtomicInteger(200);
  private volatile String body = "";
  private final CopyOnWriteArrayList<String> paths = new CopyOnWriteArrayList<>();
  private HttpServer server;
  private MojangSkinResolver resolver;

  @BeforeEach
  void start() throws Exception {
    server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/",
        exchange -> {
          paths.add(exchange.getRequestURI().getPath());
          var bytes = body.getBytes(StandardCharsets.UTF_8);
          exchange.sendResponseHeaders(status.get(), status.get() == 204 ? -1 : bytes.length);
          if (status.get() != 204) {
            exchange.getResponseBody().write(bytes);
          }
          exchange.close();
        });
    server.start();
    resolver =
        new MojangSkinResolver(
            URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/"));
  }

  @AfterEach
  void stop() {
    resolver.close();
    server.stop(0);
  }

  @Test
  void readsTheSkinHashFromTheTexturesProperty() throws Exception {
    body =
        profile(
            "{\"textures\":{\"SKIN\":{\"url\":\"http://textures.minecraft.net/texture/"
                + HASH
                + "\"}}}");

    assertThat(resolver.lookup(PLAYER).get()).isEqualTo(new Lookup.Found(HASH));
    assertThat(paths)
        .containsExactly("/session/minecraft/profile/11111111222243338444555555555555");
  }

  @Test
  void aProfileWithoutACustomSkinIsFoundWithNoHash() throws Exception {
    body = profile("{\"textures\":{}}");
    assertThat(resolver.lookup(PLAYER).get()).isEqualTo(new Lookup.Found(null));

    body = "{\"id\":\"x\",\"name\":\"Steve\",\"properties\":[]}";
    assertThat(resolver.lookup(PLAYER).get()).isEqualTo(new Lookup.Found(null));
  }

  @Test
  void mapsStatusCodesOntoTypedOutcomes() throws Exception {
    status.set(204);
    assertThat(resolver.lookup(PLAYER).get()).isEqualTo(new Lookup.Unresolvable(204));
    status.set(404);
    assertThat(resolver.lookup(PLAYER).get()).isEqualTo(new Lookup.Unresolvable(404));
    status.set(400);
    assertThat(resolver.lookup(PLAYER).get()).isEqualTo(new Lookup.Unresolvable(400));
    status.set(429);
    assertThat(resolver.lookup(PLAYER).get()).isEqualTo(new Lookup.RateLimited());
    status.set(503);
    assertThat(resolver.lookup(PLAYER).get()).isEqualTo(new Lookup.ServerError(503));
  }

  @Test
  void anUnrecognisedSkinUrlFailsLoudly() {
    body = profile("{\"textures\":{\"SKIN\":{\"url\":\"https://example.com/skin.png\"}}}");

    assertThatThrownBy(() -> resolver.lookup(PLAYER).get())
        .isInstanceOf(ExecutionException.class)
        .hasRootCauseInstanceOf(IllegalStateException.class)
        .hasMessageContaining("unrecognised skin URL");
  }

  private static String profile(String texturesJson) {
    var value = Base64.getEncoder().encodeToString(texturesJson.getBytes(StandardCharsets.UTF_8));
    return "{\"id\":\"11111111222243338444555555555555\",\"name\":\"Alice\",\"properties\":"
        + "[{\"name\":\"textures\",\"value\":\""
        + value
        + "\"}]}";
  }
}
