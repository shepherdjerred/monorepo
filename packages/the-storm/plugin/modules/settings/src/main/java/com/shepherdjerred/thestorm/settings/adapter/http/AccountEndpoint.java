package com.shepherdjerred.thestorm.settings.adapter.http;

import java.net.URI;
import java.util.Base64;
import java.util.Optional;
import java.util.function.Function;

/** Storm Account deployment addresses and credentials. Credential values are never printable. */
public final class AccountEndpoint {
  private final URI publicOrigin;
  private final URI internalOrigin;
  private final byte[] loginKey;
  private final String bearer;

  public record Config(
      String publicOriginEnv,
      String internalOriginEnv,
      String loginKeyEnv,
      String internalTokenEnv) {
    public Config {
      for (var name :
          java.util.List.of(publicOriginEnv, internalOriginEnv, loginKeyEnv, internalTokenEnv)) {
        if (!name.matches("[A-Z][A-Z0-9_]+")) {
          throw new IllegalArgumentException("Invalid Storm Account environment name");
        }
      }
    }
  }

  public AccountEndpoint(URI publicOrigin, URI internalOrigin, byte[] loginKey, String bearer) {
    this.publicOrigin = publicOrigin;
    this.internalOrigin = internalOrigin;
    this.loginKey = loginKey.clone();
    this.bearer = bearer;
  }

  URI publicOrigin() {
    return publicOrigin;
  }

  public URI settingsPage() {
    return publicOrigin.resolve("/settings");
  }

  /** Where people type a code, short enough to copy from the screen. */
  public String codePage() {
    return publicOrigin.getAuthority() + "/code";
  }

  URI internalOrigin() {
    return internalOrigin;
  }

  byte[] loginKey() {
    return loginKey.clone();
  }

  String bearer() {
    return bearer;
  }

  @Override
  public String toString() {
    return "Storm Account endpoints";
  }

  public static Optional<AccountEndpoint> read(
      Config names, Function<String, Optional<String>> env) {
    var publicOrigin = env.apply(names.publicOriginEnv()).filter(value -> !value.isBlank());
    var internalOrigin = env.apply(names.internalOriginEnv()).filter(value -> !value.isBlank());
    var loginKey = env.apply(names.loginKeyEnv()).filter(value -> !value.isBlank());
    var bearer = env.apply(names.internalTokenEnv()).filter(value -> !value.isBlank());
    if (publicOrigin.isEmpty()
        && internalOrigin.isEmpty()
        && loginKey.isEmpty()
        && bearer.isEmpty()) {
      return Optional.empty();
    }
    var token = required(bearer, names.internalTokenEnv());
    if (!token.matches("\\S{32,}")) {
      throw new IllegalArgumentException("Invalid Storm Account bearer credential");
    }
    return Optional.of(
        new AccountEndpoint(
            origin(required(publicOrigin, names.publicOriginEnv()), names.publicOriginEnv()),
            origin(required(internalOrigin, names.internalOriginEnv()), names.internalOriginEnv()),
            key(required(loginKey, names.loginKeyEnv())),
            token));
  }

  private static URI origin(String value, String name) {
    try {
      var origin = URI.create(value);
      if (("https".equals(origin.getScheme()) || "http".equals(origin.getScheme()))
          && origin.getHost() != null
          && origin.getUserInfo() == null
          && origin.getRawPath().isEmpty()
          && origin.getQuery() == null
          && origin.getFragment() == null) {
        return origin;
      }
    } catch (IllegalArgumentException _) {
      // The configured value may contain credentials; report only the bootstrap name.
      throw invalidOrigin(name);
    }
    throw invalidOrigin(name);
  }

  private static IllegalArgumentException invalidOrigin(String name) {
    return new IllegalArgumentException(name + " must be a Storm Account origin");
  }

  private static byte[] key(String value) {
    if (value.matches("[A-Za-z0-9_-]{43}")) {
      return Base64.getUrlDecoder().decode(value);
    }
    throw new IllegalArgumentException("Invalid Storm Account login signing key");
  }

  private static String required(Optional<String> value, String name) {
    return value.orElseThrow(() -> new IllegalStateException("Storm Account requires " + name));
  }
}
