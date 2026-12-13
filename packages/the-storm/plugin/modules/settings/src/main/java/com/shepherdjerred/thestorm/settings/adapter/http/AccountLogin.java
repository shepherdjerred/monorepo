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
  private static final String ALGORITHM = "HmacSHA256";
  private static final Base64.Encoder BASE64 = Base64.getUrlEncoder().withoutPadding();
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private final AccountEndpoint endpoint;

  public AccountLogin(AccountEndpoint endpoint) {
    this.endpoint = endpoint;
  }

  public String link(UUID player, UUID nonce, Instant issued) {
    var second = issued.getEpochSecond();
    var claims = new Claims(1, player, nonce, second, second + LIFETIME_SECONDS);
    var payload = BASE64.encodeToString(JSON.writeValueAsBytes(claims));
    return endpoint
        .publicOrigin()
        .resolve("/login?t=" + payload + "." + signature(payload))
        .toString();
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
