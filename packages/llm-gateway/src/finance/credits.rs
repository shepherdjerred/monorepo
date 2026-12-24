//! When a plan grants API credit, and which grant pays for which day.

use chrono::{DateTime, Datelike, Days, Months, NaiveDate, NaiveTime, Utc};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// A second grant this soon after the last one means that the billing day was corrected.
const SHORTEST_CYCLE_DAYS: u64 = 28;

pub(super) fn day_start(day: NaiveDate) -> DateTime<Utc> {
    day.and_time(NaiveTime::MIN).and_utc()
}

/// The latest cycle that started on or before `at`. `cycle_day` is at most 28.
pub(super) fn cycle_start(at: DateTime<Utc>, cycle_day: u32) -> DateTime<Utc> {
    let today = at.date_naive();
    let this_month = today.with_day(cycle_day).unwrap_or(today);
    day_start(if this_month > today {
        this_month - Months::new(1)
    } else {
        this_month
    })
}

/// When grants are due after `last`, up to `now`. Without an earlier grant only the current cycle
/// is due, because nothing says when the plan began.
pub(super) fn due_grants(
    last: Option<DateTime<Utc>>,
    now: DateTime<Utc>,
    cycle_day: u32,
) -> Vec<DateTime<Utc>> {
    let current = cycle_start(now, cycle_day);
    let Some(last) = last else {
        return vec![current];
    };
    let earliest = last + Days::new(SHORTEST_CYCLE_DAYS);
    let mut due: Vec<_> =
        std::iter::successors(Some(current), |start| Some(*start - Months::new(1)))
            .take_while(|start| *start >= earliest)
            .collect();
    due.reverse();
    due
}

#[derive(Debug, Clone, Copy)]
pub(super) struct Credit {
    pub(super) amount_usd: f64,
    pub(super) granted_at: DateTime<Utc>,
    pub(super) expires_at: Option<DateTime<Utc>>,
}

impl Credit {
    pub(super) fn is_live(&self, at: DateTime<Utc>) -> bool {
        self.granted_at <= at && self.expires_at.is_none_or(|expires| expires > at)
    }

    fn covers(&self, day: NaiveDate) -> bool {
        let start = day_start(day);
        self.granted_at < start + Days::new(1)
            && self.expires_at.is_none_or(|expires| expires > start)
    }
}

/// Soonest to expire first, then oldest first.
fn spending_order(a: &Credit, b: &Credit) -> Ordering {
    let expiry = |credit: &Credit| credit.expires_at.unwrap_or(DateTime::<Utc>::MAX_UTC);
    (expiry(a), a.granted_at).cmp(&(expiry(b), b.granted_at))
}

#[derive(Debug, Default, PartialEq)]
pub(super) struct Allocation {
    /// What is left of each grant, in the order given.
    pub(super) remaining: Vec<f64>,
    /// What credit paid of each day's cost.
    pub(super) covered: BTreeMap<NaiveDate, f64>,
}

pub(super) fn allocate(credits: &[Credit], costs: &BTreeMap<NaiveDate, f64>) -> Allocation {
    let mut remaining: Vec<f64> = credits.iter().map(|credit| credit.amount_usd).collect();
    let mut order: Vec<usize> = (0..credits.len()).collect();
    order.sort_by(|a, b| spending_order(&credits[*a], &credits[*b]));
    let mut covered = BTreeMap::new();
    for (day, cost) in costs {
        // A refund is not spend, and does not restore a credit either.
        let mut due = cost.max(0.0);
        for index in &order {
            if credits[*index].covers(*day) {
                let paid = due.min(remaining[*index]);
                remaining[*index] -= paid;
                due -= paid;
            }
        }
        covered.insert(*day, cost.max(0.0) - due);
    }
    Allocation { remaining, covered }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str) -> DateTime<Utc> {
        text.parse().unwrap_or_default()
    }

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap_or_default()
    }

    #[test]
    fn cycles_start_on_the_billing_day_in_utc() {
        assert_eq!(
            cycle_start(at("2026-12-23T10:00:00Z"), 1),
            at("2026-12-01T00:00:00Z")
        );
        assert_eq!(
            cycle_start(at("2026-01-03T00:00:00Z"), 28),
            at("2025-12-28T00:00:00Z")
        );
        assert_eq!(
            cycle_start(at("2026-01-28T00:00:00Z"), 28),
            at("2026-01-28T00:00:00Z")
        );
    }

    #[test]
    fn missed_cycles_are_granted_once_and_a_corrected_day_does_not_grant_twice() {
        let now = at("2027-03-10T00:00:00Z");
        assert_eq!(due_grants(None, now, 1), [at("2027-03-01T00:00:00Z")]);
        let due = due_grants(Some(at("2026-12-01T00:00:00Z")), now, 1);
        let expected = [
            "2027-01-01T00:00:00Z",
            "2027-02-01T00:00:00Z",
            "2027-03-01T00:00:00Z",
        ];
        assert_eq!(due, expected.map(at));
        assert!(due_grants(Some(at("2027-03-01T00:00:00Z")), now, 1).is_empty());
        assert!(
            due_grants(
                Some(at("2027-03-01T00:00:00Z")),
                at("2027-03-20T00:00:00Z"),
                15
            )
            .is_empty()
        );
    }

    #[test]
    fn credit_that_expires_first_is_spent_first() {
        let credit = |amount_usd, granted: &str, expires: Option<&str>| Credit {
            amount_usd,
            granted_at: at(granted),
            expires_at: expires.map(at),
        };
        let credits = [
            credit(50.0, "2026-01-01T00:00:00Z", None),
            credit(100.0, "2026-02-01T00:00:00Z", Some("2027-02-01T00:00:00Z")),
            credit(100.0, "2026-01-01T00:00:00Z", Some("2027-01-01T00:00:00Z")),
        ];
        let costs = BTreeMap::from([
            (day("2025-12-31"), 5.0),
            (day("2026-01-10"), 30.0),
            (day("2026-02-10"), 120.0),
            (day("2026-02-11"), -4.0),
            (day("2027-01-01"), 90.0),
        ]);
        let allocation = allocate(&credits, &costs);
        // The last day needs 90: 50 from the second grant, 40 of the 50 that never expire.
        assert_eq!(allocation.remaining, [10.0, 0.0, 0.0]);
        let covered: Vec<f64> = allocation.covered.into_values().collect();
        assert_eq!(covered, [0.0, 30.0, 120.0, 0.0, 90.0]);
    }
}
