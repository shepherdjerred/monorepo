//! A translated answer on its way to its caller, with the room it takes.

use axum::body::{Bytes, HttpBody};
use hyper::body::{Frame, SizeHint};
use std::io;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, oneshot};

/// How long a caller has to read its answer. Then the connection breaks off, because others may
/// wait for the room.
pub(super) const READING_LIMIT: Duration = Duration::from_secs(60);
const PART_BYTES: usize = 64 * 1024;

struct Held {
    text: String,
    _room: Option<OwnedSemaphorePermit>,
}

pub(super) struct AnswerBody {
    held: Arc<Mutex<Option<Held>>>,
    read: usize,
    length: usize,
    /// Dropped with the body, which ends the wait for it.
    _reading: oneshot::Sender<()>,
}

impl AnswerBody {
    pub(super) fn new(text: String, room: Option<OwnedSemaphorePermit>) -> Self {
        let length = text.len();
        let held = Arc::new(Mutex::new(Some(Held { text, _room: room })));
        let (reading, done) = oneshot::channel();
        let late = Arc::downgrade(&held);
        // A connection that is stuck does not ask for more of the body, so the body cannot do it.
        tokio::spawn(async move {
            if tokio::time::timeout(READING_LIMIT, done).await.is_err()
                && let Some(late) = late.upgrade()
            {
                tracing::warn!(length, "a caller did not read its answer in time");
                *late.lock().unwrap_or_else(PoisonError::into_inner) = None;
            }
        });
        Self {
            held,
            read: 0,
            length,
            _reading: reading,
        }
    }
}

impl HttpBody for AnswerBody {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        _: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, io::Error>>> {
        if self.is_end_stream() {
            return Poll::Ready(None);
        }
        let end = self.length.min(self.read + PART_BYTES);
        // A copy, because a connection can keep what it got for as long as it is stuck.
        let part = self
            .held
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .and_then(|held| held.text.as_bytes().get(self.read..end))
            .map(Bytes::copy_from_slice);
        self.read = end;
        Poll::Ready(Some(
            part.map(Frame::data)
                .ok_or_else(|| io::Error::other("the answer was not read in time")),
        ))
    }

    fn is_end_stream(&self) -> bool {
        self.read == self.length
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(u64::try_from(self.length - self.read).unwrap_or(u64::MAX))
    }
}
