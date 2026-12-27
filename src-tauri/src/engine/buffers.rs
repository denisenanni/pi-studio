//! The bounce buffers as scsynth reports them — scsynth is the only source of truth.
//!
//! One registry per scsynth (a new boot gets a new one, so nothing carries over). A long-lived
//! listener feeds it every OSC reply; `on_reply` is the only place a buffer's state changes, and
//! only on a reply naming that buffer. Bounces reserve ids, send commands, and wait — a wait that
//! times out or is cancelled only ends the wait: ids stay reserved until scsynth confirms
//! `/b_free`, however late, and an abandoned bounce's temp file is deleted only then (buffer
//! commands run in order, so any late `/b_write` has happened by then).
//!
//! Per buffer: `Free → Allocating → Allocated → Open → Freeing → Free`.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use rosc::{OscMessage, OscType};

pub const SLOTS: usize = 16;
pub const BUF_BASE: i32 = 4000;
const NODE_BASE: i32 = 199_950;
/// No message at all from scsynth for this long while a bounce waits: it's dead. (Under heavy
/// CPU load its audio thread stalled for ~20 s and recovered — well below this.)
pub const DEAD_AFTER: Duration = Duration::from_secs(60);
/// While waiting, ask scsynth for `/status` this often — a live server always answers.
pub const PROBE_EVERY: Duration = Duration::from_secs(2);
pub const DEAD_MESSAGE: &str = "Audio engine stopped responding — choose Audio ▸ Restart Audio Engine";
#[cfg(test)]
pub const QUICK_DEAD_AFTER: Duration = Duration::from_millis(300);
pub const ALL_BUSY: &str = "scsynth is still finishing earlier bounces — try again in a moment";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BufState {
    #[default]
    Free,
    /// `/b_alloc` sent.
    Allocating,
    /// Allocated; `/b_write` may be pending.
    Allocated,
    /// The file is open for writing.
    Open,
    /// `/b_free` sent (possibly timetagged ahead).
    Freeing,
}

/// Buffer and node ids of one bounce: buffers 4000–4015, nodes 199 950–199 981 (outside every
/// range the app otherwise uses).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ids { pub buf: i32, pub rec: i32, pub mon: i32 }

impl Ids {
    fn of(slot: usize) -> Self {
        let n = slot as i32;
        Ids { buf: BUF_BASE + n, rec: NODE_BASE + 2 * n, mon: NODE_BASE + 2 * n + 1 }
    }
    fn slot(self) -> usize {
        (self.buf - BUF_BASE) as usize
    }
}

/// How a wait ended, if not with the state it waited for.
#[derive(Debug, Clone, PartialEq)]
pub enum Wait { Cancelled, Fail(String), Timeout(String), Dead }

#[derive(Debug, Default)]
struct Slot {
    state: BufState,
    temp: Option<PathBuf>,
    abandoned: bool,
    failed: Option<String>,
}

#[derive(Debug)]
struct Inner {
    slots: Vec<Slot>,
    last_heard: Instant,
    dead: bool,
}

#[derive(Debug)]
pub struct Registry {
    inner: Mutex<Inner>,
    changed: Condvar,
    dead_after: Duration,
    probe_every: Duration,
}

impl Default for Registry {
    fn default() -> Self {
        Self::new()
    }
}

impl Registry {
    pub fn new() -> Self {
        Self::with_limits(DEAD_AFTER, PROBE_EVERY)
    }

    /// Tests: a short dead limit and probe interval.
    #[cfg(test)]
    pub fn quick() -> Self {
        Self::with_limits(QUICK_DEAD_AFTER, Duration::from_millis(50))
    }

    fn with_limits(dead_after: Duration, probe_every: Duration) -> Self {
        Registry {
            inner: Mutex::new(Inner { slots: (0..SLOTS).map(|_| Slot::default()).collect(), last_heard: Instant::now(), dead: false }),
            changed: Condvar::new(),
            dead_after,
            probe_every,
        }
    }

    /// A free buffer for a bounce writing to `temp` (state → Allocating: send `/b_alloc` next).
    pub fn reserve(&self, temp: PathBuf) -> Result<Ids, String> {
        let mut inner = self.inner.lock().unwrap();
        if inner.dead {
            return Err(DEAD_MESSAGE.into());
        }
        let slot = inner.slots.iter().position(|s| s.state == BufState::Free).ok_or(ALL_BUSY)?;
        inner.slots[slot] = Slot { state: BufState::Allocating, temp: Some(temp), abandoned: false, failed: None };
        Ok(Ids::of(slot))
    }

