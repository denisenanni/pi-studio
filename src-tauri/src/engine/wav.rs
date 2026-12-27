//! Minimal WAV (RIFF, PCM) header handling for bounced files.

use std::fs::OpenOptions;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;

/// Shape of a PCM WAV file: where its sample data starts and how big it is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WavInfo {
    pub sample_rate: u32,
    pub channels: u16,
    pub bits: u16,
    /// Byte offset of the `data` chunk's size field (the samples follow 4 bytes later).
    pub data_size_at: u64,
    /// Bytes of sample data the `data` header claims, before capping to the file's size: more than
    /// `data_bytes` when the file is truncated.
    pub claimed_data_bytes: u64,
    pub data_bytes: u64,
}

impl WavInfo {
    /// Bytes per frame: each sample takes whole bytes (20 bits fill 3), so this is the container size.
    pub fn frame_bytes(&self) -> u64 { self.channels as u64 * self.bits.div_ceil(8) as u64 }
    pub fn frames(&self) -> u64 { self.data_bytes / self.frame_bytes().max(1) }
}

/// Read the header: `fmt ` and the position/size of `data`, skipping any other chunks.
pub fn info(path: &Path) -> Result<WavInfo, String> {
    let mut f = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut head = [0u8; 12];
    f.read_exact(&mut head).map_err(|e| format!("{}: {e}", path.display()))?;
    if &head[0..4] != b"RIFF" || &head[8..12] != b"WAVE" {
        return Err(format!("{}: not a WAV file", path.display()));
    }
    let (mut fmt, mut pos) = (None, 12u64);
    loop {
        let mut ch = [0u8; 8];
        if f.read_exact(&mut ch).is_err() {
            return Err(format!("{}: no data chunk", path.display()));
        }
        let len = u32::from_le_bytes(ch[4..8].try_into().unwrap()) as u64;
        if &ch[0..4] == b"fmt " {
            if len < 16 {
                return Err(format!("{}: fmt chunk too short ({len} bytes)", path.display()));
            }
            if len > 64 {
                // PCM's is 16 bytes, WAVE_FORMAT_EXTENSIBLE's 40: more is a corrupt length.
                return Err(format!("{}: fmt chunk too long ({len} bytes)", path.display()));
            }
            let mut b = vec![0u8; len as usize];
            f.read_exact(&mut b).map_err(|e| e.to_string())?;
            let format = u16::from_le_bytes([b[0], b[1]]);
            if format != 1 && format != 0xFFFE {
                return Err(format!("{}: not PCM (format {format})", path.display()));
            }
            let (rate, channels, bits) = (u32::from_le_bytes(b[4..8].try_into().unwrap()), u16::from_le_bytes([b[2], b[3]]), u16::from_le_bytes([b[14], b[15]]));
            // A zero frame size would make `trim` cut all audio; such a file is not one we wrote.
            if rate == 0 || channels == 0 || bits < 8 {
                return Err(format!("{}: unusable format ({channels} ch, {bits} bit, {rate} Hz)", path.display()));
            }
            fmt = Some((rate, channels, bits));
            f.seek(SeekFrom::Current((len & 1) as i64)).map_err(|e| e.to_string())?;
        } else if &ch[0..4] == b"data" {
            let (sample_rate, channels, bits) = fmt.ok_or_else(|| format!("{}: data before fmt", path.display()))?;
            let file_len = f.metadata().map_err(|e| e.to_string())?.len();
            let data_bytes = len.min(file_len - (pos + 8)); // an unfinished header may claim more
            return Ok(WavInfo { sample_rate, channels, bits, data_size_at: pos + 4, claimed_data_bytes: len, data_bytes });
        } else {
            f.seek(SeekFrom::Current((len + (len & 1)) as i64)).map_err(|e| e.to_string())?;
        }
        pos += 8 + len + (len & 1);
    }
}

