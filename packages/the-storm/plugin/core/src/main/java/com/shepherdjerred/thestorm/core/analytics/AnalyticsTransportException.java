package com.shepherdjerred.thestorm.core.analytics;

import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.http.HttpTimeoutException;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;
import java.util.concurrent.CompletionException;
import java.util.concurrent.TimeoutException;

/** Expected upstream HTTP transport or non-2xx failure while delivering analytics batches. */
final class AnalyticsTransportException extends RuntimeException {
  @java.io.Serial private static final long serialVersionUID = 1L;
  private final int statusCode;

  AnalyticsTransportException(int statusCode) {
    super("Analytics capture returned HTTP " + statusCode);
    this.statusCode = statusCode;
  }

  AnalyticsTransportException(String message, Throwable cause) {
    super(message, cause);
    this.statusCode = 0;
  }

  int statusCode() {
    return statusCode;
  }

  static Throwable unwrap(Throwable failure) {
    var current = failure;
    while (current instanceof CompletionException && current.getCause() != null) {
      current = current.getCause();
    }
    return current;
  }

  static boolean isExpectedUpstream(Throwable failure) {
    Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
    for (var current = unwrap(failure);
        current != null && seen.add(current);
        current = current.getCause()) {
      if (current instanceof AnalyticsTransportException
          || current instanceof HttpTimeoutException
          || current instanceof ConnectException
          || current instanceof SocketTimeoutException
          || current instanceof TimeoutException) {
        return true;
      }
    }
    return false;
  }

  static String describe(Throwable failure) {
    var cause = unwrap(failure);
    var inner =
        cause instanceof AnalyticsTransportException && cause.getCause() != null
            ? cause.getCause()
            : cause;
    var message = inner.getMessage();
    return message == null || message.isBlank()
        ? inner.getClass().getSimpleName()
        : inner.getClass().getSimpleName() + ": " + message;
  }
}
