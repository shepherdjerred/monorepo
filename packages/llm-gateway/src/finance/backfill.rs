//! Prices recorded turns that had no price when they were recorded.
//!
//! Each turn is priced from the usage stored with it, at the catalog price in force when it ran.
//! A turn that already has a price is never changed.

use super::Finance;
use crate::catalog::PricedCost;
use crate::db::map_sqlx_err;
use crate::db::report_pool::report;
use crate::db_ledger::{change_many_totals, unpriced_sql};
use crate::db_usage::decode_col as column;
use crate::parsers::price_subscription_usage;
use crate::policy::period_start_utc;
use crate::types::limits::LimitStore;
use crate::types::{
    BillingMode, BudgetPeriod, GatewayError, GatewayStore, NormalizedUsage, Provider,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::QueryBuilder;
use sqlx::postgres::PgRow;
use std::collections::BTreeMap;
use uuid::Uuid;

const PAGE: i64 = 1000;
/// A dry run reads every page itself, because a budget's change depends on all of them.
const DRY_RUN_PAGES: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Position {
    pub(crate) created_at: DateTime<Utc>,
    pub(crate) id: Uuid,
}

const fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BackfillRequest {
    /// Report what would change, and change nothing.
    #[serde(default = "yes")]
    pub(crate) dry_run: bool,
    /// `next` from the previous page of a live run.
    pub(crate) after: Option<Position>,
    /// Rows to look at in one live request, at most 1,000.
    pub(crate) limit: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub(crate) struct BackfillReport {
    pub(crate) dry_run: bool,
    pub(crate) scanned: u64,
    pub(crate) priced: u64,
    pub(crate) api_usd: f64,
    pub(crate) subscription_equivalent_usd: f64,
    pub(crate) models: Vec<ModelLine>,
    /// How the turns scanned would change current budgets. Only a dry run fills it in.
    pub(crate) budgets: Vec<BudgetEffect>,
    /// Where the next request continues. `null` at the end.
    pub(crate) next: Option<Position>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct ModelLine {
    pub(crate) provider: String,
    pub(crate) billing_mode: String,
    pub(crate) model: String,
    /// `priced`, or why these turns stay without a price.
    pub(crate) outcome: &'static str,
    pub(crate) rows: u64,
    pub(crate) usd: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct BudgetEffect {
    /// A virtual key's name, a provider, or `all providers`.
    pub(crate) owner: String,
    pub(crate) period: BudgetPeriod,
    pub(crate) hard_limit_usd: f64,
    pub(crate) debit_usd: f64,
    pub(crate) added_usd: f64,
    /// The key would be refused after the backfill but is not now.
    pub(crate) newly_exceeded: bool,
}

struct UnpricedTurn {
    position: Position,
    key: Option<Uuid>,
    billing_mode: String,
    provider: String,
    model: String,
    usage: NormalizedUsage,
    /// What budgets count for it now.
    estimate_usd: f64,
}

struct Price {
    id: Uuid,
    usd: f64,
    basis: &'static str,
    basis_model: Option<String>,
    gross_usd: Option<f64>,
    discount_usd: f64,
}

impl Price {
    fn of(id: Uuid, cost: PricedCost<'_>) -> Self {
        Self {
            id,
            usd: cost.usd,
            basis: cost.basis.as_str(),
            basis_model: cost.basis_model.map(str::to_owned),
            gross_usd: cost.gross_usd,
            discount_usd: cost.discount_usd(),
        }
    }
}

/// What a price would add to budgets, beyond the estimate that they count already.
struct Added {
    key: Option<Uuid>,
    provider: String,
    is_api: bool,
    at: DateTime<Utc>,
    usd: f64,
}

type Line = (String, String, String, &'static str);

#[derive(Default)]
struct Tally {
    lines: BTreeMap<Line, (u64, f64)>,
    added: Vec<Added>,
    report: BackfillReport,
}

impl Tally {
    fn count(&mut self, turn: UnpricedTurn, outcome: Result<f64, &'static str>) {
        self.report.scanned += 1;
        let line = (
            turn.provider.clone(),
            turn.billing_mode.clone(),
            turn.model,
            outcome.err().unwrap_or("priced"),
        );
        let entry = self.lines.entry(line).or_default();
        entry.0 += 1;
        let Ok(usd) = outcome else {
            return;
        };
        entry.1 += usd;
        self.report.priced += 1;
        let is_api = turn.billing_mode == BillingMode::Api.as_str();
        if is_api {
            self.report.api_usd += usd;
        } else {
            self.report.subscription_equivalent_usd += usd;
        }
        self.added.push(Added {
            key: turn.key,
            provider: turn.provider,
            is_api,
            at: turn.position.created_at,
            usd: usd - turn.estimate_usd,
        });
    }

    fn added_since(&self, since: DateTime<Utc>, counts: impl Fn(&Added) -> bool) -> f64 {
        let added = self.added.iter().filter(|added| added.at >= since);
        added.filter(|added| counts(added)).map(|a| a.usd).sum()
    }

    fn finish(self) -> BackfillReport {
        let models = self
            .lines
            .into_iter()
            .map(
                |((provider, billing_mode, model, outcome), (rows, usd))| ModelLine {
                    provider,
                    billing_mode,
                    model,
                    outcome,
                    rows,
                    usd,
                },
            )
            .collect();
        BackfillReport {
            models,
            ..self.report
        }
    }
}

fn decode_turn(row: &PgRow) -> Result<UnpricedTurn, GatewayError> {
    let count = |name: &str| -> Result<u64, GatewayError> {
        Ok(u64::try_from(column::<i64>(row, name)?).unwrap_or_default())
    };
    Ok(UnpricedTurn {
        position: Position {
            created_at: column(row, "created_at")?,
            id: column(row, "id")?,
        },
        key: column(row, "virtual_key_id")?,
        billing_mode: column(row, "billing_mode")?,
        provider: column(row, "provider")?,
        model: column(row, "model")?,
        estimate_usd: column(row, "estimate_usd")?,
        usage: NormalizedUsage {
            input_tokens: count("input_tokens")?,
            cached_input_tokens: count("cached_input_tokens")?,
            cache_read_tokens: count("cache_read_tokens")?,
            cache_write_tokens: count("cache_write_tokens")?,
            cache_write_5m_tokens: count("cache_write_5m_tokens")?,
            cache_write_1h_tokens: count("cache_write_1h_tokens")?,
            output_tokens: count("output_tokens")?,
            reasoning_tokens: count("reasoning_tokens")?,
            audio_input_tokens: count("audio_input_tokens")?,
            cached_audio_input_tokens: count("cached_audio_input_tokens")?,
            audio_output_tokens: count("audio_output_tokens")?,
            audio_duration_seconds: column(row, "audio_duration_seconds")?,
            web_search_requests: u64::try_from(column::<i32>(row, "web_search_requests")?)
                .unwrap_or_default(),
            service_tier: column(row, "service_tier")?,
            ..NormalizedUsage::default()
        },
    })
}

impl Finance {
    /// Price up to one page of turns, or report on all of them in a dry run.
    pub(crate) async fn backfill_prices(
        &self,
        request: &BackfillRequest,
        now: DateTime<Utc>,
    ) -> Result<BackfillReport, GatewayError> {
        let mut tally = Tally::default();
        tally.report.dry_run = request.dry_run;
        if !request.dry_run {
            let limit = request.limit.unwrap_or(PAGE).clamp(1, PAGE);
            let prices = self.price_page(request.after, limit, &mut tally).await?;
            self.save_prices(&prices).await?;
            return Ok(tally.finish());
        }
        tally.report.next = request.after;
        for _ in 0..DRY_RUN_PAGES {
            self.price_page(tally.report.next, PAGE, &mut tally).await?;
            if tally.report.next.is_none() {
                break;
            }
        }
        tally.report.budgets = self.budget_effects(&tally, now).await?;
        Ok(tally.finish())
    }

    async fn price_page(
        &self,
        after: Option<Position>,
        limit: i64,
        tally: &mut Tally,
    ) -> Result<Vec<Price>, GatewayError> {
        let mut query = QueryBuilder::new(concat!(
            "SELECT id, created_at, virtual_key_id, billing_mode, provider, model, service_tier, \
             input_tokens, cached_input_tokens, cache_read_tokens, cache_write_tokens, \
             cache_write_5m_tokens, cache_write_1h_tokens, output_tokens, reasoning_tokens, \
             audio_input_tokens, cached_audio_input_tokens, audio_output_tokens, \
             audio_duration_seconds, web_search_requests, \
             open_estimate_usd(cost_basis, estimated_cost_usd)::float8 AS estimate_usd \
             FROM counted_spend WHERE ",
            unpriced_sql!()
        ));
        if let Some(after) = after {
            query.push(" AND (created_at, id) > (");
            query.push_bind(after.created_at).push(", ");
            query.push_bind(after.id).push(")");
        }
        query
            .push(" ORDER BY created_at, id LIMIT ")
            .push_bind(limit);
        let rows = report(&self.reports, "unpriced turns", async |conn| {
            query.build().fetch_all(conn).await
        })
        .await?;
        let is_full = i64::try_from(rows.len()).is_ok_and(|len| len == limit);
        let mut prices = Vec::new();
        tally.report.next = None;
        for row in &rows {
            let turn = decode_turn(row)?;
            tally.report.next = is_full.then_some(turn.position);
            let price = self.price_turn(&turn);
            tally.count(
                turn,
                price
                    .as_ref()
                    .map(|price| price.usd)
                    .map_err(|reason| *reason),
            );
            prices.extend(price.ok());
        }
        Ok(prices)
    }

    fn price_turn(&self, turn: &UnpricedTurn) -> Result<Price, &'static str> {
        let at = turn.position.created_at;
        let provider = Provider::parse(&turn.provider).ok();
        let subscription = turn.billing_mode == BillingMode::Subscription.as_str();
        let cost = match provider {
            Some(provider) if subscription => {
                price_subscription_usage(&self.catalog, provider, &turn.model, &turn.usage, at)
            }
            _ => self.catalog.price_usage(&turn.model, &turn.usage, at),
        }
        .ok_or_else(|| self.why_unpriced(turn))?;
        let priced_as = cost.basis_model.unwrap_or(&turn.model);
        self.catalog.check_stored_usage(priced_as, at)?;
        Ok(Price::of(turn.position.id, cost))
    }

    fn why_unpriced(&self, turn: &UnpricedTurn) -> &'static str {
        if !turn.usage.has_priceable_usage() {
            "no usage is stored"
        } else if self.catalog.pricing_entry(&turn.model).is_none() {
            "the catalog does not list this model"
        } else {
            let at = turn.position.created_at;
            let missing = self.catalog.check_stored_usage(&turn.model, at);
            missing
                .err()
                .unwrap_or("the catalog has no price for this use of the model")
        }
    }

    /// Save prices for turns that still have none, and copy them to the trace index.
    async fn save_prices(&self, prices: &[Price]) -> Result<(), GatewayError> {
        fn all<T>(prices: &[Price], field: impl Fn(&Price) -> T) -> Vec<T> {
            prices.iter().map(field).collect()
        }
        let db_error = |err| map_sqlx_err("save prices", err);
        let mut tx = self.store.pool().begin().await.map_err(db_error)?;
        change_many_totals(&mut tx).await?;
        let saved: Vec<Uuid> = sqlx::query_scalar(concat!(
            "UPDATE spend_events SET cost_usd = new_usd, cost_basis = new_basis, \
               cost_basis_model = new_basis_model, gross_catalog_cost_usd = new_gross_usd, \
               complimentary_discount_usd = new_discount_usd \
             FROM UNNEST($1::uuid[], $2::float8[], $3::text[], $4::text[], $5::float8[], \
                         $6::float8[]) \
               AS price (event_id, new_usd, new_basis, new_basis_model, new_gross_usd, \
                         new_discount_usd) \
             WHERE id = event_id AND duplicate_of IS NULL AND ",
            unpriced_sql!(),
            " RETURNING id"
        ))
        .bind(all(prices, |price| price.id))
        .bind(all(prices, |price| price.usd))
        .bind(all(prices, |price| price.basis))
        .bind(all(prices, |price| price.basis_model.clone()))
        .bind(all(prices, |price| price.gross_usd))
        .bind(all(prices, |price| price.discount_usd))
        .fetch_all(&mut *tx)
        .await
        .map_err(db_error)?;
        // Older spend events do not name their span, so only a trace with a single span is certain
        // to be the same turn.
        sqlx::query(
            "UPDATE trace_archive_index trace \
             SET cost_usd = event.cost_usd, cost_basis = event.cost_basis, \
                 cost_basis_model = event.cost_basis_model \
             FROM spend_events event \
             WHERE event.id = ANY($1) AND trace.trace_id = event.trace_id \
               AND trace.provider = event.provider \
               AND trace.input_tokens = event.input_tokens \
               AND trace.output_tokens = event.output_tokens \
               AND trace.cost_usd = 0 AND COALESCE(trace.cost_basis, 'unknown') = 'unknown' \
               AND (trace.span_id = event.span_id OR (event.span_id IS NULL AND NOT EXISTS \
                     (SELECT FROM trace_archive_index other \
                      WHERE other.trace_id = trace.trace_id \
                        AND other.span_id <> trace.span_id)))",
        )
        .bind(&saved)
        .execute(&mut *tx)
        .await
        .map_err(db_error)?;
        tx.commit().await.map_err(db_error)
    }

    async fn budget_effects(
        &self,
        tally: &Tally,
        now: DateTime<Utc>,
    ) -> Result<Vec<BudgetEffect>, GatewayError> {
        let effect = |owner, period, hard_limit_usd, debit_usd: f64, added_usd: f64| BudgetEffect {
            owner,
            period,
            hard_limit_usd,
            debit_usd,
            added_usd,
            newly_exceeded: debit_usd < hard_limit_usd && debit_usd + added_usd >= hard_limit_usd,
        };
        let keys = self.store.list_virtual_keys().await?;
        let mut effects = Vec::new();
        for budget in self.store.list_budgets(None).await? {
            let id = budget.virtual_key_id;
            let since = period_start_utc(budget.period, now);
            let owner = keys.iter().find(|key| key.id == id);
            effects.push(effect(
                owner.map_or_else(|| id.to_string(), |key| key.name.clone()),
                budget.period,
                budget.hard_limit_usd,
                self.store.budget_debit_since(id, since).await?,
                tally.added_since(since, |added| added.key == Some(id)),
            ));
        }
        for budget in self.store.list_shared_budgets().await? {
            if budget.enforcement.warning_only || budget.enforcement.billing_account_id.is_some() {
                continue;
            }
            let since = period_start_utc(budget.period, now);
            let capped = budget.provider.map(Provider::as_str);
            effects.push(effect(
                capped.unwrap_or("all providers").to_owned(),
                budget.period,
                budget.hard_limit_usd,
                self.store
                    .shared_debit_since(budget.provider, since)
                    .await?,
                tally.added_since(since, |added| {
                    added.is_api && capped.is_none_or(|provider| added.provider == provider)
                }),
            ));
        }
        Ok(effects)
    }
}
