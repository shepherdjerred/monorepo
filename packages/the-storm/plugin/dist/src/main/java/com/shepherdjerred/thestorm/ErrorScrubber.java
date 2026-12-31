package com.shepherdjerred.thestorm;

import static java.util.stream.Collectors.toUnmodifiableMap;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.MatchResult;
import java.util.regex.Pattern;

/**
 * Removes credentials from error reports and keeps everything else. The policy is that of {@code
 * packages/errors-config/src/scrub.ts}, and {@code
 * packages/errors-config/contracts/scrub-cases.json} holds the cases that every language's copy
 * must pass.
 */
final class ErrorScrubber {
  static final String REDACTED = "[REDACTED]";
  private static final int MAX_TEXT_LENGTH = 8192;
  private static final int MAX_DEPTH = 8;
  private static final Set<String> SECRET_PARAMETERS = Set.of("sig", "key", "code", "t");

  private static final Pattern SECRET_KEY =
      ignoringCase(
          "(?:^|[_-])(?:authorization|cookies?|dsn)\\z"
              + "|(?:(?:api|access|private|secret)[_-]?key|secret|password|passwd|token"
              + "|credentials?|signature)\\z");

  private static final Pattern ASSIGNED_NAME =
      Pattern.compile("(?<![\\w-])([\\w-]+)((?:\\\\*[\"'])?)([ \\t]{0,8}[:=][ \\t]{0,8})");
  private static final Pattern OPENING_QUOTE = Pattern.compile("\\\\*[\"']");
  private static final Pattern QUERY_VALUE = Pattern.compile("[^\\s\"'&#]+");

  /** An object or list is looked inside instead, and these words say nothing. */
  private static final Pattern PLAIN_VALUE =
      Pattern.compile("(?!(?:null|undefined|true|false)\\b)[^\\s\"',}{\\[\\]\\\\][^\\s\"',}]*");

  private static final List<Rule> RULES =
      List.of(
          new Rule(
              Pattern.compile(
                  "-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?"
                      + "(?:-----END [A-Z ]*PRIVATE KEY-----|\\z)"),
              REDACTED),
          new Rule(
              ignoringCase(
                  "(?:https?://)?(?:canary\\.|ptb\\.)?discord(?:app)?\\.com/api/webhooks/"
                      + "\\d+/[\\w-]+"),
              REDACTED),
          new Rule(
              Pattern.compile("\\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-)[\\w-]{10,}"),
              REDACTED),
          new Rule(Pattern.compile("\\bsk-[\\w-]{16,}"), REDACTED),
          new Rule(Pattern.compile("\\bAKIA[0-9A-Z]{16}\\b"), REDACTED),
          new Rule(Pattern.compile("\\beyJ[\\w-]{8,}\\.[\\w-]{8,}\\.[\\w-]+"), REDACTED),
          // A known scheme has one credential; any other value runs to the end of the line.
          new Rule(
              ignoringCase(
                  "\\b((?:proxy-)?authorization(?:\\\\*[\"'])?\\s*[:=]\\s*(?:\\\\*[\"'])?)"
                      + "(?:((?:bearer|basic|token)\\s+)[^\\s\"',}\\\\]+|[^\\n\\r\"',}\\\\]+)"),
              "$1$2" + REDACTED),
          new Rule(ignoringCase("\\b((?:set-)?cookie[\"']?:)[^\\n\\r]+"), "$1 " + REDACTED),
          new Rule(Pattern.compile("\\bBearer [\\w.+/=-]+"), "Bearer " + REDACTED),
          // user:password@host
          new Rule(Pattern.compile("://[^\\s/@\"'?#]+@"), "://" + REDACTED + "@"));

  private record Rule(Pattern secret, String replacement) {}

  private ErrorScrubber() {}

  private static Pattern ignoringCase(String pattern) {
    return Pattern.compile(pattern, Pattern.CASE_INSENSITIVE);
  }

  /** Whether a field with this name holds a credential. */
  static boolean isSecretKey(String key) {
    return SECRET_KEY.matcher(key).find();
  }

  /** Removes credentials from free text and cuts it to 8 KiB. */
  static String scrubText(String text) {
    var scrubbed = truncate(text);
    for (var rule : RULES) {
      scrubbed = rule.secret().matcher(scrubbed).replaceAll(rule.replacement());
    }
    return scrubAssignments(scrubbed);
  }

