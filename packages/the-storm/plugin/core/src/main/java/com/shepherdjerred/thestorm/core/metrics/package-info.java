/**
 * In-process counters every module can increment and the stats module exports to Prometheus. Shared
 * here so modules count without depending on the exporter.
 */
@NullMarked
package com.shepherdjerred.thestorm.core.metrics;

import org.jspecify.annotations.NullMarked;
