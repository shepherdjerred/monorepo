package com.shepherdjerred.thestorm;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import io.sentry.Sentry;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.SentryOptions;
import io.sentry.protocol.Message;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.function.Consumer;
import java.util.function.Function;
import org.apache.logging.log4j.LogManager;
import org.apache.logging.log4j.core.LogEvent;
import org.apache.logging.log4j.core.LoggerContext;
import org.apache.logging.log4j.core.appender.AbstractAppender;
import org.apache.logging.log4j.core.impl.MutableLogEvent;
import org.apache.logging.log4j.message.ParameterizedMessage;
import org.apache.logging.log4j.message.ReusableParameterizedMessage;
import org.jspecify.annotations.Nullable;

/** Reports failures from our code without changing Paper's normal logging or crash handling. */
final class StormErrors extends AbstractAppender implements AutoCloseable {
  private static final String FLAG_PROVIDER_UNAVAILABLE = "FlagProviderUnavailableException";
  private static final int MAX_TEMPLATE_LENGTH = 200;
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

  static String resolveRelease(Function<String, @Nullable String> lookup, String fallback) {
    for (var key :
        new String[] {"SENTRY_RELEASE", "THE_STORM_RELEASE", "THESTORM_RELEASE", "GIT_SHA"}) {
      var value = lookup.apply(key);
      if (value != null && !value.isBlank()) {
        return value.trim();
      }
    }
    return fallback;
  }

  static void configureOptions(SentryOptions options, String dsn, String release) {
    options.setDsn(dsn);
    options.setEnvironment("production");
    options.setRelease(release);
    options.addInAppInclude("com.shepherdjerred.");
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
  }

  static @Nullable StormErrors start(@Nullable String dsn, String release) {
    if (dsn == null || dsn.isBlank()) {
      return null;
    }
    Sentry.init(options -> configureOptions(options, dsn, release), true);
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
    if (isFlagProviderUnavailable(event)) {
      event.setFingerprints(List.of(FLAG_PROVIDER_UNAVAILABLE));
    }
    var exceptions = event.getExceptions();
    if (exceptions != null) {
      for (var exception : exceptions) {
        exception.setValue("[redacted]");
      }
    }
    return event;
  }

  private static boolean isFlagProviderUnavailable(SentryEvent event) {
    var exceptions = event.getExceptions();
    if (exceptions != null) {
      for (var exception : exceptions) {
        var type = exception.getType();
        if (FLAG_PROVIDER_UNAVAILABLE.equals(type)
            || (type != null && type.endsWith("." + FLAG_PROVIDER_UNAVAILABLE))) {
          return true;
        }
      }
    }
    Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
    for (var current = event.getThrowable();
        current != null && seen.add(current);
        current = current.getCause()) {
      if (current instanceof FlagProviderUnavailableException) {
        return true;
      }
    }
    return false;
  }

  static String safeMessageTemplate(LogEvent event) {
    var message = event.getMessage();
    if (message == null) {
      return "message";
    }
    var format = messageFormat(message);
    if (format == null
        || format.isBlank()
        || format.length() > MAX_TEMPLATE_LENGTH
        || !format.contains("{}")) {
      return "message";
    }
    var normalized = format.replace('\r', ' ').replace('\n', ' ').trim();
    return normalized.isEmpty() ? "message" : normalized;
  }

  private static @Nullable String messageFormat(org.apache.logging.log4j.message.Message message) {
    if (message instanceof ParameterizedMessage parameterized) {
      return parameterized.getFormat();
    }
    if (message instanceof ReusableParameterizedMessage reusable) {
      return reusable.getFormat();
    }
    if (message instanceof MutableLogEvent mutable) {
      return mutable.getFormat();
    }
    return null;
  }

  static SentryEvent buildLogEvent(LogEvent event) {
    var sentryEvent = new SentryEvent();
    sentryEvent.setLevel(SentryLevel.ERROR);
    var message = new Message();
    message.setMessage("The Storm logged an error without an exception");
    sentryEvent.setMessage(message);

    var rawLogger = event.getLoggerName();
    var loggerName = rawLogger == null || rawLogger.isBlank() ? "unknown" : rawLogger;
    var template = safeMessageTemplate(event);
    sentryEvent.setTag("logger", loggerName);
    sentryEvent.setTag("template", template);
    var source = event.getSource();
    if (source != null) {
      var sourceClass = source.getClassName();
      if (sourceClass != null && !sourceClass.isBlank()) {
        sentryEvent.setTag("sourceClass", sourceClass);
      }
      if (source.getLineNumber() > 0) {
        sentryEvent.setTag("sourceLine", Integer.toString(source.getLineNumber()));
      }
    }
    sentryEvent.setFingerprints(List.of(loggerName, template));
    return sentryEvent;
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
      } else {
        var loggerName = event.getLoggerName();
        if (loggerName != null
            && (loggerName.contains("TheStorm") || loggerName.contains("MCBridge"))) {
          // Log messages can contain player data. Send only bounded non-PII metadata.
          Sentry.captureEvent(buildLogEvent(event));
        }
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
