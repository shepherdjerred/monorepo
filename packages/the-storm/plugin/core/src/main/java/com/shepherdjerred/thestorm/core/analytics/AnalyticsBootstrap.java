package com.shepherdjerred.thestorm.core.analytics;

import com.shepherdjerred.thestorm.core.flags.FlagsClient;
import java.net.URI;
import java.util.Map;

/** Capture credentials and deployment identity; collection behavior belongs to Flags. */
public record AnalyticsBootstrap(URI host, String writeToken, String stage) {
  public AnalyticsBootstrap {
    if ((!"https".equals(host.getScheme()) && !"http".equals(host.getScheme()))
        || host.getHost() == null
        || host.getUserInfo() != null
        || host.getQuery() != null
        || host.getFragment() != null
        || !"".equals(host.getPath())) {
      throw new IllegalArgumentException("Invalid analytics ingestion host");
    }
    if (!writeToken.matches("sjw_[A-Za-z0-9]+"))
      throw new IllegalArgumentException("Invalid analytics write token");
    if (!"prod".equals(stage) && !"beta".equals(stage))
      throw new IllegalArgumentException("Invalid analytics deployment stage");
  }

  public static AnalyticsBootstrap fromEnvironment(Map<String, String> environment) {
    return new AnalyticsBootstrap(
        URI.create(required(environment, "ANALYTICS_INGEST_URL")),
        required(environment, "ANALYTICS_WRITE_TOKEN"),
        FlagsClient.deploymentStage(required(environment, "FLAGS_DEPLOYMENT")));
  }

  private static String required(Map<String, String> environment, String key) {
    var value = environment.get(key);
    if (value == null || value.isBlank())
      throw new IllegalStateException("Missing bootstrap " + key);
    return value;
  }

  @Override
  public String toString() {
    return "AnalyticsBootstrap[host=" + host + ", writeToken=<redacted>, stage=" + stage + "]";
  }
}
