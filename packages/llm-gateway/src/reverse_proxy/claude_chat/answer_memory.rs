//! Room for Claude's whole answers, which are held in memory to be translated.

use crate::body_scan::json_memory::{MAX_STRUCTURE_BYTES, structure_bytes};
use crate::types::GatewayError;
use answer_body::AnswerBody;
use axum::body::{Body, Bytes};
use futures_util::{Stream, TryStreamExt};
use serde_json::Value;
use std::io;
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

mod answer_body;

/// Longest answer that is translated. Models write at most 128,000 tokens, and this has room for
/// 32 bytes of each. All of an answer comes from tokens: thinking counts as output, and requests
/// with tools that Anthropic runs, whose results do not, cannot be translated.
pub(super) const MAX_ANSWER_BYTES: usize = 4 * 1024 * 1024;
/// Answers up to this have room of their own, so that longer ones cannot hold them up.
const SMALL_ANSWER_BYTES: usize = 64 * 1024;
/// The answer is there twice: as text and parsed, or parsed and translated.
const COPIES: usize = 2;
/// Enough to read 64 small answers at once.
const SMALL_KIB: usize = 64 * COPIES * SMALL_ANSWER_BYTES / 1024;
/// Enough to read two of the longest answers at once.
const LARGE_KIB: usize = 2 * COPIES * MAX_ANSWER_BYTES / 1024;

/// How long Claude may pause once an answer has begun. Before that it may still be at work.
const SILENCE_LIMIT: Duration = Duration::from_secs(60);

/// What whole answers may take together, whether or not their callers still wait.
///
/// An answer takes room for a small one, then for a large one, then its turn to be parsed, and
/// always in this order. So the holder of the last never waits, and no two wait for each other.
#[derive(Clone)]
pub(in crate::reverse_proxy) struct AnswerMemory {
    small: Arc<Semaphore>,
    large: Arc<Semaphore>,
    /// Parsed JSON can take many times its text, so only one answer is parsed at a time.
    parsing: Arc<Semaphore>,
}

impl Default for AnswerMemory {
    fn default() -> Self {
        Self {
            small: Arc::new(Semaphore::new(SMALL_KIB)),
            large: Arc::new(Semaphore::new(LARGE_KIB)),
            parsing: Arc::new(Semaphore::new(1)),
        }
    }
}

impl AnswerMemory {
    /// Read `answer` to its end and translate it. The result holds its room until
    /// the caller has read it.
    pub(super) async fn translate<S>(
        &self,
        answer: S,
        translate: impl FnOnce(Value) -> Result<Value, GatewayError>,
    ) -> Result<Body, GatewayError>
    where
        S: Stream<Item = io::Result<Bytes>>,
    {
        let failed = |why: &dyn std::fmt::Display| {
            GatewayError::Upstream(format!("read Claude's response: {why}"))
        };
        let mut answer = pin!(answer);
        let mut text = Vec::new();
        let mut room = None;
        let mut too_long = false;
        let mut next = answer.try_next().await;
        while let Some(chunk) = next.map_err(|err| failed(&err))? {
            let is_blank = chunk.iter().all(u8::is_ascii_whitespace);
            if is_blank && text.is_empty() && !too_long {
                // Blanks before the answer only keep the connection open.
                next = answer.try_next().await;
                continue;
            }
            let length = text.len() + chunk.len();
            if length > MAX_ANSWER_BYTES {
                // It is paid for, and its usage comes last.
                too_long = true;
                room = None;
                text = Vec::new();
            }
            if !too_long {
                if room.is_none() {
                    room = Some(reserve(&self.small, SMALL_ANSWER_BYTES).await?);
                }
                if text.len() <= SMALL_ANSWER_BYTES && length > SMALL_ANSWER_BYTES {
                    // Assigning drops the small room only once there is a large one.
                    room = Some(reserve(&self.large, MAX_ANSWER_BYTES).await?);
                }
                text.extend_from_slice(&chunk);
            }
            next = tokio::time::timeout(SILENCE_LIMIT, answer.try_next())
                .await
                .map_err(|_| failed(&"it stopped halfway"))?;
        }
        if too_long {
            return Err(GatewayError::Upstream(format!(
                "Claude's answer is too long to translate: it has more than {MAX_ANSWER_BYTES} \
                 bytes. Ask for a shorter one, or stream it"
            )));
        }

        let translated = {
            // Nothing in this block waits.
            let _turn = self.parsing.acquire().await.map_err(|err| failed(&err))?;
            if structure_bytes(&text) > MAX_STRUCTURE_BYTES {
                return Err(failed(&"its JSON has too many values"));
            }
            let parsed = serde_json::from_slice(&text).unwrap_or_default();
            drop(text);
            translate(parsed)?.to_string()
        };
        if let Some(room) = &mut room {
            let needed = translated.len().div_ceil(1024);
            drop(room.split(room.num_permits().saturating_sub(needed)));
        }
        Ok(Body::new(AnswerBody::new(translated, room)))
    }
}

async fn reserve(
    memory: &Arc<Semaphore>,
    bytes: usize,
) -> Result<OwnedSemaphorePermit, GatewayError> {
    let kib = u32::try_from(COPIES * bytes / 1024).unwrap_or(u32::MAX);
    let room = Arc::clone(memory).acquire_many_owned(kib).await;
    room.map_err(|err| GatewayError::Internal(format!("no memory for an answer: {err}")))
}