    /// Give back ids nothing was sent for (e.g. the bounce thread couldn't be started).
    pub fn unreserve(&self, ids: Ids) {
        let mut inner = self.inner.lock().unwrap();
        if inner.slots[ids.slot()].state == BufState::Allocating {
            inner.slots[ids.slot()] = Slot::default();
        }
        self.changed.notify_all();
    }

    /// The bounce sent `/b_free` for these ids (state → Freeing until scsynth confirms).
    pub fn sent_free(&self, ids: Ids) {
        let mut inner = self.inner.lock().unwrap();
        let slot = &mut inner.slots[ids.slot()];
        if slot.state != BufState::Free {
            slot.state = BufState::Freeing;
        }
    }

    /// The bounce gave up: its temp file goes once scsynth confirmed the free (not before — it
    /// may still be open, or a late `/b_write` may still create it).
    pub fn abandon(&self, ids: Ids) {
        let mut inner = self.inner.lock().unwrap();
        let slot = &mut inner.slots[ids.slot()];
        if slot.state == BufState::Free {
            if let Some(t) = slot.temp.take() {
                let _ = std::fs::remove_file(t);
            }
        } else {
            slot.abandoned = true;
        }
    }

    pub fn state(&self, ids: Ids) -> BufState {
        self.inner.lock().unwrap().slots[ids.slot()].state
    }

    pub fn is_dead(&self) -> bool {
        self.inner.lock().unwrap().dead
    }

    /// Every OSC message from scsynth. The only place a buffer's state changes.
    pub fn on_reply(&self, m: &OscMessage) {
        let mut inner = self.inner.lock().unwrap();
        inner.last_heard = Instant::now();
        let Some(OscType::String(cmd)) = m.args.first() else { return };
        // Only a reply naming one of our buffers counts: /done carries it second; a /fail
        // without any buffer number can't be attributed and is ignored.
        let buf = match m.addr.as_str() {
            "/done" => match m.args.get(1) { Some(OscType::Int(b)) => *b, _ => return },
            "/fail" => match m.args.iter().find_map(|a| match a { OscType::Int(b) => Some(*b), _ => None }) { Some(b) => b, None => return },
            _ => return,
        };
        if !(BUF_BASE..BUF_BASE + SLOTS as i32).contains(&buf) {
            return;
        }
        let slot = &mut inner.slots[(buf - BUF_BASE) as usize];
        let failed = m.addr == "/fail";
        match (cmd.as_str(), slot.state) {
            ("/b_alloc", BufState::Allocating) if failed => {
                // Nothing allocated: the buffer is free again; the waiting bounce hears why.
                *slot = Slot { failed: Some(format!("{:?}", m.args)), ..Slot::default() };
            }
            ("/b_alloc", BufState::Allocating) => slot.state = BufState::Allocated,
            ("/b_write", BufState::Allocated) if failed => slot.failed = Some(format!("{:?}", m.args)),
            ("/b_write", BufState::Allocated) => slot.state = BufState::Open,
            ("/b_free", _) => {
                // Everything queued for this buffer has run: free, and an abandoned bounce's temp
                // file (closed now, any late write done) can go.
                if slot.abandoned && let Some(t) = slot.temp.take() {
                    let _ = std::fs::remove_file(t);
                }
                *slot = Slot::default();
            }
            _ => {} // late replies for a buffer that has moved on (e.g. a write after abandon)
        }
        self.changed.notify_all();
    }

