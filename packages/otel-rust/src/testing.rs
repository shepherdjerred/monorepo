//! Collectors and a service runner for tests. Everything here blocks, so async
//! tests call it from a blocking thread.

use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::process::{Child, Command, ExitStatus};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
const EXIT_TIMEOUT: Duration = Duration::from_secs(20);

/// A stand-in for the OTLP gateway on a free local port.
pub struct Collector {
    addr: SocketAddr,
    requests: Receiver<String>,
}

impl Collector {
    /// Answers every export with `200`.
    pub fn accepting() -> io::Result<Self> {
        Self::start(Some(Vec::new()))
    }

    /// Gives each of `answers`, a status line and any headers, to one export,
    /// then answers `200`.
    pub fn answering_first(answers: Vec<String>) -> io::Result<Self> {
        Self::start(Some(answers))
    }

    /// Reads every export and never answers it.
    pub fn hanging() -> io::Result<Self> {
        Self::start(None)
    }

    fn start(answers: Option<Vec<String>>) -> io::Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let (sender, requests) = channel();
        std::thread::spawn(move || {
            let mut unanswered = Vec::new();
            let mut answers = answers.map(Vec::into_iter);
            for mut stream in listener.incoming().flatten() {
                let Ok(request) = read_request(&mut stream) else {
                    continue;
                };
                if sender.send(request).is_err() {
                    return;
                }
                if let Some(answers) = &mut answers {
                    let answer = answers.next().unwrap_or_else(|| "200 OK".to_owned());
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {answer}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                    );
                } else {
                    unanswered.push(stream);
                }
            }
        });
        Ok(Self { addr, requests })
    }

    #[must_use]
    pub fn endpoint(&self) -> String {
        format!("http://{}", self.addr)
    }

    /// The next export, with its request line and headers.
    pub fn next_request(&self) -> io::Result<String> {
        self.requests
            .recv_timeout(Duration::from_secs(10))
            .map_err(|_| io::Error::other("the collector received nothing"))
    }

    /// Every export up to the one that completes `expected`. Spans are batched
    /// by time, so a slow machine may split them over several exports.
    pub fn requests_until(&self, expected: &[&str]) -> io::Result<String> {
        let mut requests = String::new();
        while !expected.iter().all(|text| requests.contains(text)) {
            requests.push_str(&self.next_request()?);
        }
        Ok(requests)
    }

    /// Whether every export received so far has been taken.
    #[must_use]
    pub fn is_drained(&self) -> bool {
        self.requests.try_recv().is_err()
    }
}

fn read_request(stream: &mut TcpStream) -> io::Result<String> {
    let mut request = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        let read = stream.read(&mut chunk)?;
        if read == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        request.extend(chunk.iter().take(read));
        let text = String::from_utf8_lossy(&request);
        let complete = text
            .split_once("\r\n\r\n")
            .is_some_and(|(head, body)| body.len() >= content_length(head));
        if complete {
            return Ok(text.into_owned());
        }
    }
}

fn content_length(head: &str) -> usize {
    head.lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, value)| value.trim().parse().ok())
        .unwrap_or(0)
}

/// A service binary under test. Dropping it kills the process.
pub struct Service {
    child: Child,
    addr: SocketAddr,
}

impl Service {
    /// Starts `binary` on a free port, exporting to `otlp_endpoint`, and waits
    /// until it answers `/healthz`.
    pub fn start(binary: &Path, otlp_endpoint: &str, env: &[(&str, &Path)]) -> io::Result<Self> {
        let addr = TcpListener::bind("127.0.0.1:0")?.local_addr()?;
        let child = Command::new(binary)
            .env("HOST", "127.0.0.1")
            .env("PORT", addr.port().to_string())
            .env("OTEL_EXPORTER_OTLP_ENDPOINT", otlp_endpoint)
            .envs(env.iter().copied())
            .spawn()?;
        let service = Self { child, addr };
        let deadline = Instant::now() + STARTUP_TIMEOUT;
        while service.get("/healthz", "").is_err() {
            if Instant::now() > deadline {
                return Err(io::Error::other("the service did not start"));
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(service)
    }

    /// A connection for a request the test writes and reads itself.
    pub fn connect(&self) -> io::Result<TcpStream> {
        let stream = TcpStream::connect(self.addr)?;
        stream.set_read_timeout(Some(Duration::from_secs(10)))?;
        Ok(stream)
    }

    /// The whole response. `headers` are raw lines, each ending in `\r\n`.
    pub fn get(&self, target: &str, headers: &str) -> io::Result<String> {
        let mut stream = self.connect()?;
        write!(
            stream,
            "GET {target} HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n{headers}\r\n"
        )?;
        let mut response = Vec::new();
        stream.read_to_end(&mut response)?;
        Ok(String::from_utf8_lossy(&response).into_owned())
    }

    /// Sends `SIGTERM`, as Kubernetes does, and reports how long exit took.
    pub fn terminate(self) -> io::Result<(ExitStatus, Duration)> {
        let start = Instant::now();
        self.send_sigterm()?;
        self.wait(start)
    }

    /// Sends `SIGTERM` and returns once new connections are refused.
    pub fn begin_shutdown(&self) -> io::Result<()> {
        let start = Instant::now();
        self.send_sigterm()?;
        while self.connect().is_ok() {
            if start.elapsed() > EXIT_TIMEOUT {
                return Err(io::Error::other("the service still accepts connections"));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        Ok(())
    }

    /// Waits for a service that is shutting down.
    pub fn wait_for_exit(self) -> io::Result<ExitStatus> {
        self.wait(Instant::now()).map(|(status, _)| status)
    }

    fn send_sigterm(&self) -> io::Result<()> {
        Command::new("sh")
            .args(["-c", &format!("kill -TERM {}", self.child.id())])
            .status()
            .map(|_| ())
    }

    fn wait(mut self, start: Instant) -> io::Result<(ExitStatus, Duration)> {
        while start.elapsed() < EXIT_TIMEOUT {
            if let Some(status) = self.child.try_wait()? {
                return Ok((status, start.elapsed()));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        Err(io::Error::other("the service did not exit"))
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
