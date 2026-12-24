//! Connections of their own for reports, so that they cannot hold up requests.
//!
//! A report over a month can run for half a minute. In the pool that admission and spend
//! recording use, a few of them would take every connection.

use super::map_sqlx_err;
use super::pool::IDLE_LIMIT;
use crate::types::GatewayError;
use sqlx::pool::PoolConnection;
use sqlx::postgres::PgPoolOptions;
use sqlx::{Connection, PgConnection, PgPool, Postgres};
use std::time::Duration;
use tokio::sync::Semaphore;

/// Reports of one replica that run at once. PostgreSQL has half a core, which one report fills.
/// With two per replica, reports did not finish sooner, and requests waited up to two seconds.
const MAX_REPORTS: u32 = 1;
/// How long a report waits for others.
const WAIT: Duration = Duration::from_secs(15);
const STATEMENT_TIMEOUT: &str = "30s";
/// How often PostgreSQL looks for a closed connection while it works on a query.
const DISCONNECT_CHECK: &str = "500ms";
const QUERY_CANCELED: &str = "57014";

/// Lookups of one replica that run at once. With two, 60 large ones sent together did not finish
/// sooner, and requests waited up to a second.
static LOOKUPS: Semaphore = Semaphore::const_new(1);
const LOOKUP_WAIT: Duration = Duration::from_secs(5);
const LOOKUP_STATEMENT_TIMEOUT: &str = "2s";

/// A small pool to the database that `requests` serves.
pub(crate) fn report_pool(requests: &PgPool) -> PgPool {
    with_limits(requests, WAIT, STATEMENT_TIMEOUT)
}

fn with_limits(requests: &PgPool, wait: Duration, statement_timeout: &str) -> PgPool {
    let options = requests.connect_options().as_ref().clone().options([
        ("statement_timeout", statement_timeout),
        ("client_connection_check_interval", DISCONNECT_CHECK),
        ("max_parallel_workers_per_gather", "0"),
    ]);
    PgPoolOptions::new()
        .max_connections(MAX_REPORTS)
        .idle_timeout(IDLE_LIMIT)
        .acquire_timeout(wait)
        .connect_lazy_with(options)
}

/// Run a report on a connection of `pool`, and stop its query when the client leaves.
pub(crate) async fn report<T>(
    pool: &PgPool,
    name: &str,
    run: impl AsyncFnOnce(&mut PgConnection) -> Result<T, sqlx::Error>,
) -> Result<T, GatewayError> {
    let conn = pool
        .acquire()
        .await
        .map_err(|err| report_error(name, err))?;
    let mut running = Running {
        conn,
        answered: false,
    };
    let outcome = run(&mut running.conn).await;
    running.answered = true;
    outcome.map_err(|err| report_error(name, err))
}

/// Read one session or trace on a connection of `requests`. Only for queries that an index bounds to
/// it, so that they end long before their time limit.
pub(crate) async fn lookup<T>(
    requests: &PgPool,
    name: &str,
    run: impl AsyncFnOnce(&mut PgConnection) -> Result<T, sqlx::Error>,
) -> Result<T, GatewayError> {
    let _place = tokio::time::timeout(LOOKUP_WAIT, LOOKUPS.acquire())
        .await
        .map_err(|_| GatewayError::Busy(format!("{name}: other lookups are still running")))?
        .map_err(|err| GatewayError::Storage(format!("{name}: {err}")))?;
    let conn = requests
        .acquire()
        .await
        .map_err(|err| map_sqlx_err(name, err))?;
    let mut running = Running {
        conn,
        answered: false,
    };
    let outcome = async {
        // The settings end with the transaction, because requests use this connection next.
        let mut tx = running.conn.begin().await?;
        sqlx::query(
            "SELECT set_config('statement_timeout', $1, TRUE), \
             set_config('client_connection_check_interval', $2, TRUE)",
        )
        .bind(LOOKUP_STATEMENT_TIMEOUT)
        .bind(DISCONNECT_CHECK)
        .execute(&mut *tx)
        .await?;
        let found = run(&mut tx).await?;
        tx.commit().await?;
        Ok(found)
    }
    .await;
    running.answered = true;
    outcome.map_err(|err| report_error(name, err))
}

struct Running {
    conn: PoolConnection<Postgres>,
    answered: bool,
}

impl Drop for Running {
    /// The pool would keep the connection until its query ends. PostgreSQL stops the query of a
    /// connection that is closed.
    fn drop(&mut self) {
        if !self.answered {
            self.conn.close_on_drop();
        }
    }
}

/// Tells a report that found no room, or took too long, from one that failed.
fn report_error(report: &str, err: sqlx::Error) -> GatewayError {
    if matches!(err, sqlx::Error::PoolTimedOut) {
        return GatewayError::Busy(format!("{report}: other reports are still running"));
    }
    let code = err.as_database_error().and_then(|err| err.code());
    if code.as_deref() == Some(QUERY_CANCELED) {
        return GatewayError::TimedOut(format!("{report}: ask for a shorter window or filter it"));
    }
    map_sqlx_err(report, err)
}

#[cfg(all(test, feature = "postgres-tests"))]
mod tests {
    use super::*;
    use crate::anthropic_batch::test_store::IsolatedSchema;
    use crate::attribution::{NewSpendEvent, build_spend_event};
    use crate::auth::generate_virtual_key;
    use crate::reverse_proxy::error_response;
    use crate::types::{
        BillingMode, CallerContext, CreateVirtualKeyInput, GatewayStore, NormalizedUsage, Provider,
        SpendEventRecord,
    };
    use axum::http::StatusCode;
    use axum::http::header::RETRY_AFTER;
    use chrono::Utc;

