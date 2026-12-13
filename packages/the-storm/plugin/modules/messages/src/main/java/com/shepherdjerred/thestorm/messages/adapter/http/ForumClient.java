package com.shepherdjerred.thestorm.messages.adapter.http;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;
import tools.jackson.databind.json.JsonMapper;

/** The forum's private link endpoint and public announcement feed. */
public final class ForumClient implements AutoCloseable {
  private static final URI PUBLIC = URI.create("https://ts-mc.net");
  private static final Duration TIMEOUT = Duration.ofSeconds(5);
  private static final JsonMapper JSON = JsonMapper.builder().build();

  public enum LinkResult {
    LINKED,
    CODE_UNAVAILABLE,
    FAILED
  }

  public record Announcement(String title, URI destination) {
    public String url() {
      return destination.toString();
    }
  }

  private final URI linkEndpoint;
  private final String bearer;
  private final HttpClient client = HttpClient.newBuilder().connectTimeout(TIMEOUT).build();
  private @Nullable CompletableFuture<Optional<Announcement>> pending;

  public ForumClient(String origin, String bearer) {
    var internal = URI.create(origin);
    if (!("http".equals(internal.getScheme()) || "https".equals(internal.getScheme()))
        || internal.getHost() == null
        || internal.getUserInfo() != null
        || !internal.getRawPath().isEmpty()
        || internal.getRawQuery() != null
        || internal.getRawFragment() != null
        || !bearer.matches("\\S{32,}")) {
      throw new IllegalArgumentException("Invalid Storm Forum Minecraft linking bootstrap");
    }
    linkEndpoint = internal.resolve("/internal/v1/minecraft/link");
    this.bearer = bearer;
  }

  public CompletableFuture<LinkResult> link(UUID id, String name, String code) {
    var payload =
        JSON.writeValueAsString(Map.of("uuid", id.toString(), "name", name, "code", code));
    var request =
        HttpRequest.newBuilder(linkEndpoint)
            .timeout(TIMEOUT)
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer " + bearer)
            .POST(HttpRequest.BodyPublishers.ofString(payload))
            .build();
    return client
        .sendAsync(request, HttpResponse.BodyHandlers.discarding())
        .thenApply(response ->
            switch (response.statusCode()) {
              case 200 -> LinkResult.LINKED;
              case 409 -> LinkResult.CODE_UNAVAILABLE;
              default -> LinkResult.FAILED;
            });
  }

  /** Simultaneous joins share the in-flight public request. */
  public synchronized CompletableFuture<Optional<Announcement>> latest() {
    if (pending != null && !pending.isDone()) return pending;
    var request =
        HttpRequest.newBuilder(PUBLIC.resolve("/storm-theme/announcement"))
            .timeout(TIMEOUT)
            .header("Accept", "application/json")
            .GET()
            .build();
    pending =
        client
            .sendAsync(
                request,
                _ ->
                    HttpResponse.BodySubscribers.limiting(
                        HttpResponse.BodySubscribers.ofString(StandardCharsets.UTF_8), 8192))
            .thenApply(ForumClient::announcement);
    return pending;
  }

  static Optional<Announcement> announcement(HttpResponse<String> response) {
    if (response.statusCode() != 200) {
      throw new IllegalStateException("The forum returned HTTP " + response.statusCode());
    }
    var item = JSON.readTree(response.body()).required("announcement");
    if (item.isNull()) return Optional.empty();
    var title = item.required("title").stringValueOpt().orElseThrow();
    var url = URI.create(item.required("url").stringValueOpt().orElseThrow());
    if (title.isBlank()
        || !"https".equals(url.getScheme())
        || !PUBLIC.getHost().equals(url.getHost())
        || url.getUserInfo() != null
        || url.getPort() != -1
        || !url.getPath().startsWith("/threads/")) {
      throw new IllegalStateException("Invalid public forum announcement");
    }
    return Optional.of(new Announcement(title, url));
  }

  @Override
  public void close() {
    client.shutdownNow();
  }
}
