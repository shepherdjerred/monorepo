//! Current hard-limit budget utilization snapshot for Prometheus gauges.

use super::labels::non_empty_label;
use super::{BudgetUtilizationLabels, GatewayMetrics, TelemetryPipeline};
use crate::policy::{period_start_utc, shared_budget_debit};
use crate::types::limits::BudgetScope;
use crate::types::{BudgetPeriod, GatewayError, GatewayStore};
use chrono::{DateTime, Utc};
use std::collections::{HashMap, HashSet};
use std::sync::PoisonError;
use uuid::Uuid;

struct BudgetUtilizationSample {
    scope: BudgetScope,
    target: String,
    period: BudgetPeriod,
    ratio: f64,
}

impl GatewayMetrics {
    pub fn record_budget_utilization(
        &self,
        scope: BudgetScope,
        target: &str,
        period: BudgetPeriod,
        ratio: f64,
    ) {
        if !ratio.is_finite() || ratio < 0.0 {
            return;
        }
        let labels = self.budget_utilization_label(scope, target, period);
        self.budget_utilization_ratio
            .get_or_create(&labels)
            .set(ratio);
        self.budget_utilization_labels
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(labels);
    }

    fn replace_budget_utilizations(&self, samples: Vec<BudgetUtilizationSample>) {
        let mut aggregated: HashMap<BudgetUtilizationLabels, f64> =
            HashMap::with_capacity(samples.len());
        for sample in samples {
            if !sample.ratio.is_finite() || sample.ratio < 0.0 {
                continue;
            }
            let labels = self.budget_utilization_label(sample.scope, &sample.target, sample.period);
            aggregated
                .entry(labels)
                .and_modify(|existing| *existing = existing.max(sample.ratio))
                .or_insert(sample.ratio);
        }
        let mut active = HashSet::with_capacity(aggregated.len());
        for (labels, ratio) in aggregated {
            self.budget_utilization_ratio
                .get_or_create(&labels)
                .set(ratio);
            active.insert(labels);
        }
        let mut tracked = self
            .budget_utilization_labels
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        for stale in tracked.difference(&active) {
            self.budget_utilization_ratio.remove(stale);
        }
        *tracked = active;
    }

    fn budget_utilization_label(
        &self,
        scope: BudgetScope,
        target: &str,
        period: BudgetPeriod,
    ) -> BudgetUtilizationLabels {
        let target = match scope {
            BudgetScope::VirtualKey => self.budget_targets.bound(target, true),
            BudgetScope::Provider | BudgetScope::Global => non_empty_label(target),
        };
        BudgetUtilizationLabels {
            scope: scope.as_str().to_owned(),
            target,
            period: period.as_str().to_owned(),
        }
    }
}

impl TelemetryPipeline {
    /// Refresh current hard-limit utilization gauges from the backing store.
    pub async fn refresh_budget_utilization(&self) -> Result<(), GatewayError> {
        let samples = collect_budget_utilizations(self.store.as_ref(), Utc::now()).await?;
        self.metrics.replace_budget_utilizations(samples);
        Ok(())
    }

    /// Refresh store-backed gauges (without failing the scrape on transient DB errors) and render.
    pub async fn scrape_metrics(&self) -> Result<String, GatewayError> {
        if let Err(err) = self.refresh_budget_utilization().await {
            tracing::warn!(error = %err, "failed to refresh budget utilization gauges");
        }
        self.render_metrics()
    }
}

/// Collect current spend/hard-limit ratios for every active enforcing budget.
///
/// Warning-only shared budgets, zero/non-finite hard limits, and disabled/revoked/expired virtual
/// keys are skipped because they do not enforce a hard spending ceiling.
async fn collect_budget_utilizations(
    store: &dyn GatewayStore,
    now: DateTime<Utc>,
) -> Result<Vec<BudgetUtilizationSample>, GatewayError> {
    let mut samples = Vec::new();

    for budget in store.list_shared_budgets().await? {
        if budget.enforcement.warning_only
            || !budget.hard_limit_usd.is_finite()
            || budget.hard_limit_usd <= 0.0
        {
            continue;
        }
        let (spent_usd, _) = shared_budget_debit(store, &budget, now).await?;
        let ratio = (spent_usd / budget.hard_limit_usd).max(0.0);
        let target = budget
            .provider
            .map_or_else(|| "all".to_owned(), |p| p.as_str().to_owned());
        samples.push(BudgetUtilizationSample {
            scope: budget.scope(),
            target,
            period: budget.period,
            ratio,
        });
    }

    let active_keys: HashMap<Uuid, String> = store
        .list_virtual_keys()
        .await?
        .into_iter()
        .filter(|key| {
            key.enabled
                && key.revoked_at.is_none()
                && key.expires_at.is_none_or(|expires_at| expires_at > now)
        })
        .map(|key| (key.id, key.name))
        .collect();

    for budget in store.list_budgets(None).await? {
        if !budget.hard_limit_usd.is_finite() || budget.hard_limit_usd <= 0.0 {
            continue;
        }
        let Some(key_name) = active_keys.get(&budget.virtual_key_id) else {
            continue;
        };
        let since = period_start_utc(budget.period, now);
        let spent_usd = store
            .budget_debit_since(budget.virtual_key_id, since)
            .await?;
        let ratio = (spent_usd / budget.hard_limit_usd).max(0.0);
        samples.push(BudgetUtilizationSample {
            scope: BudgetScope::VirtualKey,
            target: key_name.clone(),
            period: budget.period,
            ratio,
        });
    }

    Ok(samples)
}
