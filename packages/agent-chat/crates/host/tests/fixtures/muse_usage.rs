//! Stand-in for the vendor's no-turn subscription command.
use std::{env, fs, io};

fn main() -> io::Result<()> {
    if !env::args().skip(1).eq(["usage", "--json"]) {
        return Err(io::Error::other("expected an allowance read"));
    }
    let input = env::current_exe()?.with_file_name("allowance.json");
    println!("{}", fs::read_to_string(input)?);
    Ok(())
}
