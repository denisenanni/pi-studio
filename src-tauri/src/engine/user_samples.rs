//! User samples in scsynth buffers, loaded on demand and freed again.
//!
//! A load is: a barrier (`/sync`, answered by `/synced` once the server has taken every command before
//! it, so the replies to earlier commands have come in), `/b_allocRead`, its `/done` (or `/fail`), then
//! `/b_query` for the facts. Buffer numbers are never reused within one scsynth, so a late `/done` for an
//! old load cannot match a new buffer.
//!
//! Known limit: scsynth's `/fail` for `/b_allocRead` names the command but not the buffer. A `/fail`
//! that arrives after its load has timed out can therefore fail the next load once. That load reports the
//! error (it never plays the wrong sample), and a retry loads it.
//!
//! Nothing here holds the link's lock while it waits: the caller hands over a sender and a receiver.

use std::sync::atomic::{AtomicI32, Ordering};
use std::time::{Duration, Instant};

use std::sync::mpsc::Receiver;

use rosc::{OscMessage, OscType};
use serde::Serialize;

use super::osc::{msg, OscSender};

/// The first buffer for user samples. Bundled samples use 0–205 and the bounce buffers start at
/// `buffers::BUF_BASE`.
pub const FIRST_BUFNUM: i32 = 1000;
pub const END_BUFNUM: i32 = super::buffers::BUF_BASE;
/// How long a load may take, end to end, before it is given up.
pub const LOAD_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct BufferFacts {
    pub frames: i32,
    pub channels: i32,
    pub sample_rate: f32,
}

/// A sample in the engine: its buffer and what scsynth reports about it.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct LoadedSample {
    pub bufnum: i32,
    #[serde(flatten)]
    pub facts: BufferFacts,
}

/// The app's link to scsynth: a cloned send socket, and a receiver subscribed before the first send.
pub struct LinkIo {
    pub sender: OscSender,
    pub rx: Receiver<OscMessage>,
}

impl Io for LinkIo {
    fn send(&self, m: OscMessage) -> Result<(), String> {
        self.sender.send(m)
    }

    fn recv(&self, timeout: Duration) -> Option<OscMessage> {
        self.rx.recv_timeout(timeout).ok()
    }
}

/// What a load needs from the link: send a message, and take the next incoming one.
pub trait Io {
    fn send(&self, m: OscMessage) -> Result<(), String>;
    /// The next incoming message, or None when `timeout` passes first or the link is gone.
    fn recv(&self, timeout: Duration) -> Option<OscMessage>;
}

/// Hands out buffer numbers, each one once per scsynth.
/// Numbers come back through `release` only once their buffer is freed. A number is never released
/// while a load of it may still answer: a timed-out load keeps its number out of the pool.
pub struct Buffers {
    next: i32,
    released: Vec<i32>,
}

impl Default for Buffers {
    fn default() -> Self {
        Self { next: FIRST_BUFNUM, released: Vec::new() }
    }
}

impl Buffers {
    pub fn allocate(&mut self) -> Result<i32, String> {
        if let Some(b) = self.released.pop() {
            return Ok(b);
        }
        if self.next >= END_BUFNUM {
            return Err("the engine has no sample buffers left; restart the engine".into());
        }
        let b = self.next;
        self.next += 1;
        Ok(b)
    }

    /// Puts `bufnum` back after its buffer was freed on the server.
    pub fn release(&mut self, bufnum: i32) {
        self.released.push(bufnum);
    }
}

/// Waits for the first message `pick` accepts, skipping the others. None when the deadline passes.
fn await_reply<T>(io: &dyn Io, deadline: Instant, mut pick: impl FnMut(&OscMessage) -> Option<Result<T, String>>) -> Option<Result<T, String>> {
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return None;
        }
        let m = io.recv(left)?;
        if let Some(r) = pick(&m) {
            return Some(r);
        }
    }
}

/// Every reply to the earlier commands is in by the time `/synced` for this id arrives.
fn barrier(io: &dyn Io, deadline: Instant) -> Result<(), String> {
    static NEXT_ID: AtomicI32 = AtomicI32::new(1);
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    io.send(msg("/sync", vec![OscType::Int(id)]))?;
    await_reply(io, deadline, |m| (m.addr == "/synced" && m.args.first() == Some(&OscType::Int(id))).then_some(Ok(())))
        .unwrap_or_else(|| Err("the sound engine is not answering".into()))
}

