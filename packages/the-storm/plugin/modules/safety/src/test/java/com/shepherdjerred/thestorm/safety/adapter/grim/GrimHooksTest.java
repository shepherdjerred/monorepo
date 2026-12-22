package com.shepherdjerred.thestorm.safety.adapter.grim;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import java.io.IOException;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CompletionException;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;

final class GrimHooksTest {

  private record Call(String level, List<Object> args) {}

  private static Logger capture(List<Call> calls) {
    return (Logger)
        Proxy.newProxyInstance(
            Logger.class.getClassLoader(),
            new Class<?>[] {Logger.class},
            (proxy, method, args) -> {
              if ("warn".equals(method.getName()) || "error".equals(method.getName())) {
                calls.add(
                    new Call(method.getName(), args == null ? List.of() : Arrays.asList(args)));
              }
              return method.getReturnType() == boolean.class ? true : null;
            });
  }

  @Test
  void logsWarnAndDisablesCorrectionsWhenFlagProviderIsUnavailable() {
    var calls = new ArrayList<Call>();
    var failure =
        new CompletionException(new FlagProviderUnavailableException(new IOException("timed out")));

    assertThat(GrimHooks.resolveCorrections(capture(calls), null, failure)).isFalse();
    assertThat(calls).hasSize(1);
    assertThat(calls.getFirst().level()).isEqualTo("warn");
    assertThat(String.valueOf(calls.getFirst().args().get(1))).contains("IOException: timed out");
  }

  @Test
  void logsErrorWhenFlagEvaluationFailsWithContractBug() {
    var calls = new ArrayList<Call>();
    var cause = new IllegalStateException("invalid flag schema");
    var failure = new CompletionException(cause);

    assertThat(GrimHooks.resolveCorrections(capture(calls), null, failure)).isFalse();
    assertThat(calls).hasSize(1);
    assertThat(calls.getFirst().level()).isEqualTo("error");
    assertThat(calls.getFirst().args().get(2)).isSameAs(cause);
  }

  @Test
  void returnsEvaluatedBooleanWithoutLoggingOnSuccess() {
    var calls = new ArrayList<Call>();
    assertThat(GrimHooks.resolveCorrections(capture(calls), true, null)).isTrue();
    assertThat(GrimHooks.resolveCorrections(capture(calls), false, null)).isFalse();
    assertThat(calls).isEmpty();
  }
}
