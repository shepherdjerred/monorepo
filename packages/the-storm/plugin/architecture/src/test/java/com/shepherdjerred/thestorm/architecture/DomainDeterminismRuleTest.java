package com.shepherdjerred.thestorm.architecture;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.shepherdjerred.thestorm.architecture.domain.DomainDeterminismFixtures;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import org.junit.jupiter.api.Test;

final class DomainDeterminismRuleTest {

  @Test
  void rejectsNondeterministicDomainCalls() {
    var importer = new ClassFileImporter();
    for (var bad :
        new Class<?>[] {
          DomainDeterminismFixtures.UsesCurrentTimeMillis.class,
          DomainDeterminismFixtures.UsesNanoTime.class,
          DomainDeterminismFixtures.UsesUnseededRandom.class,
          DomainDeterminismFixtures.UsesMathRandom.class,
          DomainDeterminismFixtures.UsesThreadLocalRandom.class,
          DomainDeterminismFixtures.UsesRandomUuid.class
        }) {
      assertThrows(
          AssertionError.class,
          () -> ArchitectureTest.DOMAIN_IS_DETERMINISTIC.check(importer.importClasses(bad)),
          () -> "expected DOMAIN_IS_DETERMINISTIC to reject " + bad.getSimpleName());
    }
  }

  @Test
  void allowsInjectedClockAndSeededRandom() {
    var classes =
        new ClassFileImporter().importClasses(DomainDeterminismFixtures.DeterministicDomain.class);
    assertDoesNotThrow(() -> ArchitectureTest.DOMAIN_IS_DETERMINISTIC.check(classes));
  }
}
