package com.shepherdjerred.thestorm.core.flags;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.atomic.AtomicReference;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/**
 * Reads variant flags, whose value is a string, from the deployment's snapshot. {@link FlagsClient}
 * answers only booleans. Each read revalidates the last snapshot by its ETag, so polling an
 * unchanged deployment costs one empty response.
 */
public final class FlagSnapshots implements AutoCloseable {
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(2);
  private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(3);

  private record Snapshot(String etag, Map<String, String> variants) {}

  private final HttpClient client;
  private final URI endpoint;
  private final AtomicReference<Optional<Snapshot>> last = new AtomicReference<>(Optional.empty());

  public FlagSnapshots(URI base, String deployment) {
    this.endpoint =
        FlagsClient.validateBase(base)
            .resolve("/v1/deployments/" + FlagsClient.validateDeployment(deployment) + "/snapshot");
    this.client = HttpClient.newBuilder().connectTimeout(CONNECT_TIMEOUT).build();
  }

  /**
   * The current value of the variant flag {@code key}, or empty when the deployment has no such
   * flag. Fails with {@link FlagProviderUnavailableException} while Flags cannot be reached.
   */
  public CompletableFuture<Optional<String>> variant(String key) {
    var known = last.get();
    var request = HttpRequest.newBuilder(endpoint).timeout(REQUEST_TIMEOUT).GET();
    known.ifPresent(snapshot -> request.header("If-None-Match", snapshot.etag()));
    return client
        .sendAsync(request.build(), HttpResponse.BodyHandlers.ofString())
        .handle((response, failure) -> {
          if (failure != null) {
            var cause = FlagProviderUnavailableException.unwrap(failure);
            if (!(cause instanceof IOException)) throw new CompletionException(cause);
            throw new FlagProviderUnavailableException(cause);
          }
          return Optional.ofNullable(read(response, known).variants().get(key));
        });
  }

  private Snapshot read(HttpResponse<String> response, Optional<Snapshot> known) {
    var status = response.statusCode();
    if (status == 304 && known.isPresent()) return known.orElseThrow();
    if (status == 429 || (status >= 500 && status < 600)) {
      throw new FlagProviderUnavailableException(
          new IllegalStateException("Flags snapshot returned HTTP " + status));
    }
    if (status != 200) {
      throw new IllegalStateException("Flags snapshot returned HTTP " + status);
    }
    var etag =
        response
            .headers()
            .firstValue("ETag")
            .orElseThrow(() -> new IllegalStateException("Flags snapshot lacks an ETag"));
    var snapshot = new Snapshot(etag, variants(response.body()));
    last.set(Optional.of(snapshot));
    return snapshot;
  }

  private static Map<String, String> variants(String body) {
    try {
      var flags = JSON.readTree(body).get("flags");
      if (flags == null || !flags.isArray()) {
        throw new IllegalStateException("Flags snapshot lacks a flag list");
      }
      var variants = new HashMap<String, String>();
      for (var flag : flags) {
        if ("variant".equals(flag.path("type").asString(""))) {
          variants.put(flag.required("key").asString(), flag.required("value").asString());
        }
      }
      return Map.copyOf(variants);
    } catch (JacksonException e) {
      throw new IllegalStateException("Flags snapshot is not valid", e);
    }
  }

  @Override
  public void close() {
    client.shutdownNow();
  }
}
