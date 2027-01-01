package com.shepherdjerred.thestorm.architecture;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.shepherdjerred.thestorm.architecture.domain.StandardStreamsFixtures;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import org.junit.jupiter.api.Test;

final class StandardStreamsRuleTest {

  @Test
  void rejectsStandardStreamAccessInDomain() {
    var importer = new ClassFileImporter();
    for (var bad :
        new Class<?>[] {
          StandardStreamsFixtures.WritesStdout.class, StandardStreamsFixtures.WritesStderr.class
        }) {
      assertThrows(
          AssertionError.class,
          () ->
              ArchitectureTest.NO_STANDARD_STREAMS_IN_DOMAIN_OR_APP.check(
                  importer.importClasses(bad)),
          () -> "expected NO_STANDARD_STREAMS_IN_DOMAIN_OR_APP to reject " + bad.getSimpleName());
    }
  }

  @Test
  void allowsPureDomainFormatting() {
    var classes = new ClassFileImporter().importClasses(StandardStreamsFixtures.PureDomain.class);
    assertDoesNotThrow(() -> ArchitectureTest.NO_STANDARD_STREAMS_IN_DOMAIN_OR_APP.check(classes));
  }
}