/// Cut the file to at most `frames` sample frames and fix the RIFF and `data` sizes.
/// A file that is already that short is left alone.
pub fn trim(path: &Path, frames: u64) -> Result<(), String> {
    let i = info(path)?;
    if i.frames() <= frames {
        return Ok(());
    }
    let data_bytes = frames * i.frame_bytes();
    let end = i.data_size_at + 4 + data_bytes;
    let mut f = OpenOptions::new().write(true).open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    f.set_len(end).map_err(|e| e.to_string())?;
    let write_u32 = |f: &mut std::fs::File, at: u64, v: u64| -> Result<(), String> {
        f.seek(SeekFrom::Start(at)).map_err(|e| e.to_string())?;
        f.write_all(&(v as u32).to_le_bytes()).map_err(|e| e.to_string())
    };
    write_u32(&mut f, i.data_size_at, data_bytes)?;
    write_u32(&mut f, 4, end - 8)?;
    f.sync_all().map_err(|e| e.to_string())
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A 24-bit stereo 44.1 kHz WAV with `frames` frames (sample value = frame index), optionally
    /// with an extra `LIST` chunk between `fmt ` and `data`.
    pub fn write_wav(name: &str, frames: u32, extra_chunk: bool) -> std::path::PathBuf {
        let dir = unique_dir();
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        let mut data = Vec::new();
        for i in 0..frames {
            for _ in 0..2 { data.extend_from_slice(&i.to_le_bytes()[..3]); }
        }
        let mut fmt = Vec::new();
        fmt.extend_from_slice(&1u16.to_le_bytes());
        fmt.extend_from_slice(&2u16.to_le_bytes());
        fmt.extend_from_slice(&44_100u32.to_le_bytes());
        fmt.extend_from_slice(&(44_100u32 * 6).to_le_bytes());
        fmt.extend_from_slice(&6u16.to_le_bytes());
        fmt.extend_from_slice(&24u16.to_le_bytes());
        let mut body = b"WAVE".to_vec();
        body.extend_from_slice(b"fmt "); body.extend_from_slice(&16u32.to_le_bytes()); body.extend_from_slice(&fmt);
        if extra_chunk {
            body.extend_from_slice(b"LIST"); body.extend_from_slice(&5u32.to_le_bytes()); body.extend_from_slice(b"abcde\0");
        }
        body.extend_from_slice(b"data"); body.extend_from_slice(&(data.len() as u32).to_le_bytes()); body.extend_from_slice(&data);
        let mut file = b"RIFF".to_vec();
        file.extend_from_slice(&(body.len() as u32).to_le_bytes());
        file.extend_from_slice(&body);
        std::fs::write(&path, file).unwrap();
        path
    }

    /// A fresh directory per call: tests run in parallel threads of one process (same pid).
    fn unique_dir() -> std::path::PathBuf {
        static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("pistudio-wav-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sizes(path: &Path) -> (u64, u32, u32) {
        let b = std::fs::read(path).unwrap();
        let riff = u32::from_le_bytes(b[4..8].try_into().unwrap());
        let i = info(path).unwrap();
        let data = u32::from_le_bytes(b[i.data_size_at as usize..i.data_size_at as usize + 4].try_into().unwrap());
        (b.len() as u64, riff, data)
    }

    #[test]
    fn trims_a_longer_file_to_the_exact_frame_count() {
        let p = write_wav("long.wav", 1_000, false);
        trim(&p, 600).unwrap();
        let (len, riff, data) = sizes(&p);
        assert_eq!(info(&p).unwrap().frames(), 600);
        assert_eq!(data, 600 * 6, "data chunk size");
        assert_eq!(riff as u64, len - 8, "RIFF size");
        let b = std::fs::read(&p).unwrap();
        let last = &b[b.len() - 3..];
        assert_eq!(u32::from_le_bytes([last[0], last[1], last[2], 0]), 599, "kept the first 600 frames");
    }

    #[test]
    fn leaves_a_shorter_file_alone() {
        let p = write_wav("short.wav", 300, false);
        let before = std::fs::read(&p).unwrap();
        trim(&p, 600).unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), before);
    }

    #[test]
    fn handles_an_extra_chunk_before_the_data() {
        let p = write_wav("extra.wav", 1_000, true);
        assert_eq!(info(&p).unwrap().frames(), 1_000);
        trim(&p, 250).unwrap();
        let (len, riff, data) = sizes(&p);
        assert_eq!((info(&p).unwrap().frames(), data, riff as u64), (250, 250 * 6, len - 8));
    }

    #[test]
    fn refuses_a_file_that_is_not_a_wav() {
        let p = unique_dir().join("not.wav");
        std::fs::write(&p, b"hello, this is not audio").unwrap();
        assert!(trim(&p, 10).is_err());
    }

    #[test]
    fn refuses_a_fmt_chunk_too_short_to_hold_the_format() {
        // RIFF/WAVE with a 14-byte fmt chunk (needs 16), then data: must be an error, not a panic.
        let mut b = b"RIFF\0\0\0\0WAVEfmt ".to_vec();
        b.extend_from_slice(&14u32.to_le_bytes());
        b.extend_from_slice(&[1, 0, 2, 0, 0x44, 0xAC, 0, 0, 0, 0, 0, 0, 6, 0]);
        b.extend_from_slice(b"data");
        b.extend_from_slice(&0u32.to_le_bytes());
        let p = unique_dir().join("shortfmt.wav");
        std::fs::write(&p, b).unwrap();
        assert!(info(&p).is_err());
    }

    #[test]
    fn refuses_a_format_without_channels_bits_or_rate() {
        // fmt fields of write_wav's file: channels at byte 22, sample rate at 24, bits at 34.
        for (at, bytes, what) in [(22, vec![0u8, 0], "channels 0"), (34, vec![0, 0], "bits 0"), (24, vec![0, 0, 0, 0], "rate 0")] {
            let p = write_wav("zero.wav", 1_000, false);
            let mut b = std::fs::read(&p).unwrap();
            b[at..at + bytes.len()].copy_from_slice(&bytes);
            std::fs::write(&p, &b).unwrap();
            assert!(info(&p).is_err(), "{what} accepted");
            let _ = trim(&p, 10);
            assert_eq!(std::fs::read(&p).unwrap(), b, "{what}: trim changed the file");
        }
    }

    #[test]
    fn a_corrupt_fmt_length_is_an_error_not_a_huge_allocation() {
        // fmt claims ~4 GB: refuse from the length alone, before reading or allocating anything.
        let p = write_wav("hugefmt.wav", 100, false);
        let mut b = std::fs::read(&p).unwrap();
        b[16..20].copy_from_slice(&0xFFFF_FFF0u32.to_le_bytes());
        std::fs::write(&p, &b).unwrap();
        let e = info(&p).unwrap_err();
        assert!(e.contains("fmt chunk"), "unexpected error: {e}");
    }
}