#[cfg(test)]
mod tests {
    use super::answer_body::READING_LIMIT;
    use super::*;
    use axum::body::to_bytes;
    use futures_util::future::{join_all, try_join_all};
    use futures_util::{StreamExt, stream};
    use std::time::Duration;

    const SOON: Duration = Duration::from_secs(20);

    /// A JSON string of `bytes`, in parts as they come from a connection.
    fn answer(bytes: usize) -> impl Stream<Item = io::Result<Bytes>> {
        let part = Bytes::from(vec![b'x'; 16 * 1024]);
        let quote = || stream::iter([Ok(Bytes::from_static(b"\""))]);
        let parts = bytes / part.len();
        let text = stream::iter((0..parts).map(move |_| Ok(part.clone())));
        quote()
            .chain(text.and_then(async |part| {
                tokio::task::yield_now().await;
                Ok(part)
            }))
            .chain(quote())
    }

    #[tokio::test]
    async fn an_answer_is_counted_until_its_caller_has_it() -> Result<(), GatewayError> {
        let memory = AnswerMemory::default();
        let small = memory.translate(answer(16 * 1024), Ok).await?;
        assert_eq!(memory.small.available_permits(), SMALL_KIB - 17);
        let large = memory.translate(answer(3 * 1024 * 1024), Ok).await?;
        assert_eq!(memory.large.available_permits(), LARGE_KIB - 3 * 1024 - 1);
        assert_eq!(memory.small.available_permits(), SMALL_KIB - 17);
        let read = to_bytes(small, MAX_ANSWER_BYTES).await;
        assert_eq!(read.map(|text| text.len()).ok(), Some(16 * 1024 + 2));
        drop(large);
        assert_eq!(memory.small.available_permits(), SMALL_KIB);
        assert_eq!(memory.large.available_permits(), LARGE_KIB);

        let too_long = memory.translate(answer(MAX_ANSWER_BYTES), Ok).await;
        assert!(matches!(too_long, Err(GatewayError::Upstream(_))));
        assert_eq!(memory.large.available_permits(), LARGE_KIB);
        Ok(())
    }

    #[tokio::test]
    async fn answers_that_do_not_fit_together_all_finish() -> Result<(), Box<dyn std::error::Error>>
    {
        let memory = AnswerMemory::default();
        // All of them start small and grow, so they hold room while they wait for more.
        let all = join_all((0..200).map(|n| {
            let bytes = if n % 2 == 0 { 3 * 1024 * 1024 } else { 1024 };
            let memory = memory.clone();
            async move { memory.translate(answer(bytes), Ok).await.map(drop) }
        }));
        let answers = tokio::time::timeout(SOON, all).await?;
        assert!(answers.iter().all(Result::is_ok));

        // Long ones that wait do not hold up a small one.
        let mut held = Vec::new();
        for _ in 0..2 {
            held.push(reserve(&memory.large, MAX_ANSWER_BYTES).await?);
        }
        let small = try_join_all((0..100).map(|_| memory.translate(answer(1024), Ok)));
        tokio::time::timeout(SOON, small).await??;
        drop(held);
        Ok(())
    }
    #[tokio::test(start_paused = true)]
    async fn a_caller_or_a_provider_that_stalls_gives_its_room_back() -> Result<(), GatewayError> {
        const LONG: usize = 3 * 1024 * 1024;
        let memory = AnswerMemory::default();
        let started = tokio::time::Instant::now();
        // The callers of these never read them, and together they leave too little for another.
        let stalled = [
            memory.translate(answer(LONG), Ok).await?,
            memory.translate(answer(LONG), Ok).await?,
            memory.translate(answer(LONG), Ok).await?,
        ];
        drop(memory.translate(answer(LONG), Ok).await?);
        assert_eq!(started.elapsed(), READING_LIMIT);
        for body in stalled {
            assert!(to_bytes(body, LONG * 2).await.is_err(), "it must break off");
        }

        // Claude may be silent for longer before it answers, and then takes no room.
        let working = |blanks: usize| {
            let blank = Bytes::from(vec![b' '; SMALL_ANSWER_BYTES]);
            stream::iter((0..blanks).map(move |_| Ok(blank.clone()))).then(async |part| {
                tokio::time::sleep(SILENCE_LIMIT * 5).await;
                part
            })
        };
        let slow = join_all([0, 3].map(|blanks| {
            let first = stream::once(tokio::time::sleep(SILENCE_LIMIT * 5));
            let answer = first
                .filter_map(async |()| None)
                .chain(working(blanks))
                .chain(answer(1024));
            memory.translate(answer, Ok)
        }));
        let unused = async {
            tokio::time::sleep(SILENCE_LIMIT * 9).await;
            assert_eq!(memory.small.available_permits(), SMALL_KIB);
            assert_eq!(memory.large.available_permits(), LARGE_KIB);
        };
        let (slow, ()) = tokio::join!(slow, unused);
        assert!(slow.iter().all(Result::is_ok));
        drop(slow);

        let started = tokio::time::Instant::now();
        let halfway = || answer(LONG).chain(stream::pending());
        let stopped = join_all((0..2).map(|_| memory.translate(halfway(), Ok)));
        let next = async {
            tokio::task::yield_now().await;
            memory.translate(answer(LONG), Ok).await
        };
        let (stopped, next) = tokio::join!(stopped, next);
        assert!(stopped.iter().all(Result::is_err));
        drop(next?);
        assert_eq!(started.elapsed(), SILENCE_LIMIT);
        Ok(())
    }
}
