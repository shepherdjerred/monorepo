package com.shepherdjerred.thestorm.core.config;

import static java.util.stream.Collectors.joining;

import com.shepherdjerred.thestorm.core.result.Result;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;
import tools.jackson.core.JacksonException;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DatabindException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.dataformat.yaml.YAMLMapper;

/**
 * Parses YAML into records, rejecting anything that does not match exactly.
 *
 * <p>Unknown keys, missing constructor properties, nulls and trailing content all fail. Records
 * enforce their own invariants in compact constructors; a thrown {@link IllegalArgumentException}
 * becomes a {@link Problem} at the offending path. The caller receives either a fully valid value
 * or every problem found, never a partial result.
 *
 * <p>Modules whose pure {@code domain} records form sealed hierarchies describe the YAML shape of
 * those hierarchies with Jackson mix-ins from an adapter package, so the domain itself never
 * depends on Jackson.
 */
public final class StrictYaml {

  private static final YAMLMapper YAML =
      YAMLMapper.builder()
          .disable(DeserializationFeature.ACCEPT_FLOAT_AS_INT)
          .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
          .enable(
              DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES,
              DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES,
              DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES,
              DeserializationFeature.FAIL_ON_NULL_CREATOR_PROPERTIES,
              DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
          .build();

  private static final JsonMapper JSON =
      JsonMapper.builder()
          .disable(DeserializationFeature.ACCEPT_FLOAT_AS_INT)
          .enable(
              DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES,
              DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES,
              DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES,
              DeserializationFeature.FAIL_ON_NULL_CREATOR_PROPERTIES,
              DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
          .build();

  private StrictYaml() {}

  /** Parses a YAML document into {@code type}. */
  public static <T> Result<T, List<Problem>> parse(String source, String yaml, Class<T> type) {
    try {
      return Result.ok(YAML.readValue(yaml, type));
    } catch (JacksonException e) {
      return Result.err(List.of(toProblem(source, e)));
    }
  }

  /**
   * Parses a YAML document into {@code type}, applying {@code mixIns} (target type to the mix-in
   * carrying its Jackson annotations) on top of the same strict settings.
   */
  public static <T> Result<T, List<Problem>> parse(
      String source, String yaml, Class<T> type, Map<Class<?>, Class<?>> mixIns) {
    if (mixIns.isEmpty()) {
      return parse(source, yaml, type);
    }
    var mapper = YAML.rebuild();
    mixIns.forEach(mapper::addMixIn);
    try {
      return Result.ok(mapper.build().readValue(yaml, type));
    } catch (JacksonException e) {
      return Result.err(List.of(toProblem(source, e)));
    }
  }

  /** Parses a JSON document into {@code type} with the same strictness. */
  public static <T> Result<T, List<Problem>> parseJson(String source, String json, Class<T> type) {
    try {
      return Result.ok(JSON.readValue(json, type));
    } catch (JacksonException e) {
      return Result.err(List.of(toProblem(source, e)));
    }
  }

  /**
   * Part of a document already parsed into plain maps, lists and scalars, for example the value of
   * a {@code Map<String, Object>} record component.
   *
   * @param source the document
   * @param path where {@code tree} sits in the document; every problem's path starts with it
   * @param tree the part's plain value, or null when the document left it empty
   */
  public record Part(String source, String path, @Nullable Object tree) {}

  /**
   * Converts {@code part} into {@code type} with the same strictness as {@link #parse}. Use it when
   * a key decides its value's type: parse the document with that part left as plain values, then
   * convert each part to the type its key names.
   *
   * @param type the record to build; for a generic record, its raw class
   * @param typeArguments {@code type}'s type arguments, for a generic record such as {@code
   *     Entry<Settings>}; the caller names the parameterized result, as in {@code
   *     StrictYaml.<Entry<Settings>>convert(part, Entry.class, Settings.class)}
   */
  public static <T> Result<T, List<Problem>> convert(
      Part part, Class<? super T> type, Class<?>... typeArguments) {
    var tree = part.tree();
    if (tree == null) {
      return Result.err(List.of(new Problem(part.source(), part.path(), "missing value")));
    }
    var target =
        typeArguments.length == 0
            ? YAML.constructType(type)
            : YAML.getTypeFactory().constructParametricType(type, typeArguments);
    try {
      T value = YAML.convertValue(tree, target);
      return Result.ok(value);
    } catch (JacksonException e) {
      return Result.err(List.of(toProblem(part.source(), part.path(), e)));
    }
  }

  private static Problem toProblem(String source, JacksonException exception) {
    return toProblem(source, "", exception);
  }

  private static Problem toProblem(String source, String prefix, JacksonException exception) {
    var path =
        exception instanceof DatabindException databind
            ? databind.getPath().stream().map(StrictYaml::describe).collect(joining("."))
            : "";
    var full = prefix.isEmpty() || path.isEmpty() ? prefix + path : prefix + "." + path;
    return new Problem(source, full.replace(".[", "["), rootMessage(exception));
  }

  private static String describe(JacksonException.Reference reference) {
    var name = reference.getPropertyName();
    return name != null ? name : "[" + reference.getIndex() + "]";
  }

  private static String rootMessage(Throwable throwable) {
    // Throwable#getCause returns null rather than itself, so this terminates.
    Throwable current = throwable;
    for (var cause = current.getCause(); cause != null; cause = cause.getCause()) {
      current = cause;
    }
    if (current instanceof JacksonException jackson) {
      return jackson.getOriginalMessage();
    }
    var message = current.getMessage();
    return message != null ? message : current.getClass().getSimpleName();
  }
}