#[cfg(test)]
mod frame_size_tests {
    use super::*;

    /// A WAV whose samples are `bits` wide in `container`-byte slots: the frame is `channels * container` bytes.
    #[test]
    fn a_20_bit_sample_takes_a_3_byte_slot_so_a_stereo_frame_is_6_bytes() {
        let channels = 2u16;
        let container = 3u16;
        let frames = 100u32;
        let mut fmt = Vec::new();
        fmt.extend_from_slice(&1u16.to_le_bytes());
        fmt.extend_from_slice(&channels.to_le_bytes());
        fmt.extend_from_slice(&96_000u32.to_le_bytes());
        fmt.extend_from_slice(&(96_000 * 6u32).to_le_bytes());
        fmt.extend_from_slice(&(channels * container).to_le_bytes());
        fmt.extend_from_slice(&20u16.to_le_bytes());
        let data = vec![0u8; (frames * channels as u32 * container as u32) as usize];
        let mut body = b"WAVE".to_vec();
        body.extend_from_slice(b"fmt "); body.extend_from_slice(&16u32.to_le_bytes()); body.extend_from_slice(&fmt);
        body.extend_from_slice(b"data"); body.extend_from_slice(&(data.len() as u32).to_le_bytes()); body.extend_from_slice(&data);
        let mut file = b"RIFF".to_vec();
        file.extend_from_slice(&(body.len() as u32).to_le_bytes());
        file.extend_from_slice(&body);
        let p = std::env::temp_dir().join(format!("pistudio-wav20-{}.wav", std::process::id()));
        std::fs::write(&p, file).unwrap();
        let got = info(&p).unwrap().frames();
        let _ = std::fs::remove_file(&p);
        assert_eq!(got, 100, "a 20-bit stereo frame is 6 bytes");
    }
}