    /// Wait until the buffer reaches `target`. Timeout / Cancel / Dead only end the wait — the
    /// state and the reservation stay as they are. `probe` (sends `/status`) runs every
    /// `probe_every`; no message at all for `dead_after` during the wait marks scsynth dead.
    pub fn wait(&self, ids: Ids, target: BufState, timeout: Duration, cancel: &AtomicBool, probe: &dyn Fn()) -> Result<(), Wait> {
        let start = Instant::now();
        let deadline = start + timeout;
        let mut next_probe = start;
        loop {
            let mut inner = self.inner.lock().unwrap();
            let slot = &inner.slots[ids.slot()];
            if slot.state == target {
                return Ok(());
            }
            if let Some(e) = &slot.failed && target != BufState::Free {
                return Err(Wait::Fail(e.clone()));
            }
            if inner.dead {
                return Err(Wait::Dead);
            }
            if cancel.load(Ordering::SeqCst) {
                return Err(Wait::Cancelled);
            }
            let now = Instant::now();
            if now.duration_since(inner.last_heard.max(start)) >= self.dead_after {
                inner.dead = true;
                self.changed.notify_all();
                return Err(Wait::Dead);
            }
            if now >= deadline {
                return Err(Wait::Timeout(format!("buffer {}: no reply (waiting for {target:?})", ids.buf)));
            }
            if now >= next_probe {
                drop(inner);
                probe();
                next_probe = now + self.probe_every;
                continue;
            }
            let left = (deadline - now).min(next_probe - now).min(Duration::from_millis(50));
            let _ = self.changed.wait_timeout(inner, left).unwrap();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::osc::msg;

    fn done(cmd: &str, buf: i32) -> OscMessage { msg("/done", vec![OscType::String(cmd.into()), OscType::Int(buf)]) }
    fn fail(cmd: &str, buf: i32) -> OscMessage { msg("/fail", vec![OscType::String(cmd.into()), OscType::String("err".into()), OscType::Int(buf)]) }
    fn fail_without_buf(cmd: &str) -> OscMessage { msg("/fail", vec![OscType::String(cmd.into()), OscType::String("err".into())]) }
    fn temp(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(".pistudio-reg-{name}-{}.wav", std::process::id()))
    }
    static NO: AtomicBool = AtomicBool::new(false);
    const SHORT: Duration = Duration::from_millis(100);

    #[test]
    fn a_buffer_follows_scsynths_replies_through_its_life() {
        let r = Registry::quick();
        let ids = r.reserve(temp("life")).unwrap();
        assert_eq!(r.state(ids), BufState::Allocating);
        r.on_reply(&done("/b_alloc", ids.buf));
        assert_eq!(r.state(ids), BufState::Allocated);
        r.on_reply(&done("/b_write", ids.buf));
        assert_eq!(r.state(ids), BufState::Open);
        r.sent_free(ids);
        assert_eq!(r.state(ids), BufState::Freeing);
        r.on_reply(&done("/b_free", ids.buf));
        assert_eq!(r.state(ids), BufState::Free);
    }

    #[test]
    fn ids_stay_reserved_through_timeouts_until_scsynth_confirms_the_free() {
        let r = Registry::quick();
        let ids = r.reserve(temp("reserved")).unwrap();
        r.sent_free(ids);
        assert_eq!(r.wait(ids, BufState::Free, SHORT, &NO, &|| r.on_reply(&msg("/status.reply", vec![]))).map_err(|w| matches!(w, Wait::Timeout(_))), Err(true));
        assert_eq!(r.state(ids), BufState::Freeing, "a timeout changed the state");
        for _ in 1..SLOTS {
            assert_ne!(r.reserve(temp("other")).unwrap().buf, ids.buf, "handed out ids scsynth hasn't freed");
        }
        r.on_reply(&fail("/b_free", ids.buf)); // a definite answer, even a /fail, frees it
        assert_eq!(r.state(ids), BufState::Free);
        assert_eq!(r.reserve(temp("again")).unwrap().buf, ids.buf);
    }

    #[test]
    fn replies_for_another_buffer_or_without_a_buffer_change_nothing() {
        let r = Registry::quick();
        let ids = r.reserve(temp("other")).unwrap();
        r.on_reply(&done("/b_alloc", ids.buf + 1));
        r.on_reply(&fail_without_buf("/b_alloc"));
        r.on_reply(&done("/b_close", ids.buf));
        assert_eq!(r.state(ids), BufState::Allocating);
        r.sent_free(ids);
        r.on_reply(&fail_without_buf("/b_free"));
        assert_eq!(r.state(ids), BufState::Freeing);
    }

    #[test]
    fn an_abandoned_bounces_temp_file_goes_only_after_the_confirmed_free() {
        let r = Registry::quick();
        let t = temp("abandoned");
        std::fs::write(&t, b"RIFF").unwrap();
        let ids = r.reserve(t.clone()).unwrap();
        r.on_reply(&done("/b_alloc", ids.buf));
        r.on_reply(&done("/b_write", ids.buf));
        r.sent_free(ids);
        r.abandon(ids);
        assert!(t.exists(), "deleted while scsynth may still have it open");
        r.on_reply(&done("/b_free", ids.buf));
        assert!(!t.exists(), "temp file left after the confirmed free");
    }

    #[test]
    fn a_late_write_after_abandon_still_ends_with_no_temp_file() {
        let r = Registry::quick();
        let t = temp("late");
        let _ = std::fs::remove_file(&t);
        let ids = r.reserve(t.clone()).unwrap();
        r.on_reply(&done("/b_alloc", ids.buf));
        r.sent_free(ids); // cancelled while /b_write was pending; close + free queued behind it
        r.abandon(ids);
        std::fs::write(&t, b"RIFF").unwrap(); // scsynth runs the late /b_write
        r.on_reply(&done("/b_write", ids.buf));
        assert_eq!(r.state(ids), BufState::Freeing, "a late write reopened an abandoned buffer");
        r.on_reply(&done("/b_free", ids.buf));
        assert!(!t.exists());
        assert_eq!(r.state(ids), BufState::Free);
    }

    #[test]
    fn a_completed_bounces_temp_file_is_kept_for_the_rename() {
        let r = Registry::quick();
        let t = temp("kept");
        std::fs::write(&t, b"RIFF").unwrap();
        let ids = r.reserve(t.clone()).unwrap();
        r.sent_free(ids);
        r.on_reply(&done("/b_free", ids.buf));
        assert!(t.exists());
        let _ = std::fs::remove_file(t);
    }

    #[test]
    fn failures_reach_the_waiting_bounce() {
        let r = Registry::quick();
        let ids = r.reserve(temp("fail")).unwrap();
        r.on_reply(&done("/b_alloc", ids.buf));
        r.on_reply(&fail("/b_write", ids.buf));
        assert_eq!(r.wait(ids, BufState::Open, SHORT, &NO, &|| {}).map_err(|w| matches!(w, Wait::Fail(_))), Err(true));
        let b = r.reserve(temp("fail2")).unwrap();
        r.on_reply(&fail("/b_alloc", b.buf));
        assert_eq!(r.state(b), BufState::Free, "a failed alloc holds no buffer");
    }

    #[test]
    fn all_busy_or_dead_refuses_and_a_new_registry_starts_clean() {
        let r = Registry::quick();
        for _ in 0..SLOTS {
            r.reserve(temp("busy")).unwrap();
        }
        assert_eq!(r.reserve(temp("x")), Err(ALL_BUSY.into()));
        let fresh = Registry::quick(); // a new scsynth booted
        assert!(fresh.reserve(temp("y")).is_ok());
        assert!(!fresh.is_dead());
    }

    #[test]
    fn cancel_and_timeout_only_end_the_wait() {
        let r = Registry::quick();
        let ids = r.reserve(temp("cancel")).unwrap();
        let cancel = AtomicBool::new(true);
        assert_eq!(r.wait(ids, BufState::Allocated, Duration::from_secs(5), &cancel, &|| {}), Err(Wait::Cancelled));
        assert_eq!(r.state(ids), BufState::Allocating);
    }

    #[test]
    fn an_unanswered_status_probe_marks_scsynth_dead() {
        let r = Registry::quick();
        let ids = r.reserve(temp("dead")).unwrap();
        let probes = std::sync::atomic::AtomicU32::new(0);
        let t = Instant::now();
        let w = r.wait(ids, BufState::Allocated, Duration::from_secs(5), &NO, &|| { probes.fetch_add(1, Ordering::SeqCst); });
        assert_eq!(w, Err(Wait::Dead));
        assert!(t.elapsed() >= QUICK_DEAD_AFTER && t.elapsed() < QUICK_DEAD_AFTER * 3, "dead after {:?}", t.elapsed());
        assert!(probes.load(Ordering::SeqCst) >= 2, "scsynth was never asked");
        assert!(r.is_dead());
        assert_eq!(r.reserve(temp("after")), Err(DEAD_MESSAGE.into()));
    }

    #[test]
    fn an_answered_status_probe_keeps_scsynth_alive() {
        let r = Registry::quick();
        let ids = r.reserve(temp("alive")).unwrap();
        // scsynth answers every probe (but never confirms the alloc): a plain timeout, not dead.
        let w = r.wait(ids, BufState::Allocated, QUICK_DEAD_AFTER * 3, &NO, &|| r.on_reply(&msg("/status.reply", vec![])));
        assert!(matches!(w, Err(Wait::Timeout(_))), "got {w:?}");
        assert!(!r.is_dead());
    }
}