fn reason(rest: &[OscType]) -> String {
    rest.iter()
        .filter_map(|a| match a {
            OscType::String(s) => Some(s.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Loads the file at `path` into buffer `bufnum` and returns its facts. `timeout` is for the whole load,
/// all three steps together. On any failure after the buffer was allocated, the buffer is freed again.
pub fn load(io: &dyn Io, bufnum: i32, path: &str, timeout: Duration) -> Result<BufferFacts, String> {
    let deadline = Instant::now() + timeout;
    barrier(io, deadline)?;
    io.send(msg("/b_allocRead", vec![OscType::Int(bufnum), OscType::String(path.to_string())]))?;
    let allocated = await_reply(io, deadline, |m| match (m.addr.as_str(), m.args.as_slice()) {
        ("/done", [OscType::String(c), OscType::Int(b), ..]) if c == "/b_allocRead" && *b == bufnum => Some(Ok(())),
        ("/fail", [OscType::String(c), rest @ ..]) if c == "/b_allocRead" => {
            Some(Err(format!("could not load {path}: {}", reason(rest))))
        }
        _ => None,
    });
    match allocated {
        Some(Ok(())) => {}
        // The server refused the file: nothing was allocated.
        Some(Err(e)) => return Err(e),
        None => {
            // Still possibly loading: ask the server to drop it, and never reuse the number.
            let _ = free(io, bufnum);
            return Err(format!("timed out loading {path}"));
        }
    }
    query(io, bufnum, deadline).inspect_err(|_| {
        let _ = free(io, bufnum);
    })
}

fn query(io: &dyn Io, bufnum: i32, deadline: Instant) -> Result<BufferFacts, String> {
    io.send(msg("/b_query", vec![OscType::Int(bufnum)]))?;
    await_reply(io, deadline, |m| match (m.addr.as_str(), m.args.as_slice()) {
        ("/b_info", [OscType::Int(b), OscType::Int(frames), OscType::Int(channels), OscType::Float(sample_rate), ..]) if *b == bufnum => {
            Some(Ok(BufferFacts { frames: *frames, channels: *channels, sample_rate: *sample_rate }))
        }
        ("/fail", [OscType::String(c), rest @ ..]) if c == "/b_query" => Some(Err(format!("could not read buffer {bufnum}: {}", reason(rest)))),
        _ => None,
    })
    .unwrap_or_else(|| Err(format!("timed out reading buffer {bufnum}")))
}

/// Frees a buffer. Sent without waiting: the caller has nothing to do with a failure to free.
pub fn free(io: &dyn Io, bufnum: i32) -> Result<(), String> {
    io.send(msg("/b_free", vec![OscType::Int(bufnum)]))
}

#[cfg(test)]
pub mod fake {
    //! A scripted scsynth: every command it is sent gets the replies the script gives, each after a delay
    //! (so late, repeated, wrong or missing replies are easy to write down).
    use std::sync::mpsc::{channel, Receiver, Sender};
    use std::sync::Mutex;
    use std::time::Duration;

    use rosc::{OscMessage, OscType};

    use super::{Io, msg};

    pub type Script = Box<dyn Fn(&OscMessage) -> Vec<(Duration, OscMessage)> + Send + Sync>;

    pub struct Fake {
        tx: Sender<OscMessage>,
        rx: Mutex<Receiver<OscMessage>>,
        sent: Mutex<Vec<OscMessage>>,
        script: Script,
        /// When set, every send fails with this error (a failed connect).
        down: Option<String>,
    }

    impl Fake {
        pub fn new(script: Script) -> Self {
            let (tx, rx) = channel();
            Self { tx, rx: Mutex::new(rx), sent: Mutex::new(Vec::new()), script, down: None }
        }

        pub fn down(error: &str) -> Self {
            let mut f = Self::new(Box::new(|_| Vec::new()));
            f.down = Some(error.to_string());
            f
        }

        pub fn sent(&self) -> Vec<OscMessage> {
            self.sent.lock().unwrap().clone()
        }
    }

    impl Io for Fake {
        fn send(&self, m: OscMessage) -> Result<(), String> {
            if let Some(e) = &self.down {
                return Err(e.clone());
            }
            let replies = (self.script)(&m);
            self.sent.lock().unwrap().push(m);
            for (delay, reply) in replies {
                let tx = self.tx.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(delay);
                    let _ = tx.send(reply);
                });
            }
            Ok(())
        }

        fn recv(&self, timeout: Duration) -> Option<OscMessage> {
            self.rx.lock().unwrap().recv_timeout(timeout).ok()
        }
    }

    /// The replies a healthy scsynth gives to a load of `bufnum` with `frames` frames.
    pub fn healthy(bufnum: i32, frames: i32, channels: i32) -> Script {
        Box::new(move |m| {
            let now = Duration::ZERO;
            match m.addr.as_str() {
                "/sync" => vec![(now, msg("/synced", m.args.clone()))],
                "/b_allocRead" => vec![(now, done(bufnum))],
                "/b_query" => vec![(now, info(bufnum, frames, channels))],
                _ => vec![],
            }
        })
    }

    pub fn done(bufnum: i32) -> OscMessage {
        msg("/done", vec![OscType::String("/b_allocRead".into()), OscType::Int(bufnum)])
    }

    pub fn fail(cmd: &str, why: &str) -> OscMessage {
        msg("/fail", vec![OscType::String(cmd.into()), OscType::String(why.into())])
    }

    pub fn info(bufnum: i32, frames: i32, channels: i32) -> OscMessage {
        msg(
            "/b_info",
            vec![OscType::Int(bufnum), OscType::Int(frames), OscType::Int(channels), OscType::Float(44_100.0)],
        )
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::fake::{self, Fake};
    use super::*;

    const T: Duration = Duration::from_millis(300);

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn a_healthy_load_returns_the_facts_of_its_buffer() {
        let io = Fake::new(fake::healthy(1000, 88_200, 2));
        let facts = load(&io, 1000, "/x/a.wav", T).unwrap();
        assert_eq!(facts, BufferFacts { frames: 88_200, channels: 2, sample_rate: 44_100.0 });
        let sent: Vec<_> = io.sent().iter().map(|m| m.addr.clone()).collect();
        assert_eq!(sent, vec!["/sync", "/b_allocRead", "/b_query"]);
    }

    #[test]
    fn a_late_reply_inside_the_timeout_is_taken() {
        let io = Fake::new(Box::new(|m| match m.addr.as_str() {
            "/sync" => vec![(ms(0), msg("/synced", m.args.clone()))],
            "/b_allocRead" => vec![(ms(120), fake::done(1000))],
            "/b_query" => vec![(ms(130), fake::info(1000, 5, 1))],
            _ => vec![],
        }));
        assert_eq!(load(&io, 1000, "/x/a.wav", Duration::from_secs(2)).unwrap().frames, 5);
    }

    #[test]
    fn a_reply_that_comes_twice_is_taken_once_and_does_not_leak_into_the_next_load() {
        let io = Fake::new(Box::new(|m| match m.addr.as_str() {
            "/sync" => vec![(ms(0), msg("/synced", m.args.clone()))],
            // Each /done comes twice; the second copy arrives late.
            "/b_allocRead" if m.args.first() == Some(&OscType::Int(1000)) => vec![(ms(0), fake::done(1000)), (ms(60), fake::done(1000))],
            "/b_allocRead" => vec![(ms(0), fake::done(1001))],
            "/b_query" if m.args == vec![OscType::Int(1000)] => vec![(ms(0), fake::info(1000, 10, 1))],
            "/b_query" => vec![(ms(0), fake::info(1001, 20, 2))],
            _ => vec![],
        }));
        assert_eq!(load(&io, 1000, "/x/a.wav", T).unwrap().frames, 10);
        // The second copy is still on its way when the next load starts.
        let next = load(&io, 1001, "/x/b.wav", T).unwrap();
        assert_eq!((next.frames, next.channels), (20, 2));
    }

    #[test]
    fn a_done_for_another_buffer_is_ignored_and_the_load_times_out_and_frees_its_buffer() {
        let io = Fake::new(Box::new(|m| match m.addr.as_str() {
            "/sync" => vec![(ms(0), msg("/synced", m.args.clone()))],
            "/b_allocRead" => vec![(ms(0), fake::done(1001))],
            _ => vec![],
        }));
        let started = Instant::now();
        let err = load(&io, 1000, "/x/a.wav", T).unwrap_err();
        assert!(err.contains("timed out loading"), "{err}");
        assert!(started.elapsed() >= T, "gave up early");
        let sent: Vec<_> = io.sent().iter().map(|m| (m.addr.clone(), m.args.clone())).collect();
        assert!(sent.contains(&("/b_free".into(), vec![OscType::Int(1000)])), "{sent:?}");
    }

    #[test]
    fn a_reply_that_never_comes_times_out_within_the_limit() {
        let io = Fake::new(Box::new(|m| match m.addr.as_str() {
            "/sync" => vec![(ms(0), msg("/synced", m.args.clone()))],
            _ => vec![],
        }));
        let started = Instant::now();
        let err = load(&io, 1000, "/x/a.wav", T).unwrap_err();
        assert!(err.contains("timed out loading"), "{err}");
        assert!(started.elapsed() < T * 3, "waited {:?}", started.elapsed());
    }

    #[test]
    fn a_fail_for_the_load_says_why_and_is_not_a_timeout() {
        let io = Fake::new(Box::new(|m| match m.addr.as_str() {
            "/sync" => vec![(ms(0), msg("/synced", m.args.clone()))],
            "/b_allocRead" => vec![(ms(0), fake::fail("/b_allocRead", "file not found"))],
            _ => vec![],
        }));
        let started = Instant::now();
        let err = load(&io, 1000, "/x/a.wav", Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("file not found") && err.contains("/x/a.wav"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(2), "waited for the timeout");
    }

    #[test]
    fn an_engine_that_does_not_answer_the_barrier_is_refused_before_anything_is_loaded() {
        let io = Fake::new(Box::new(|_| vec![]));
        let err = load(&io, 1000, "/x/a.wav", T).unwrap_err();
        assert!(err.contains("not answering"), "{err}");
        assert!(io.sent().iter().all(|m| m.addr != "/b_allocRead"), "a load was sent to a silent engine");
    }

    #[test]
    fn the_timeout_covers_the_whole_load_not_each_step() {
        // Each of the three steps is answered at 130 ms; the load has 300 ms in all, so it must give up.
        let io = Fake::new(Box::new(|m| match m.addr.as_str() {
            "/sync" => vec![(ms(130), msg("/synced", m.args.clone()))],
            "/b_allocRead" => vec![(ms(130), fake::done(1000))],
            "/b_query" => vec![(ms(130), fake::info(1000, 5, 1))],
            _ => vec![],
        }));
        let started = Instant::now();
        let err = load(&io, 1000, "/x/a.wav", T).unwrap_err();
        assert!(err.contains("timed out"), "{err}");
        assert!(started.elapsed() < T * 2, "three steps each got the full timeout: {:?}", started.elapsed());
    }

    #[test]
    fn a_failed_connect_is_an_error_and_nothing_waits() {
        let io = Fake::down("send failed: connection refused");
        let started = Instant::now();
        let err = load(&io, 1000, "/x/a.wav", Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("connection refused"), "{err}");
        assert!(started.elapsed() < Duration::from_millis(100));
    }

    #[test]
    fn a_late_fail_from_a_timed_out_load_can_fail_the_next_one_but_never_gives_it_the_wrong_buffer() {
        // Load 1000 times out; its /fail arrives during load 1001. Load 1001 must report an error or its
        // own facts, never 1000's.
        let io = Fake::new(Box::new(|m| match m.addr.as_str() {
            "/sync" => vec![(ms(0), msg("/synced", m.args.clone()))],
            "/b_allocRead" if m.args.first() == Some(&OscType::Int(1000)) => vec![(ms(250), fake::fail("/b_allocRead", "late"))],
            "/b_allocRead" => vec![(ms(0), fake::done(1001))],
            "/b_query" => vec![(ms(0), fake::info(1001, 7, 1))],
            _ => vec![],
        }));
        assert!(load(&io, 1000, "/x/a.wav", ms(100)).is_err());
        match load(&io, 1001, "/x/b.wav", Duration::from_secs(1)) {
            Ok(f) => assert_eq!(f.frames, 7, "the next load got another buffer's facts"),
            Err(e) => assert!(e.contains("late"), "{e}"),
        }
    }

    #[test]
    fn buffers_are_never_handed_out_twice_and_run_out_before_the_bounce_buffers() {
        let mut b = Buffers::default();
        let first = b.allocate().unwrap();
        let second = b.allocate().unwrap();
        assert_eq!((first, second), (FIRST_BUFNUM, FIRST_BUFNUM + 1));
        let mut last = second;
        while let Ok(n) = b.allocate() {
            assert!(n > last, "a number came back");
            last = n;
        }
        assert_eq!(last, END_BUFNUM - 1);
        assert!(b.allocate().unwrap_err().contains("restart"));
    }
}
