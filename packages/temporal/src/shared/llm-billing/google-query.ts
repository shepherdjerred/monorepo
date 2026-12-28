// Promotional credits fund bills; applying them here and again in the gateway
// ledger would understate spend. Include only known usage discounts.
export const DAILY_GOOGLE_COST_SQL_PARTS = [
  `SELECT DATE(usage_start_time) AS day, currency,
           SUM(cost + COALESCE((
             SELECT SUM(credit.amount)
             FROM UNNEST(credits) AS credit
             WHERE credit.type IN ('FREE_TIER', 'DISCOUNT', 'SUSTAINED_USAGE_DISCOUNT')
           ), 0)) AS billed_usd
    FROM `,
  `
    WHERE usage_start_time >= @start
      AND project.id = @project
      AND service.id = 'AEFD-7695-64FA'
      AND cost_type = 'regular'
    GROUP BY day, currency
    ORDER BY day`,
];
