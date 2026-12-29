package com.shepherdjerred.thestorm.economy.app;

import com.shepherdjerred.thestorm.core.result.Result;
import org.jooq.DSLContext;

/** Used only inside a database writer transaction with the purchaser's own durable change. */
@FunctionalInterface
public interface TransactionalPayments {
  Result<Receipt, EconomyError> transferOnce(DSLContext transaction, KeyedTransfer transfer);
}
