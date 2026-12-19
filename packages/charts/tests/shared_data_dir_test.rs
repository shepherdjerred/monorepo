//! Two `ChartStore`s on one data directory, as during a rolling update where
//! the old and the new server overlap on the same volume.

use std::error::Error;
use std::fs::File;
use std::path::Path;
use std::thread;
use std::time::Duration;

use charts::archive::{ParsedChartArchive, build_chart_tgz, parse_chart_archive};
use charts::data_dir::DATA_DIR_LOCK_FILE;
use charts::error::AppError;
use charts::storage::{ChartStore, UploadOutcome};
use tempfile::TempDir;

const QUOTA: u64 = 1024 * 1024;

fn chart(
    name: &str,
    version: &str,
    values: &str,
) -> Result<(Vec<u8>, ParsedChartArchive), AppError> {
    let archive = build_chart_tgz(name, version, version, "shared dir chart", None, values)?;
    let parsed = parse_chart_archive(&archive)?;
    Ok((archive, parsed))
}

/// Takes the data-dir lock the way another server's upload holds it.
fn hold_data_dir_lock(data_dir: &Path) -> Result<File, Box<dyn Error>> {
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(data_dir.join(DATA_DIR_LOCK_FILE))?;
    file.lock()?;
    Ok(file)
}

#[test]
fn second_open_waits_for_an_in_flight_upload_and_keeps_its_staging_file()
-> Result<(), Box<dyn Error>> {
    let temp = TempDir::new()?;
    let data_dir = temp.path().join("data");
    let _first = ChartStore::open(&data_dir, QUOTA)?;

    let held = hold_data_dir_lock(&data_dir)?;
    let in_flight = data_dir.join("staging/demo-1.0.0.tgz-7.part");
    std::fs::write(&in_flight, b"upload in progress")?;

    let opener = {
        let data_dir = data_dir.clone();
        thread::spawn(move || ChartStore::open(&data_dir, QUOTA))
    };
    thread::sleep(Duration::from_millis(300));
    assert!(
        !opener.is_finished(),
        "open must wait while another process holds the data-dir lock"
    );
    assert!(
        in_flight.exists(),
        "open must not remove a staging file whose upload is in flight"
    );

    // The upload finishes: its staging file leaves and the lock is released.
    std::fs::remove_file(&in_flight)?;
    drop(held);

    let joined = opener.join().map_err(|_| "opener thread panicked")?;
    joined?;
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn upload_waits_for_the_data_dir_lock() -> Result<(), Box<dyn Error>> {
    let temp = TempDir::new()?;
    let data_dir = temp.path().join("data");
    let store = ChartStore::open(&data_dir, QUOTA)?;
    let (archive, parsed) = chart("demo", "1.0.0", "a: 1\n")?;

    let held = hold_data_dir_lock(&data_dir)?;
    let upload = {
        let store = store.clone();
        tokio::spawn(async move { store.store_chart(&parsed, &archive).await })
    };
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(
        !upload.is_finished(),
        "an upload must wait while another process holds the data-dir lock"
    );
    assert_eq!(store.stats()?.release_count, 0);

    drop(held);
    assert_eq!(upload.await??, UploadOutcome::Created);
    assert_eq!(store.stats()?.release_count, 1);
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn racing_uploads_from_two_stores_keep_the_winner_intact() -> Result<(), Box<dyn Error>> {
    let temp = TempDir::new()?;
    let data_dir = temp.path().join("data");
    let first = ChartStore::open(&data_dir, QUOTA)?;
    let second = ChartStore::open(&data_dir, QUOTA)?;

    for round in 0..20 {
        let version = format!("1.0.{round}");
        let (archive_a, parsed_a) = chart("race", &version, "side: a\n")?;
        let (archive_b, parsed_b) = chart("race", &version, "side: b\n")?;
        assert_ne!(parsed_a.digest_hex, parsed_b.digest_hex);

        let upload_a = {
            let store = first.clone();
            let archive = archive_a.clone();
            tokio::spawn(async move { store.store_chart(&parsed_a, &archive).await })
        };
        let upload_b = {
            let store = second.clone();
            let archive = archive_b.clone();
            tokio::spawn(async move { store.store_chart(&parsed_b, &archive).await })
        };
        let (result_a, result_b) = (upload_a.await?, upload_b.await?);

        let winner = match (&result_a, &result_b) {
            (Ok(UploadOutcome::Created), Err(AppError::Conflict(_))) => &archive_a,
            (Err(AppError::Conflict(_)), Ok(UploadOutcome::Created)) => &archive_b,
            other => return Err(format!("round {round}: unexpected outcomes {other:?}").into()),
        };
        let blob = std::fs::read(data_dir.join(format!("blobs/race-{version}.tgz")))?;
        assert_eq!(
            &blob, winner,
            "round {round}: the committed blob must be the winner's"
        );
    }

    // Every committed row still has its blob, so a third server starts.
    let third = ChartStore::open(&data_dir, QUOTA)?;
    assert_eq!(third.stats()?.release_count, 20);
    Ok(())
}

#[tokio::test]
async fn reads_and_the_index_cache_see_another_stores_upload() -> Result<(), Box<dyn Error>> {
    let temp = TempDir::new()?;
    let data_dir = temp.path().join("data");
    let reader = ChartStore::open(&data_dir, QUOTA)?;
    let writer = ChartStore::open(&data_dir, QUOTA)?;

    let before = reader.rendered_index_yaml()?;
    assert_eq!(before.catalog_revision, 0);
    assert!(!before.body.contains("shared-demo"));

    let (archive, parsed) = chart("shared-demo", "2.1.0", "a: 1\n")?;
    assert_eq!(
        writer.store_chart(&parsed, &archive).await?,
        UploadOutcome::Created
    );

    let after = reader.rendered_index_yaml()?;
    assert_eq!(after.catalog_revision, 1);
    assert!(after.body.contains("shared-demo"));
    assert_ne!(after.etag, before.etag);
    assert!(reader.get_chart_release("shared-demo", "2.1.0")?.is_some());
    assert!(
        reader
            .resolve_blob_by_filename("shared-demo-2.1.0.tgz")?
            .is_some()
    );
    assert_eq!(reader.stats()?.catalog_revision, 1);
    assert_eq!(reader.catalog_summary()?.release_count, 1);

    // The writer's own upload is idempotent through the other store too.
    assert_eq!(
        reader.store_chart(&parsed, &archive).await?,
        UploadOutcome::Idempotent
    );
    Ok(())
}

#[test]
fn readiness_probe_survives_another_servers_startup_cleanup() -> Result<(), Box<dyn Error>> {
    let temp = TempDir::new()?;
    let data_dir = temp.path().join("data");
    let serving = ChartStore::open(&data_dir, QUOTA)?;

    let stale_probe = data_dir.join("staging/.readyz-crashed.probe");
    std::fs::write(&stale_probe, b"ok")?;

    let prober = {
        let serving = serving.clone();
        thread::spawn(move || -> Result<(), AppError> {
            for _ in 0..500 {
                serving.check_ready()?;
            }
            Ok(())
        })
    };
    for _ in 0..50 {
        let _starting = ChartStore::open(&data_dir, QUOTA)?;
    }
    let probed = prober.join().map_err(|_| "prober thread panicked")?;
    probed?;

    assert!(
        !stale_probe.exists(),
        "startup removes a crashed probe file"
    );
    Ok(())
}
