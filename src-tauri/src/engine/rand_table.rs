//! Sonic Pi's random table (`etc/buffers/rand-stream.wav`), read for dev playback only.
//!
//! Its licence is not settled (TODO.md, Code regions), so it is never bundled. `scripts/extract-rand-table.sh`
//! copies it from the cached Sonic Pi DMG to `.engine-cache/` (git-ignored), and only debug builds read it.
//! When it is missing, nothing substitutes other numbers: the caller gets an error.
#![allow(dead_code)]

use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Values in Sonic Pi's random stream (`SPRand`, core.rb: 441000).
pub const FRAMES: usize = 441_000;
pub const FILE_NAME: &str = "rand-stream.wav";
/// Size of the table file in bytes (16-bit mono, 441000 frames, 44-byte header).
pub const TABLE_BYTES: usize = 882_044;

const HINT: &str = "run scripts/extract-rand-table.sh (it reads the cached Sonic Pi DMG)";

/// The installed Sonic Pi app, and where its table sits inside the app bundle.
const SONIC_PI_APP: &str = "Sonic Pi.app";
const TABLE_IN_APP: &str = "Contents/Resources/etc/buffers/rand-stream.wav";
/// SHA-256 of the table in Sonic Pi 4.6.0 (the same pin as scripts/extract-rand-table.sh). Any other file is not used.
pub const TABLE_SHA256: &str = "e74bff97bc3a613ed6593b16aca1082ee77fc4e3cd20bf6b2d148e776e46b864";
/// What the app says when no usable table is installed (also the message the user sees).
pub const MISSING_MESSAGE: &str = "Random functions need Sonic Pi installed on this Mac";

/// Decode a mono 16-bit PCM WAV into floats: value / 32768, as WaveFile does (buffer.rb:200).
pub fn decode_mono16(bytes: &[u8]) -> Result<Vec<f64>, String> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a WAV file".into());
    }
    let mut fmt: Option<(u16, u16, u16)> = None; // (format tag, channels, bits)
    let mut pos = 12;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let len = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body = pos + 8;
        let end = body.saturating_add(len).min(bytes.len());
        if id == b"fmt " && end - body >= 16 {
            let u16_at = |i: usize| u16::from_le_bytes([bytes[body + i], bytes[body + i + 1]]);
            fmt = Some((u16_at(0), u16_at(2), u16_at(14)));
        } else if id == b"data" {
            let (tag, channels, bits) = fmt.ok_or("data before fmt")?;
            if !(tag == 1 && channels == 1 && bits == 16) {
                return Err(format!("not 16-bit PCM mono (format {tag}, {channels} channels, {bits} bits)"));
            }
            let (samples, _) = bytes[body..end].as_chunks::<2>();
            return Ok(samples.iter().map(|b| i16::from_le_bytes(*b) as f64 / 32768.0).collect());
        }
        pos = body.saturating_add(len + (len & 1)); // chunks are padded to an even length
    }
    Err("no data chunk".into())
}

/// Load and check the table at `path`: a missing file, a wrong format or a wrong length is an error.
pub fn load_from(path: &Path) -> Result<Vec<f64>, String> {
    let bytes = std::fs::read(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!("random table missing ({}): {HINT}", path.display())
        } else {
            format!("{}: {e}", path.display())
        }
    })?;
    let values = decode_mono16(&bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    if values.len() != FRAMES {
        return Err(format!("{}: {} values, expected {FRAMES}", path.display(), values.len()));
    }
    Ok(values)
}

fn is_table_copy(path: &Path) -> bool {
    let named = path.file_name().is_some_and(|n| n == FILE_NAME);
    let wav = path.extension().is_some_and(|x| x.eq_ignore_ascii_case("wav"));
    named || (wav && std::fs::metadata(path).is_ok_and(|m| m.len() == TABLE_BYTES as u64))
}

/// Where the cached table lives, under `manifest_dir` (src-tauri).
pub fn cached_path(manifest_dir: &Path) -> PathBuf {
    manifest_dir.join("../.engine-cache").join(FILE_NAME)
}

/// The cached table, for dev runs (debug builds).
pub fn load_dev(manifest_dir: &Path) -> Result<Vec<f64>, String> {
    load_from(&cached_path(manifest_dir))
}