  /** Copies fields with credentials removed by name and by content. */
  static Map<String, Object> scrubFields(Map<String, Object> fields) {
    return scrubFields(fields, 0);
  }

  private static Map<String, Object> scrubFields(Map<?, ?> fields, int depth) {
    return fields.entrySet().stream()
        .filter(field -> field.getValue() != null)
        .collect(
            toUnmodifiableMap(
                field -> String.valueOf(field.getKey()),
                field ->
                    isSecretKey(String.valueOf(field.getKey()))
                        ? REDACTED
                        : scrubValue(field.getValue(), depth + 1),
                (first, second) -> second));
  }

  private static Object scrubValue(Object value, int depth) {
    return switch (value) {
      case Number number -> number;
      case Boolean flag -> flag;
      case Map<?, ?> fields when depth < MAX_DEPTH -> scrubFields(fields, depth);
      case List<?> items when depth < MAX_DEPTH ->
          items.stream().map(item -> item == null ? "null" : scrubValue(item, depth + 1)).toList();
      case Map<?, ?> _ -> "[truncated]";
      case List<?> _ -> "[truncated]";
      default -> scrubText(value.toString());
    };
  }

  private static String truncate(String text) {
    if (text.length() <= MAX_TEXT_LENGTH) {
      return text;
    }
    var end =
        Character.isLowSurrogate(text.charAt(MAX_TEXT_LENGTH))
            ? MAX_TEXT_LENGTH - 1
            : MAX_TEXT_LENGTH;
    return text.substring(0, end) + "… [truncated]";
  }

  /**
   * {@code name=value}, {@code name: "value"}, {@code "name":"value"} and {@code ?name=value}. A
   * plain name is passed over without its value, because the value can hold another assignment:
   * {@code error: PASSWORD=x}.
   */
  static String scrubAssignments(String text) {
    var scrubbed = new StringBuilder(text.length());
    var copied = 0;
    var names = ASSIGNED_NAME.matcher(text);
    var from = 0;
    while (names.find(from)) {
      var start = names.end();
      var quote = matchAt(OPENING_QUOTE, text, start);
      var end = secretEnd(text, names, quote);
      if (end > start) {
        scrubbed.append(text, copied, start).append(quote).append(REDACTED).append(quote);
        copied = end;
      }
      from = Math.max(start, end);
    }
    return scrubbed.append(text, copied, text.length()).toString();
  }

  private static String matchAt(Pattern pattern, String text, int start) {
    var matcher = pattern.matcher(text).region(start, text.length());
    return matcher.lookingAt() ? matcher.group() : "";
  }

  /** Where the secret after a name ends, or the start when there is none. */
  private static int secretEnd(String text, MatchResult assignment, String quote) {
    var start = assignment.end();
    var name = assignment.group(1).toLowerCase(Locale.ROOT);
    var isParameter =
        assignment.start() > 0 && "?&".indexOf(text.charAt(assignment.start() - 1)) >= 0;
    if (!isSecretName(name, isParameter)) {
      return start;
    }
    if (!quote.isEmpty()) {
      return endOfQuoted(text, start + quote.length(), quote);
    }
    // "Unexpected token: x" is a parser talking.
    if ("token".equals(name)
        && assignment.group(2).isEmpty()
        && assignment.group(3).contains(":")) {
      return start;
    }
    return start + matchAt(isParameter ? QUERY_VALUE : PLAIN_VALUE, text, start).length();
  }

  private static boolean isSecretName(String name, boolean isParameter) {
    // The header rule has done authorization.
    return !name.endsWith("authorization")
        && (isSecretKey(name) || (isParameter && SECRET_PARAMETERS.contains(name)));
  }

  /** Where a quoted value ends, or the end of its line when it was cut off. */
  private static int endOfQuoted(String text, int start, String quote) {
    for (var end = text.indexOf(quote, start); end >= 0; end = text.indexOf(quote, end + 1)) {
      var slashes = 0;
      while (end - slashes > start && text.charAt(end - slashes - 1) == '\\') {
        slashes++;
      }
      if (slashes % 2 == 0) {
        return end + quote.length();
      }
    }
    var line = text.indexOf('\n', start);
    return line < 0 ? text.length() : line;
  }
}
