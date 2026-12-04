use std::{error::Error, fs::File, path::PathBuf, time::Duration};
fn main() -> Result<(), Box<dyn Error>> {
    let path = PathBuf::from(std::env::args_os().nth(2).ok_or("missing profile")?);
    let lock = File::create(path.join("host.lock"))?;
    lock.lock()?;
    std::fs::write(path.join("ready"), [])?;
    loop {
        std::thread::sleep(Duration::from_secs(60));
    }
}