/// Where an installed Sonic Pi's table may be: in /Applications, then in the user's ~/Applications.
pub fn installed_candidates(home: Option<&Path>) -> Vec<PathBuf> {
    let mut apps = vec![PathBuf::from("/Applications")];
    if let Some(h) = home {
        apps.push(h.join("Applications"));
    }
    apps.into_iter().map(|a| a.join(SONIC_PI_APP).join(TABLE_IN_APP)).collect()
}

/// Decode a table file if it is exactly the pinned one (its SHA-256) and has the table's shape.
pub fn check_table_bytes(bytes: &[u8], expected_sha256: &str) -> Result<Vec<f64>, String> {
    let hex: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    if hex != expected_sha256 {
        return Err(format!("sha256 {hex} is not the pinned table"));
    }
    let values = decode_mono16(bytes)?;
    if values.len() != FRAMES {
        return Err(format!("{} values, expected {FRAMES}", values.len()));
    }
    Ok(values)
}

/// Read the table from the first candidate that is there and matches. Read-only: nothing is copied or written.
/// A candidate that is missing, unreadable or not the pinned file is skipped (the reason goes to stderr), and
/// when none is usable the error is MISSING_MESSAGE.
pub fn load_installed_from(candidates: &[PathBuf], expected_sha256: &str) -> Result<Vec<f64>, String> {
    for c in candidates {
        match std::fs::read(c) {
            Ok(bytes) => match check_table_bytes(&bytes, expected_sha256) {
                Ok(values) => return Ok(values),
                Err(why) => eprintln!("[random table] {}: {why}", c.display()),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => eprintln!("[random table] {}: {e}", c.display()),
        }
    }
    Err(MISSING_MESSAGE.into())
}

/// The table in the installed Sonic Pi (release builds), checked against the pinned hash.
pub fn load_installed(home: Option<&Path>) -> Result<Vec<f64>, String> {
    load_installed_from(&installed_candidates(home), TABLE_SHA256)
}

/// The table this build uses: the cached copy in a debug build, the installed Sonic Pi's in a release build.
pub fn load_for_build(manifest_dir: &Path, home: Option<&Path>) -> Result<Vec<f64>, String> {
    if cfg!(debug_assertions) {
        load_dev(manifest_dir)
    } else {
        load_installed(home)
    }
}

/// Every file that is the table under `dirs` (recursively): named `rand-stream.wav`, or any `.wav`
/// of the table's size. The release guard refuses any. Symlinks are not followed, so a loop can't hang it.
pub fn table_copies_in(dirs: &[&Path]) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut todo: Vec<PathBuf> = dirs.iter().map(|d| d.to_path_buf()).collect();
    while let Some(dir) = todo.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            let path = e.path();
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_dir() {
                todo.push(path);
            } else if (kind.is_file() || kind.is_symlink()) && is_table_copy(&path) {
                // A symlink counts by what it points to (`is_table_copy` follows it). Links to folders
                // are not entered, so a link loop cannot hang the scan.
                found.push(path);
            }
        }
    }
    found.sort();
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A RIFF/WAVE file with the given format tag, channels, bits and sample bytes.
    fn wav(format: u16, channels: u16, bits: u16, data: &[u8]) -> Vec<u8> {
        let mut v = Vec::new();
        v.extend_from_slice(b"RIFF");
        v.extend_from_slice(&((36 + data.len()) as u32).to_le_bytes());
        v.extend_from_slice(b"WAVEfmt ");
        v.extend_from_slice(&16u32.to_le_bytes());
        v.extend_from_slice(&format.to_le_bytes());
        v.extend_from_slice(&channels.to_le_bytes());
        v.extend_from_slice(&44_100u32.to_le_bytes());
        let block = channels as u32 * bits as u32 / 8;
        v.extend_from_slice(&(44_100 * block).to_le_bytes());
        v.extend_from_slice(&(block as u16).to_le_bytes());
        v.extend_from_slice(&bits.to_le_bytes());
        v.extend_from_slice(b"data");
        v.extend_from_slice(&(data.len() as u32).to_le_bytes());
        v.extend_from_slice(data);
        v
    }

    fn pcm16(values: &[i16]) -> Vec<u8> {
        values.iter().flat_map(|v| v.to_le_bytes()).collect()
    }

    fn unique_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("pistudio-rand-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn decodes_16_bit_pcm_as_value_over_32768_for_both_signs() {
        let v = decode_mono16(&wav(1, 1, 16, &pcm16(&[0, 16_384, -16_384, -32_768, 32_767]))).unwrap();
        assert_eq!(v, vec![0.0, 0.5, -0.5, -1.0, 32_767.0 / 32_768.0]);
    }

    #[test]
    fn refuses_formats_it_does_not_read_with_the_reason() {
        assert!(decode_mono16(b"not a wav").unwrap_err().contains("not a WAV"));
        assert!(decode_mono16(&wav(1, 2, 16, &pcm16(&[1, 2]))).unwrap_err().contains("mono"));
        assert!(decode_mono16(&wav(1, 1, 24, &[0; 6])).unwrap_err().contains("16-bit"));
        assert!(decode_mono16(&wav(3, 1, 32, &[0; 4])).unwrap_err().contains("16-bit"));
    }

    #[test]
    fn a_missing_file_says_how_to_get_it() {
        let err = load_from(Path::new("/nonexistent/rand-stream.wav")).unwrap_err();
        assert!(err.contains("missing"), "{err}");
        assert!(err.contains("scripts/extract-rand-table.sh"), "{err}");
    }

    #[test]
    fn a_table_of_the_wrong_length_is_an_error() {
        let dir = unique_dir("short");
        let p = dir.join(FILE_NAME);
        std::fs::write(&p, wav(1, 1, 16, &pcm16(&[0; 10]))).unwrap();
        let err = load_from(&p).unwrap_err();
        assert!(err.contains("expected 441000"), "{err}");
    }

    #[test]
    fn a_table_of_the_right_length_loads() {
        let dir = unique_dir("full");
        let p = dir.join(FILE_NAME);
        std::fs::write(&p, wav(1, 1, 16, &pcm16(&vec![1i16; FRAMES]))).unwrap();
        assert_eq!(load_from(&p).unwrap().len(), FRAMES);
    }

    #[test]
    fn finds_a_copy_renamed_to_any_wav_of_the_table_size() {
        let root = unique_dir("renamed");
        std::fs::write(root.join("table.wav"), vec![0u8; TABLE_BYTES]).unwrap();
        std::fs::write(root.join("short.wav"), vec![0u8; 100]).unwrap();
        assert_eq!(table_copies_in(&[&root]), vec![root.join("table.wav")]);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_loop_in_a_bundled_folder_does_not_hang_the_scan() {
        let root = unique_dir("loop");
        std::os::unix::fs::symlink(&root, root.join("back")).unwrap();
        std::fs::write(root.join(FILE_NAME), b"x").unwrap();
        assert_eq!(table_copies_in(&[&root]), vec![root.join(FILE_NAME)]);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_to_the_table_in_a_bundled_folder_is_a_copy() {
        // The table itself sits outside the bundled folder; the folder only holds a link to it.
        let outside = unique_dir("link-target");
        let target = outside.join("table.wav");
        std::fs::write(&target, vec![0u8; TABLE_BYTES]).unwrap();
        let root = unique_dir("link");
        std::os::unix::fs::symlink(&target, root.join("pick.wav")).unwrap();
        std::os::unix::fs::symlink(&target, root.join(FILE_NAME)).unwrap();
        assert_eq!(table_copies_in(&[&root]), vec![root.join("pick.wav"), root.join(FILE_NAME)]);
    }

    #[test]
    fn finds_copies_of_the_table_in_bundled_folders_and_ignores_other_files() {
        let root = unique_dir("guard");
        std::fs::create_dir_all(root.join("sub/deeper")).unwrap();
        std::fs::write(root.join("sub/deeper").join(FILE_NAME), b"x").unwrap();
        std::fs::write(root.join("other.wav"), b"x").unwrap();
        std::fs::write(root.join("sub/rand-stream-pink.wav"), b"x").unwrap();
        let missing = root.join("not-there");
        let found = table_copies_in(&[&root, &missing]);
        assert_eq!(found, vec![root.join("sub/deeper").join(FILE_NAME)]);
    }

    /// Dev check: the table in `.engine-cache` (after `npm run extract-rand-table`) reads as Sonic Pi's
    /// WaveFile does. The values are from Sonic Pi 4.6.0's own Ruby (wavefile-0.8.1) on the same file.
    /// Run with `cargo test cached_table_matches_sonic_pi_reference -- --ignored`.
    #[test]
    #[ignore = "needs .engine-cache/rand-stream.wav (npm run extract-rand-table)"]
    fn cached_table_matches_sonic_pi_reference() {
        let v = load_dev(Path::new(env!("CARGO_MANIFEST_DIR"))).unwrap();
        assert_eq!(v[0], 0.576446533203125);
        assert_eq!(v[1], 0.75006103515625);
        assert_eq!(v[FRAMES - 1], REFERENCE_LAST);
    }

    const REFERENCE_LAST: f64 = 0.472686767578125;

    /// A full-size table file (every value 1) and its SHA-256, as the check computes it.
    fn table_file() -> (Vec<u8>, String) {
        let bytes = wav(1, 1, 16, &pcm16(&vec![1i16; FRAMES]));
        let hex = sha2::Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
        (bytes, hex)
    }

    fn dir_listing(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn the_installed_table_is_looked_up_in_applications_then_the_users_applications() {
        let got = installed_candidates(Some(Path::new("/Users/me")));
        assert_eq!(got, vec![
            PathBuf::from("/Applications/Sonic Pi.app/Contents/Resources/etc/buffers/rand-stream.wav"),
            PathBuf::from("/Users/me/Applications/Sonic Pi.app/Contents/Resources/etc/buffers/rand-stream.wav"),
        ]);
        assert_eq!(installed_candidates(None).len(), 1);
    }

    #[test]
    fn an_installed_table_with_the_pinned_hash_loads_and_is_read_only() {
        let root = unique_dir("installed-ok");
        let (bytes, hex) = table_file();
        let p = root.join("rand-stream.wav");
        std::fs::write(&p, &bytes).unwrap();
        let before = dir_listing(&root);
        let v = load_installed_from(std::slice::from_ref(&p), &hex).unwrap();
        assert_eq!(v.len(), FRAMES);
        assert_eq!(dir_listing(&root), before, "nothing may be written next to the installed table");
        assert_eq!(std::fs::read(&p).unwrap(), bytes, "the installed table is not changed");
    }

    #[test]
    fn a_table_that_does_not_match_the_pinned_hash_counts_as_missing() {
        let root = unique_dir("installed-bad");
        let (bytes, _) = table_file();
        let p = root.join("rand-stream.wav");
        std::fs::write(&p, &bytes).unwrap();
        let err = load_installed_from(std::slice::from_ref(&p), &"0".repeat(64)).unwrap_err();
        assert_eq!(err, MISSING_MESSAGE);
        assert_eq!(dir_listing(&root), vec!["rand-stream.wav".to_string()]);
    }

    #[test]
    fn no_installed_table_says_random_functions_need_sonic_pi() {
        let root = unique_dir("installed-none");
        let p = root.join("Sonic Pi.app/Contents/Resources/etc/buffers/rand-stream.wav");
        assert_eq!(load_installed_from(std::slice::from_ref(&p), "x").unwrap_err(), "Random functions need Sonic Pi installed on this Mac");
    }

    #[test]
    fn a_second_installed_copy_is_used_when_the_first_is_missing_or_wrong() {
        let root = unique_dir("installed-second");
        let (bytes, hex) = table_file();
        let wrong = root.join("first.wav");
        std::fs::write(&wrong, vec![0u8; 10]).unwrap();
        let good = root.join("second.wav");
        std::fs::write(&good, &bytes).unwrap();
        let missing = root.join("third-not-there.wav");
        let v = load_installed_from(&[wrong, missing, good], &hex).unwrap();
        assert_eq!(v.len(), FRAMES);
    }

    #[test]
    fn the_release_guard_still_refuses_a_bundled_copy_of_the_table() {
        // The licence guard in build.rs uses table_copies_in: a bundled folder with the table is refused.
        let root = unique_dir("guard-kept");
        std::fs::write(root.join(FILE_NAME), vec![0u8; TABLE_BYTES]).unwrap();
        assert_eq!(table_copies_in(&[&root]), vec![root.join(FILE_NAME)]);
    }

    /// Release proof: the installed Sonic Pi's table is the same values as the dev copy. Run it in release
    /// mode, where the app reads the installed file: `cargo test --release installed_table_matches -- --ignored`.
    #[test]
    #[ignore = "needs Sonic Pi.app installed and .engine-cache/rand-stream.wav (npm run extract-rand-table)"]
    fn installed_table_matches_the_dev_copy() {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let installed = load_installed(home.as_deref()).unwrap();
        let cached = load_from(&cached_path(Path::new(env!("CARGO_MANIFEST_DIR")))).unwrap();
        assert_eq!(installed.len(), FRAMES);
        assert!(installed == cached, "the installed table differs from the dev copy");
    }
}
