//! Audio golden test: render a short fixture song offline with scsynth (`-N`, non-realtime) from
//! exactly the messages the app would send — the frontend's mixer setup (captured by Vitest into
//! `tests/fixtures/golden.song.json`) plus the Rust sequencer's timed notes — and compare the WAV to
//! a committed reference. Catches "it still plays, but it sounds different".
//!
//! Update the reference after an intentional sound change: `npm run test:audio:update`.

use std::path::PathBuf;

use super::testaudio::{compare, envelope, fixture, read_wav, render, root};

fn reference() -> PathBuf { root().join("tests/golden/golden-2bars.wav") }
fn golden() -> super::testaudio::Fixture { fixture("golden.song.json") }

#[test]
fn golden_two_bars_sound_like_the_reference() {
    let wav = render(golden(), "check");
    if std::env::var("PISTUDIO_UPDATE_GOLDEN").is_ok() {
        std::fs::create_dir_all(reference().parent().unwrap()).unwrap();
        std::fs::copy(&wav, reference()).unwrap();
        eprintln!("updated {}", reference().display());
        return;
    }
    assert!(reference().exists(), "no reference yet — run `npm run test:audio:update`");
    let problems = compare(&envelope(&read_wav(&wav)), &envelope(&read_wav(&reference())));
    assert!(problems.is_empty(), "render differs from {} ({} windows):\n{}", reference().display(), problems.len(), problems.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn golden_render_is_deterministic() {
    let (a, b) = (read_wav(&render(golden(), "a")), read_wav(&render(golden(), "b")));
    assert_eq!(a.len(), b.len());
    assert!(compare(&envelope(&a), &envelope(&b)).is_empty(), "two renders of the same song differ");
}
