SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TYPE "AccountStatus" AS ENUM ('active', 'closed', 'excluded');
CREATE TYPE "FlowType" AS ENUM (
    'income',
    'equity_sale',
    'spending',
    'debt_payment',
    'investment',
    'transfer'
);

-- status replaces is_archived, which stays until every running copy reads
-- status. An archived account keeps its history, so it becomes closed;
-- exclusions are made per account by an operator.
ALTER TABLE "accounts"
ADD COLUMN "status" "AccountStatus" NOT NULL DEFAULT 'active',
ADD COLUMN "status_reason" TEXT;
UPDATE "accounts" SET "status" = 'closed'
WHERE "is_archived";

ALTER TABLE "transactions" ADD COLUMN "flow_override" "FlowType";

-- Category types were guessed from the sign of the first transaction. Keep this
-- list in step with categoryTypeForName in src/engine/flows.ts.
UPDATE "categories" SET "type" = CASE
    WHEN
        lower("name") IN (
            'transfer', 'credit card payment', 'balance adjustments'
        )
        THEN 'transfer'::"CategoryType"
    WHEN
        lower("name") IN (
            'paychecks',
            'interest',
            'business income',
            'other income',
            'dividends & capital gains',
            'rewards',
            'sell',
            'rsu sale',
            'stock sale'
        )
        OR lower("name") ~ '\m(salary|paychecks?|income)$'
        THEN 'income'::"CategoryType"
    ELSE 'expense'::"CategoryType"
END;
