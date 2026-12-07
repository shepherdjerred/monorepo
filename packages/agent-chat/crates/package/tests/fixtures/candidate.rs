//! Signed negative acceptance fixture, installed only in a temporary profile.
use std::{error::Error, fs, process::ExitCode};
fn main() -> Result<ExitCode, Box<dyn Error>> {
    let id = fs::read_to_string(std::env::current_exe()?.with_file_name("build-id"))?;
    if std::env::args_os().nth(1).as_deref() != Some("--print-compatibility".as_ref()) {
        #[cfg(windows)]
        {
            let args: Vec<_> = std::env::args_os().collect();
            let state = args
                .windows(2)
                .find(|pair| pair[0] == "--state-dir")
                .ok_or("no state directory")?;
            let profile = std::path::Path::new(&state[1])
                .parent()
                .ok_or("no profile")?;
            fs::write(profile.join(format!("candidate-attempt-{id}")), b"started")?;
        }
        return Ok(ExitCode::from(72));
    }
    let schema = if id.ends_with("incompatible") { 5 } else { 4 };
    println!(
        r#"{{"build_id":"{id}","coordinator_protocol":1,"worker_protocol_min":1,"worker_protocol_max":1,"schema_min":{schema},"schema_max":{schema}}}"#
    );
    Ok(ExitCode::SUCCESS)
}