    type TestResult = Result<(), Box<dyn std::error::Error>>;

    fn turn() -> SpendEventRecord {
        build_spend_event(NewSpendEvent {
            caller: &CallerContext::default(),
            trace_id: None,
            billing_mode: BillingMode::Api,
            provider: Provider::Openai,
            model: "m".to_owned(),
            usage: NormalizedUsage::default(),
            cost_usd: 0.0,
            cost_basis: None,
            status_code: 200,
            duration_ms: 1,
            created_at: Utc::now(),
        })
    }

    async fn sleep(pool: PgPool, seconds: f64) -> Result<(), GatewayError> {
        let query = sqlx::query("SELECT pg_sleep($1)").bind(seconds);
        report(&pool, "nap", async |conn| query.execute(conn).await)
            .await
            .map(drop)
    }

    #[tokio::test]
    async fn postgres_requests_get_a_connection_while_reports_have_none_left() -> TestResult {
        let schema = IsolatedSchema::create().await?;
        let requests = schema.replica().await?;
        let (_, prefix, hash) = generate_virtual_key();
        let input = CreateVirtualKeyInput {
            name: "k".to_owned(),
            ..CreateVirtualKeyInput::default()
        };
        requests
            .create_virtual_key(input, prefix, hash.clone())
            .await?;

        let reports = with_limits(
            requests.pool(),
            Duration::from_millis(300),
            STATEMENT_TIMEOUT,
        );
        let running: Vec<_> = (0..MAX_REPORTS)
            .map(|_| tokio::spawn(sleep(reports.clone(), 25.0)))
            .collect();
        while reports.size() < MAX_REPORTS || reports.num_idle() > 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let refused = sleep(reports.clone(), 0.0)
            .await
            .err()
            .ok_or("not refused")?;
        let response = error_response(&refused);
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.headers()[RETRY_AFTER], "5");

        let admit_and_record = async {
            let found = requests.find_virtual_key_by_hash(&hash).await?;
            requests.record_spend(turn()).await?;
            Ok::<_, GatewayError>(found)
        };
        let found = tokio::time::timeout(Duration::from_millis(500), admit_and_record).await??;
        assert!(found.is_some());
        assert!(running.iter().all(|report| !report.is_finished()));

        // The clients leave: their places are free, and PostgreSQL stops working.
        for report in running {
            report.abort();
        }
        sleep(reports.clone(), 0.0).await?;
        let active = "SELECT COUNT(*) FROM pg_stat_activity \
                      WHERE state = 'active' AND query = 'SELECT pg_sleep($1)'";
        let all_stopped = async {
            while sqlx::query_scalar::<_, i64>(active)
                .fetch_one(requests.pool())
                .await?
                > 0
            {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Ok::<_, sqlx::Error>(())
        };
        tokio::time::timeout(Duration::from_secs(5), all_stopped).await??;
        reports.close().await;
        requests.pool().close().await;
        Ok(schema.drop().await?)
    }

    #[tokio::test]
    async fn postgres_lookups_have_a_short_limit_and_leave_requests_theirs() -> TestResult {
        let schema = IsolatedSchema::create().await?;
        let requests = schema.replica().await?;
        let nap = async |seconds: f64| {
            let query = sqlx::query("SELECT pg_sleep($1)").bind(seconds);
            lookup(requests.pool(), "nap", async |conn| {
                query.execute(conn).await
            })
            .await
        };
        // One runs at a time. The second waits until the first is stopped.
        let started = std::time::Instant::now();
        let stopped = tokio::join!(nap(20.0), nap(0.0));
        let refused = stopped.0.err().ok_or("not stopped")?;
        let status = error_response(&refused).status();
        assert_eq!(status, StatusCode::GATEWAY_TIMEOUT);
        stopped.1?;
        assert!(started.elapsed() > Duration::from_millis(1900));

        // A client that leaves gives its place back.
        let left = tokio::time::timeout(Duration::from_millis(100), nap(20.0)).await;
        assert!(left.is_err());
        nap(0.0).await?;
        for _ in 0..requests.pool().size() {
            let limit: String = sqlx::query_scalar("SHOW statement_timeout")
                .fetch_one(requests.pool())
                .await?;
            assert_eq!(limit, "0");
        }
        requests.pool().close().await;
        Ok(schema.drop().await?)
    }

    #[tokio::test]
    async fn postgres_reports_have_a_time_limit_that_requests_do_not() -> TestResult {
        let schema = IsolatedSchema::create().await?;
        let requests = schema.replica().await?;
        let reports = with_limits(requests.pool(), WAIT, "50ms");
        let stopped = sleep(reports.clone(), 5.0)
            .await
            .err()
            .ok_or("not stopped")?;
        assert_eq!(
            error_response(&stopped).status(),
            StatusCode::GATEWAY_TIMEOUT
        );
        sleep(requests.pool().clone(), 0.2).await?;
        // The pool sees the same schema.
        let keys = "SELECT COUNT(*) FROM virtual_keys";
        let count: i64 = sqlx::query_scalar(keys).fetch_one(&reports).await?;
        assert_eq!(count, 0);
        reports.close().await;
        requests.pool().close().await;
        Ok(schema.drop().await?)
    }
}
