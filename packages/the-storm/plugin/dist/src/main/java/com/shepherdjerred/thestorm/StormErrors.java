package com.shepherdjerred.thestorm;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import io.sentry.Sentry;
import io.sentry.SentryEvent;
import io.sentry.SentryLevel;
import io.sentry.SentryOptions;
import io.sentry.protocol.Message;
import io.sentry.protocol.SentryException;
import io.sentry.protocol.SentryStackFrame;
import io.sentry.protocol.User;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HexFormat;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Stream;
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
  private static final List<String> OWN_PACKAGES =
      List.of("com.shepherdjerred.thestorm.", "com.shepherdjerred.mcbridge.");
  private static final Pattern LAMBDA = Pattern.compile("^lambda\\$(.+)\\$\\d+$");

  // Paper's watchdog logs a frozen main thread as plain lines through the server's own logger.
  private static final String WATCHDOG_LOGGER = "Minecraft";
  private static final String WATCHDOG_THREAD = "Paper Watchdog Thread";
  private static final List<String> WATCHDOG_WARNINGS =
      List.of("The server has not responded for", "The server has stopped responding!");

  /** The watchdog repeats its warning every five seconds for as long as one freeze lasts. */
  private static final long SAME_FREEZE_MILLIS = 15_000;

  private final Set<Throwable> reported = Collections.newSetFromMap(new WeakHashMap<>());
  private final Thread.@Nullable UncaughtExceptionHandler previous;
  private final Thread.UncaughtExceptionHandler handler;
  private final LoggerContext context;
  private final Thread mainThread;
  private final Consumer<SentryEvent> sink;
  private long lastFreezeWarning = Long.MIN_VALUE;

  StormErrors(LoggerContext context, Thread mainThread, Consumer<SentryEvent> sink) {
    super("TheStormErrors", null, null, true, null);
    this.context = context;
    this.mainThread = mainThread;
    this.sink = sink;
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

  /**
   * The plugin's version never changes, so the jar's content tells releases apart. Unlike a commit,
   * it stays the same when a build changes nothing in the plugin.
   */
  static String contentRelease(String version, Path jar) {
    try (var input = Files.newInputStream(jar)) {
      var digest = MessageDigest.getInstance("SHA-256");
      var buffer = new byte[64 * 1024];
      for (var read = input.read(buffer); read >= 0; read = input.read(buffer)) {
        digest.update(buffer, 0, read);
      }
      return version + "+" + HexFormat.of().formatHex(digest.digest()).substring(0, 12);
    } catch (IOException e) {
      throw new UncheckedIOException("Could not read the plugin jar", e);
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException("Every JVM has SHA-256", e);
    }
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

  /** Starts reporting; call from the server's main thread, whose stack explains a freeze. */
  static @Nullable StormErrors start(@Nullable String dsn, String release) {
    if (dsn == null || dsn.isBlank()) {
      return null;
    }
    Sentry.init(options -> configureOptions(options, dsn, release), true);
    var context = (LoggerContext) LogManager.getContext(false);
    var appender = new StormErrors(context, Thread.currentThread(), Sentry::captureEvent);
    appender.start();
    context.getConfiguration().getRootLogger().addAppender(appender, null, null);
    context.updateLoggers();
    Thread.setDefaultUncaughtExceptionHandler(appender.handler);
    return appender;
  }

  /** Keeps what explains the failure and removes credentials; see {@link ErrorScrubber}. */
  static SentryEvent sanitize(SentryEvent event) {
    event.setUser(onlyId(event.getUser()));
    event.setRequest(null);
    event.setBreadcrumbs(null);
    var extras = event.getExtras();
    if (extras != null) {
      event.setExtras(ErrorScrubber.scrubFields(extras));
    }
    scrubMessage(event.getMessage());
    var exceptions = event.getExceptions();
    if (exceptions != null) {
      var location = codeLocation(exceptions);
      if (!location.isEmpty()) {
        event.setTag("location", String.join(", from ", location));
      }
      group(event, exceptions, location);
      for (var exception : exceptions) {
        var value = exception.getValue();
        if (value != null) {
          exception.setValue(ErrorScrubber.scrubText(value));
        }
      }
    }
    if (isFlagProviderUnavailable(event)) {
      event.setFingerprints(List.of(FLAG_PROVIDER_UNAVAILABLE));
    }
    scrubTags(event);
    return event;
  }

  /** The default groups by every frame, so one bug reached two ways became two issues. */
  private static void group(
      SentryEvent event, List<SentryException> exceptions, List<String> location) {
    if (location.isEmpty() || !isUngrouped(event)) {
      return;
    }
    var fingerprint = new ArrayList<String>();
    fingerprint.add(Objects.requireNonNullElse(exceptions.getFirst().getType(), "Unknown"));
    fingerprint.addAll(location);
    event.setFingerprints(fingerprint);
  }

  private static @Nullable User onlyId(@Nullable User user) {
    if (user == null || user.getId() == null) {
      return null;
    }
    var kept = new User();
    kept.setId(user.getId());
    return kept;
  }

  private static void scrubMessage(@Nullable Message message) {
    if (message == null) {
      return;
    }
    message.setParams(null);
    var template = message.getMessage();
    if (template != null) {
      message.setMessage(ErrorScrubber.scrubText(template));
    }
    var formatted = message.getFormatted();
    if (formatted != null) {
      message.setFormatted(ErrorScrubber.scrubText(formatted));
    }
  }

  private static void scrubTags(SentryEvent event) {
    var tags = event.getTags();
    if (tags == null) {
      return;
    }
    for (var tag : Map.copyOf(tags).entrySet()) {
      event.setTag(
          tag.getKey(),
          ErrorScrubber.isSecretKey(tag.getKey())
              ? ErrorScrubber.REDACTED
              : ErrorScrubber.scrubText(tag.getValue()));
    }
  }

  private static boolean isUngrouped(SentryEvent event) {
    var fingerprints = event.getFingerprints();
    return fingerprints == null || fingerprints.isEmpty();
  }

  /**
   * Our innermost frame and its nearest caller in another of our classes, from the deepest cause
   * that has any. The caller keeps a shared check from merging the bugs of everything that uses it.
   */
  private static List<String> codeLocation(List<SentryException> causesFirst) {
    for (var exception : causesFirst) {
      var stack = exception.getStacktrace();
      var frames = stack == null ? null : stack.getFrames();
      if (frames == null) {
        continue;
      }
      var own = frames.reversed().stream().filter(frame -> isOwnClass(frame.getModule())).toList();
      if (own.isEmpty()) {
        continue;
      }
      var innermost = own.getFirst();
      return Stream.concat(
              Stream.of(innermost),
              own.stream()
                  .filter(frame -> !Objects.equals(frame.getModule(), innermost.getModule()))
                  .limit(1))
          .map(StormErrors::describe)
          .toList();
    }
    return List.of();
  }

  private static String describe(SentryStackFrame frame) {
    var module = Objects.requireNonNullElse(frame.getModule(), "unknown");
    var function = Objects.requireNonNullElse(frame.getFunction(), "unknown");
    return module.substring(module.lastIndexOf('.') + 1)
        + "."
        + LAMBDA.matcher(function).replaceFirst("$1");
  }

  private static boolean isOwnClass(@Nullable String className) {
    return className != null && OWN_PACKAGES.stream().anyMatch(className::startsWith);
  }

  private static boolean isOwnLogger(@Nullable String loggerName) {
    return loggerName != null
        && (loggerName.contains("TheStorm")
            || loggerName.contains("MCBridge")
            || isOwnClass(loggerName));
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

  /** What a log line says before its values are filled in, which groups its repeats. */
  static String messageTemplate(LogEvent event) {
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
    describeLog(sentryEvent, event);
    sentryEvent.setFingerprints(List.of(loggerName(event), messageTemplate(event)));
    return sentryEvent;
  }

  private static String loggerName(LogEvent event) {
    var name = event.getLoggerName();
    return name == null || name.isBlank() ? "unknown" : name;
  }

  /** Adds what we logged and where, which an exception alone does not say. */
  private static void describeLog(SentryEvent sentryEvent, LogEvent event) {
    var template = messageTemplate(event);
    var logged = event.getMessage();
    var message = new Message();
    message.setMessage(template);
    message.setFormatted(logged == null ? template : logged.getFormattedMessage());
    sentryEvent.setMessage(message);
    sentryEvent.setTag("logger", loggerName(event));
    sentryEvent.setTag("template", template);
    var source = event.getSource();
    if (source == null) {
      return;
    }
    var sourceClass = source.getClassName();
    if (sourceClass != null && !sourceClass.isBlank()) {
      sentryEvent.setTag("sourceClass", sourceClass);
    }
    if (source.getLineNumber() > 0) {
      sentryEvent.setTag("sourceLine", Integer.toString(source.getLineNumber()));
    }
  }

  static void printUncaught(Thread thread, Throwable error) {
    if (!error.getClass().getName().equals("java.lang.ThreadDeath")) {
      System.err.print("Exception in thread \"" + thread.getName() + "\" ");
      error.printStackTrace(System.err);
    }
  }

  @Override
  public void append(LogEvent event) {
    if (!event.getLevel().isMoreSpecificThan(org.apache.logging.log4j.Level.ERROR)) {
      return;
    }
    var error = event.getThrown();
    if (error != null) {
      if (belongsToStorm(error)) {
        capture(error, List.of(), event);
      } else if (isOwnLogger(event.getLoggerName())) {
        // An async client's failure has none of our frames, so group it by what we logged.
        capture(
            error,
            List.of(
                error.getClass().getSimpleName(), event.getLoggerName(), messageTemplate(event)),
            event);
      }
    } else if (isFreezeWarning(event)) {
      captureFreeze(event.getTimeMillis());
    } else if (isOwnLogger(event.getLoggerName())) {
      sink.accept(buildLogEvent(event));
    }
  }

  private static boolean isFreezeWarning(LogEvent event) {
    var message = event.getMessage();
    if (message == null
        || !WATCHDOG_LOGGER.equals(event.getLoggerName())
        || !WATCHDOG_THREAD.equals(event.getThreadName())) {
      return false;
    }
    var text = message.getFormattedMessage();
    return WATCHDOG_WARNINGS.stream().anyMatch(text::startsWith);
  }

  /** The watchdog logs on its own thread while the main thread is still stuck where it froze. */
  private void captureFreeze(long now) {
    synchronized (reported) {
      var continues =
          lastFreezeWarning != Long.MIN_VALUE && now - lastFreezeWarning < SAME_FREEZE_MILLIS;
      lastFreezeWarning = now;
      if (continues) {
        return;
      }
    }
    var stall = new MainThreadStall(mainThread.getStackTrace());
    if (belongsToStorm(stall)) {
      capture(stall);
    } else {
      capture(stall, List.of("MainThreadStall", "external"), null);
    }
  }

  private void capture(Throwable error) {
    capture(error, List.of(), null);
  }

  private void capture(Throwable error, List<String> fingerprint, @Nullable LogEvent logged) {
    synchronized (reported) {
      if (!reported.add(error)) {
        return;
      }
    }
    var event = new SentryEvent(error);
    if (!fingerprint.isEmpty()) {
      event.setFingerprints(fingerprint);
    }
    if (logged != null) {
      describeLog(event, logged);
    }
    sink.accept(event);
  }

  static boolean belongsToStorm(Throwable error) {
    Set<Throwable> seen = Collections.newSetFromMap(new IdentityHashMap<>());
    for (var current = error; current != null && seen.add(current); current = current.getCause()) {
      for (var frame : current.getStackTrace()) {
        if (isOwnClass(frame.getClassName())) {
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
