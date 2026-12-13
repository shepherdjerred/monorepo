package com.shepherdjerred.thestorm.core.status;

import java.util.List;

/** Main-thread names of the server's currently running seasonal events. */
@FunctionalInterface
public interface ActiveSeasons {
  List<String> names();
}
