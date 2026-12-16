package com.shepherdjerred.thestorm.sndbots.app.map;

import java.util.Set;

/** Read-only, main-thread navigation cache inventory, without handing out graph references. */
public interface NavLoading {
  Set<String> decoded();
}
