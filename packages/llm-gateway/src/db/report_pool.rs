//! Connections of their own for reports, so that they cannot hold up requests.
//!
//! A report over a month can run for half a minute. In the pool that admission and spend
//! recording use, a few of them would take every connection.

use super::map_sqlx_err;
use super::pool::IDLE_LIMIT;
use crate::types::GatewayError;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use std::time::Duration;

/// Reports of one replica that run at once. PostgreSQL has half a core and 512 MiB, and four
/// large ones with parallel workers were enough to have it killed for memory.
const MAX_REPORTS: u32 = 2;
/// How long a report waits for others.
const WAIT: Duration = Duration::from_secs(15);
/// Ends reports whose client left, too.
const STATEMENT_TIMEOUT: &str = "60s";
const QUERY_CANCELED: &str = "57014";

/// A small pool to the database that `requests` serves.
pub(crate) fn report_pool(requests: &PgPool) -> PgPool {
    with_limits(requests, WAIT, STATEMENT_TIMEOUT)
}

fn with_limits(requests: &PgPool, wait: Duration, statement_timeout: &str) -> PgPool {
    let options = requests.connect_options().as_ref().clone().options([
        ("statement_timeout", statement_timeout),
        ("max_parallel_workers_per_gather", "0"),
    ]);
    PgPoolOptions::new()
        .max_connections(MAX_REPORTS)
        .idle_timeout(IDLE_LIMIT)
        .acquire_timeout(wait)
        .connect_lazy_with(options)
}

/// Tells a report that found no room, or took too long, from one that failed.
pub(crate) fn report_error(report: &str, err: sqlx::Error) -> GatewayError {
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
    use crate::auth::generate_virtual_key;
    use crate::reverse_proxy::error_response;
    use crate::types::{CreateVirtualKeyInput, GatewayStore};
    use axum::http::StatusCode;
    use axum::http::header::RETRY_AFTER;

    type TestResult = Result<(), Box<dyn std::error::Error>>;

    async fn sleep(pool: PgPool, seconds: f64) -> Result<(), GatewayError> {
        let query = sqlx::query("SELECT pg_sleep($1)").bind(seconds);
        let slept = query.execute(&pool).await;
        slept.map(|_| ()).map_err(|err| report_error("nap", err))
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

        let reports = with_limits(requests.pool(), Duration::from_millis(300), "60s");
        let running: Vec<_> = (0..MAX_REPORTS)
            .map(|_| tokio::spawn(sleep(reports.clone(), 2.0)))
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

        let admission = requests.find_virtual_key_by_hash(&hash);
        let found = tokio::time::timeout(Duration::from_millis(500), admission).await??;
        assert!(found.is_some());
        assert!(running.iter().all(|report| !report.is_finished()));

        // A report keeps its place while PostgreSQL works on it, even if its client has left.
        for report in running {
            report.abort();
        }
        let refused = sleep(reports.clone(), 0.0).await;
        assert!(matches!(refused, Err(GatewayError::Busy(_))));
        reports.close().await;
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
