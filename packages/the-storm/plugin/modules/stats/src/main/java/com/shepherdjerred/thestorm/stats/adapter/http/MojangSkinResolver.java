package com.shepherdjerred.thestorm.stats.adapter.http;

import com.shepherdjerred.thestorm.stats.app.SkinProfileResolver;
import com.shepherdjerred.thestorm.stats.domain.SkinTextureHash;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.jspecify.annotations.Nullable;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Reads a player's skin texture hash from the Mojang session server profile endpoint over an owned
 * virtual-thread executor. It maps status codes onto {@link SkinProfileResolver.Lookup} so the
 * backfill can tell "no such account" from "slow down".
 */
public final class MojangSkinResolver implements SkinProfileResolver, AutoCloseable {

  public static final URI SESSION_SERVER = URI.create("https://sessionserver.mojang.com/");
  private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
  private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);
  private static final String PROFILE_PATH = "session/minecraft/profile/";
  private static final int HTTP_OK = 200;
  private static final int HTTP_TOO_MANY_REQUESTS = 429;
  private static final int HTTP_CLIENT_ERROR = 400;
  private static final int HTTP_SERVER_ERROR = 500;
  private static final int HTTP_NO_CONTENT = 204;

  private final URI baseUri;
  private final JsonMapper json = JsonMapper.builder().build();
  private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
  private final HttpClient client =
      HttpClient.newBuilder().executor(executor).connectTimeout(CONNECT_TIMEOUT).build();

  /** {@code baseUri} must end with a slash; production uses {@link #SESSION_SERVER}. */
  public MojangSkinResolver(URI baseUri) {
    this.baseUri = baseUri;
  }

  @Override
  public CompletableFuture<Lookup> lookup(UUID player) {
    var request =
        HttpRequest.newBuilder(baseUri.resolve(PROFILE_PATH + undashed(player)))
            .timeout(REQUEST_TIMEOUT)
            .header("Accept", "application/json")
            .GET()
            .build();
    return client
        .sendAsync(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
        .thenApply(response -> interpret(player, response.statusCode(), response.body()));
  }

  private Lookup interpret(UUID player, int status, String body) {
    if (status == HTTP_OK) {
      return new Lookup.Found(textureHashOf(player, body));
    }
    if (status == HTTP_TOO_MANY_REQUESTS) {
      return new Lookup.RateLimited();
    }
    if (status == HTTP_NO_CONTENT || (status >= HTTP_CLIENT_ERROR && status < HTTP_SERVER_ERROR)) {
      return new Lookup.Unresolvable(status);
    }
    if (status >= HTTP_SERVER_ERROR) {
      return new Lookup.ServerError(status);
    }
    throw new IllegalStateException(
        "Mojang session server returned unexpected HTTP " + status + " for " + player);
  }

  /**
   * The skin hash in the profile's signed {@code textures} property, null when the profile has no
   * custom skin. A skin URL that is not a Mojang texture is a changed upstream contract and fails
   * loudly rather than recording "no skin".
   */
  private @Nullable String textureHashOf(UUID player, String body) {
    var profile = json.readTree(body);
    for (JsonNode property : profile.path("properties")) {
      if (!"textures".equals(property.path("name").asString())) {
        continue;
      }
      var decoded =
          new String(
              Base64.getDecoder().decode(property.path("value").asString()),
              StandardCharsets.UTF_8);
      var url = json.readTree(decoded).path("textures").path("SKIN").path("url").asString();
      if (url.isEmpty()) {
        return null;
      }
      return SkinTextureHash.fromUrl(url)
          .orElseThrow(() ->
              new IllegalStateException(
                  "Mojang profile for " + player + " has an unrecognised skin URL: " + url));
    }
    return null;
  }

  private static String undashed(UUID player) {
    return player.toString().replace("-", "");
  }

  @Override
  public void close() {
    client.shutdownNow();
    executor.close();
  }
}
