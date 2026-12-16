package com.shepherdjerred.thestorm;

import io.sentry.Sentry;
import io.sentry.SentryEvent;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.function.Consumer;
import java.util.function.Function;
import org.apache.logging.log4j.LogManager;
import org.apache.logging.log4j.core.LogEvent;
import org.apache.logging.log4j.core.LoggerContext;
import org.apache.logging.log4j.core.appender.AbstractAppender;
import org.jspecify.annotations.Nullable;

/** Reports failures from our code without changing Paper's normal logging or crash handling. */
final class StormErrors extends AbstractAppender implements AutoCloseable {
  private final Set<Throwable> reported = Collections.newSetFromMap(new WeakHashMap<>());
  private final Thread.@Nullable UncaughtExceptionHandler previous;
  private final Thread.UncaughtExceptionHandler handler;
  private final LoggerContext context;

  private StormErrors(LoggerContext context) {
    super("TheStormErrors", null, null, true, null);
    this.context = context;
    previous = Thread.getDefaultUncaughtExceptionHandler();
    handler = (thread, error) -> forwardUncaught(thread, error, previous, this::capture);
  }

  static void forwardUncaught(
      Thread thread,
      Throwable error,
      Thread.@Nullable UncaughtExceptionHandler previous,
      Consumer<Throwable> report) {
    try {
      report.accept(error);
    } catch (RuntimeException | LinkageError reportingFailure) {
      System.err.println("Error reporting failed while handling an uncaught exception");
    }
    if (previous != null) {
      previous.uncaughtException(thread, error);
    } else {
      printUncaught(thread, error);
    }
  }

  static @Nullable String resolveDsn(Function<String, @Nullable String> lookup) {
    for (var key : new String[] {"ERRORS_DSN", "THESTORM_ERRORS_DSN"}) {
      var value = lookup.apply(key);
      if (value != null && !value.isBlank()) {
        return value.trim();
      }
    }
    return null;
  }

  static @Nullable StormErrors start(@Nullable String dsn, String release) {
    if (dsn == null || dsn.isBlank()) {
      return null;
    }
    Sentry.init(
        options -> {
          options.setDsn(dsn);
          options.setEnvironment("production");
          options.setRelease(release);
          options.getDataCollection().setUserInfo(false);
          options.getDataCollection().setDatabaseQueryData(false);
          options.getDataCollection().setFilePaths(false);
          options.setAttachServerName(false);
          options.setMaxBreadcrumbs(0);
          options.setEnableAutoSessionTracking(false);
          options.setEnableShutdownHook(false);
          options.setEnableUncaughtExceptionHandler(false);
          options.setEnableExternalConfiguration(false);
          options.setBeforeSend((event, hint) -> sanitize(event));
        },
        true);
    var context = (LoggerContext) LogManager.getContext(false);
    var appender = new StormErrors(context);
    appender.start();
    context.getConfiguration().getRootLogger().addAppender(appender, null, null);
    context.updateLoggers();
    Thread.setDefaultUncaughtExceptionHandler(appender.handler);
    return appender;
  }

  static SentryEvent sanitize(SentryEvent event) {
    event.setUser(null);
    event.setRequest(null);
    event.setBreadcrumbs(null);
    event.setExtras(null);
    var exceptions = event.getExceptions();
    if (exceptions != null) {
      for (var exception : exceptions) {
        exception.setValue("[redacted]");
      }
    }
    return event;
  }

  static void printUncaught(Thread thread, Throwable error) {
    if (!error.getClass().getName().equals("java.lang.ThreadDeath")) {
      System.err.print("Exception in thread \"" + thread.getName() + "\" ");
      error.printStackTrace(System.err);
    }
  }

  @Override
  public void append(LogEvent event) {
    if (event.getLevel().isMoreSpecificThan(org.apache.logging.log4j.Level.ERROR)) {
      var error = event.getThrown();
      if (error != null) {
        if (belongsToStorm(error)) {
          capture(error);
        }
      } else if (event.getLoggerName().contains("TheStorm")
          || event.getLoggerName().contains("MCBridge")) {
        // Log messages can contain player data. Do not send their contents.
        Sentry.captureMessage(
            "The Storm logged an error without an exception", io.sentry.SentryLevel.ERROR);
      }
    }
  }

  private void capture(Throwable error) {
    synchronized (reported) {
      if (!reported.add(error)) {
        return;
      }
    }
    Sentry.captureException(error);
  }

  static boolean belongsToStorm(Throwable error) {
    Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
    for (var current = error; current != null && seen.add(current); current = current.getCause()) {
      for (var frame : current.getStackTrace()) {
        if (frame.getClassName().startsWith("com.shepherdjerred.thestorm.")
            || frame.getClassName().startsWith("com.shepherdjerred.mcbridge.")) {
          return true;
        }
      }
    }
    return false;
  }

  @Override
  public void close() {
    if (handler.equals(Thread.getDefaultUncaughtExceptionHandler())) {
      Thread.setDefaultUncaughtExceptionHandler(previous);
    }
    context.getConfiguration().getRootLogger().removeAppender(getName());
    context.updateLoggers();
    stop();
    // SDK shutdown drains its queue on a worker, never on Paper's main thread.
    Thread.ofPlatform().name("the-storm-errors-shutdown").start(Sentry::close);
  }
}
