package com.shepherdjerred.thestorm.settings.adapter.http;

import static java.nio.charset.StandardCharsets.US_ASCII;

import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.Base64;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import tools.jackson.databind.json.JsonMapper;

/** Signs the v1 Storm Account magic-link format. */
public final class AccountLogin {

  private static final long LIFETIME_SECONDS = 600;

  /** The longest that Storm Account accepts for a link it turns into a code. */
  private static final long CODE_LIFETIME_SECONDS = 300;

  private static final String ALGORITHM = "HmacSHA256";
  private static final Base64.Encoder BASE64 = Base64.getUrlEncoder().withoutPadding();
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private final AccountEndpoint endpoint;

  public AccountLogin(AccountEndpoint endpoint) {
    this.endpoint = endpoint;
  }

  public String link(UUID player, UUID nonce, Instant issued) {
    return endpoint
        .publicOrigin()
        .resolve("/login?t=" + signed(player, nonce, issued, LIFETIME_SECONDS))
        .toString();
  }

  /** What follows {@code t=} in a link that only Storm Account sees, to trade for a code. */
  public String forCode(UUID player, UUID nonce, Instant issued) {
    return signed(player, nonce, issued, CODE_LIFETIME_SECONDS);
  }

  private String signed(UUID player, UUID nonce, Instant issued, long lifetime) {
    var second = issued.getEpochSecond();
    var claims = new Claims(1, player, nonce, second, second + lifetime);
    var payload = BASE64.encodeToString(JSON.writeValueAsBytes(claims));
    return payload + "." + signature(payload);
  }

  private String signature(String payload) {
    try {
      var mac = Mac.getInstance(ALGORITHM);
      mac.init(new SecretKeySpec(endpoint.loginKey(), ALGORITHM));
      return BASE64.encodeToString(mac.doFinal(payload.getBytes(US_ASCII)));
    } catch (GeneralSecurityException failure) {
      throw new IllegalStateException("Cannot sign a Storm Account link", failure);
    }
  }

  private record Claims(int version, UUID playerId, UUID nonce, long issuedAt, long expiresAt) {}
}
