//! The sample library: the samples a user imports, kept under the app's data folder.
//!
//! Each import is copied to `<root>/<sha256 of its bytes>/<file name>`, so the same content is stored
//! once, and the original is only read. `index.json` lists the samples; when it is missing or damaged
//! it is rebuilt from the folders. Writes go to a temporary file first and are then renamed into place.
//!
//! Deleting moves a sample's folder to the macOS Trash and then drops it from the index.

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::engine::wav;

/// The formats PiStudio imports: what Sonic Pi 4.6.0 loads, and what the bundled scsynth and the webview
/// both read with the same length and transient (TODO.md, task 0).
pub const EXTENSIONS: &[&str] = &["wav", "wave", "aif", "aiff", "flac", "mp3", "m4a"];
/// Formats macOS decodes with afconvert into a 16-bit WAV before anything else is read. The original is never
/// changed, and the sample is identified by the original's bytes.
const CONVERTED: &[&str] = &["mp3", "m4a"];
/// The longest sample: 5 minutes or 2^24 frames, whichever comes first.
pub const MAX_SECONDS: f64 = 300.0;
pub const MAX_FRAMES: u64 = 1 << 24;
/// The players take mono or stereo.
pub const MAX_CHANNELS: u16 = 2;

const INDEX: &str = "index.json";
const INDEX_VERSION: u32 = 1;
const STAGING: &str = ".incoming";
const COPY_BUF: usize = 1 << 16;

/// What the file's header says: the facts the limits and the library listing use.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Facts {
    pub channels: u16,
    pub frames: u64,
    pub sample_rate: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    /// `user:` and the SHA-256 of the content, in hex. A song refers to a sample by this id.
    pub id: String,
    /// The name shown in the library. Renaming changes only this.
    pub name: String,
    /// The file's own name, kept so exported code reads well.
    pub file_name: String,
    pub bytes: u64,
    pub facts: Option<Facts>,
}

/// What an import tells the webview: the sample, whether it was already in the library, and what could not be read.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ImportReport {
    pub entry: Entry,
    pub existing: bool,
    pub warnings: Vec<String>,
}

#[cfg(test)]
impl Imported {
    fn entry(&self) -> &Entry {
        match self {
            Imported::Added { entry, .. } | Imported::Existing { entry } => entry,
        }
    }
}

impl From<Imported> for ImportReport {
    fn from(i: Imported) -> Self {
        match i {
            Imported::Added { entry, warnings } => ImportReport { entry, existing: false, warnings },
            Imported::Existing { entry } => ImportReport { entry, existing: true, warnings: Vec::new() },
        }
    }
}

/// Moves a path to the macOS Trash through NSFileManager. The crate's default asks the Finder with AppleScript,
/// which this app does not do (CLAUDE.md: no UI scripting).
#[cfg(target_os = "macos")]
pub fn move_to_trash(path: &Path) -> Result<(), String> {
    use trash::macos::{DeleteMethod, TrashContextExtMacos};
    let mut ctx = trash::TrashContext::default();
    ctx.set_delete_method(DeleteMethod::NsFileManager);
    ctx.delete(path).map_err(|e| format!("could not move {} to the Trash: {e}", path.display()))
}

#[cfg(not(target_os = "macos"))]
pub fn move_to_trash(path: &Path) -> Result<(), String> {
    trash::delete(path).map_err(|e| format!("could not move {} to the Trash: {e}", path.display()))
}

#[derive(Debug, PartialEq)]
pub enum Imported {
    /// A new sample. `warnings` say what the import could not fully read (a truncated WAV).
    Added { entry: Entry, warnings: Vec<String> },
    /// The same content is already in the library: nothing was copied.
    Existing { entry: Entry },
}

#[derive(Serialize, Deserialize)]
struct IndexFile {
    version: u32,
    samples: Vec<Entry>,
}

pub struct Library {
    root: PathBuf,
    /// One import, rename or index write at a time.
    lock: Mutex<()>,
}

/// The id a content hash gives: `user:` and the hash.
pub fn id_of(hash: &str) -> String {
    format!("user:{hash}")
}

/// The hash in a `user:` id, or None for anything else (a bundled name, a malformed id).
pub fn hash_of(id: &str) -> Option<&str> {
    let hash = id.strip_prefix("user:")?;
    let ok = hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    ok.then_some(hash)
}

/// Refuses a file whose format PiStudio does not import, with the reason.
pub fn check_format(path: &Path) -> Result<(), String> {
    let name = file_name_of(path)?;
    let ext = extension_of(path);
    if EXTENSIONS.contains(&ext.as_str()) {
        Ok(())
    } else {
        Err(format!("{name}: PiStudio imports WAV, AIFF, FLAC, MP3 and M4A files"))
    }
}

fn extension_of(path: &Path) -> String {
    path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

/// Refuses a sample the players cannot play as the song expects: no audio, more than two channels, or
/// longer than 5 minutes or 2^24 frames (whichever comes first).
pub fn check_limits(name: &str, f: &Facts) -> Result<(), String> {
    if f.frames == 0 || f.channels == 0 {
        return Err(format!("{name}: has no audio"));
    }
    if f.channels > MAX_CHANNELS {
        return Err(format!("{name}: has {} channels; PiStudio plays mono and stereo samples", f.channels));
    }
    let seconds = f.frames as f64 / f.sample_rate.max(1) as f64;
    if f.frames > MAX_FRAMES || seconds > MAX_SECONDS {
        return Err(format!("{name}: is longer than 5 minutes or 2^24 frames; PiStudio imports samples up to that"));
    }
    Ok(())
}

/// The SHA-256 of a file, in hex, and its size. Reads the file once.
pub fn hash_file(path: &Path) -> std::io::Result<(String, u64)> {
    let mut f = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; COPY_BUF];
    let mut total = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((hex(&hasher.finalize()), total))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn file_name_of(path: &Path) -> Result<String, String> {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(str::to_owned)
        .ok_or_else(|| format!("{}: the file has no name", path.display()))
}

/// A name that is a folder name in the library: 64 lower-case hex digits.
fn is_hash_folder(name: &str) -> bool {
    hash_of(&id_of(name)).is_some()
}

/// The header facts of a WAV, AIFF or FLAC, and what the import should say about it. A file whose header
/// cannot be read is refused: its length, which the limits need, is not known. Other formats give no facts.
fn header(path: &Path, name: &str) -> Result<(Option<Facts>, Vec<String>), String> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "wav" | "wave" => wav_facts(path, name),
        "aif" | "aiff" => Ok((Some(aiff_facts(path, name)?), Vec::new())),
        "flac" => Ok((Some(flac_facts(path, name)?), Vec::new())),
        _ => Ok((None, Vec::new())),
    }
}

/// How long a conversion may take before it is stopped (a 5-minute file takes seconds).
const CONVERT_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);

/// Turns `src` into a 16-bit WAV at `out` with macOS's afconvert (it decodes MP3 and AAC).
fn afconvert(src: &Path, name: &str, out: &Path) -> Result<(), String> {
    afconvert_with(Path::new("/usr/bin/afconvert"), src, name, out, CONVERT_LIMIT)
}

/// The conversion with its program and deadline given: a program that cannot start is reported as such, a file it
/// cannot read is refused by name, and one that runs past the deadline is stopped.
fn afconvert_with(program: &Path, src: &Path, name: &str, out: &Path, limit: std::time::Duration) -> Result<(), String> {
    let mut child = std::process::Command::new(program)
        .args(["-f", "WAVE", "-d", "LEI16"])
        .arg(src)
        .arg(out)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("{name}: could not start afconvert ({e}); conversion needs macOS"))?;
    let deadline = std::time::Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(st)) if st.success() && out.is_file() => return Ok(()),
            Ok(Some(_)) | Err(_) => {
                return Err(format!("{name}: could not read this file as audio, so it cannot be converted to WAV"));
            }
            Ok(None) if std::time::Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{name}: the conversion took too long and was stopped"));
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(20)),
        }
    }
}

fn wav_facts(path: &Path, name: &str) -> Result<(Option<Facts>, Vec<String>), String> {
    // The reader names the file by its full path: say the name instead (a converted file's path is temporary).
    let info = wav::info(path).map_err(|e| format!("{name}: {}", e.to_string().replace(&path.display().to_string(), name)))?;
    let facts = Facts { channels: info.channels, frames: info.frames(), sample_rate: info.sample_rate };
    let mut warnings = Vec::new();
    if info.claimed_data_bytes > info.data_bytes {
        let secs = |bytes: u64| bytes as f64 / info.frame_bytes().max(1) as f64 / info.sample_rate.max(1) as f64;
        warnings.push(format!(
            "{name}: the header says {:.2} s but the file holds {:.2} s; imported the {:.2} s that can be read",
            secs(info.claimed_data_bytes), secs(info.data_bytes), secs(info.data_bytes),
        ));
    }
    Ok((Some(facts), warnings))
}

/// An AIFF's COMM chunk: channels, sample frames and the sample rate (an 80-bit float).
fn aiff_facts(path: &Path, name: &str) -> Result<Facts, String> {
    let bad = |why: &str| format!("{name}: {why}");
    let mut f = File::open(path).map_err(|e| format!("{name}: {e}"))?;
    let mut head = [0u8; 12];
    f.read_exact(&mut head).map_err(|_| bad("not an AIFF file"))?;
    if &head[0..4] != b"FORM" || (&head[8..12] != b"AIFF" && &head[8..12] != b"AIFC") {
        return Err(bad("not an AIFF file"));
    }
    loop {
        let mut ch = [0u8; 8];
        f.read_exact(&mut ch).map_err(|_| bad("no COMM chunk"))?;
        let len = u32::from_be_bytes(ch[4..8].try_into().unwrap()) as u64;
        if &ch[0..4] == b"COMM" {
            if len < 18 {
                return Err(bad("COMM chunk too short"));
            }
            let mut c = [0u8; 18];
            f.read_exact(&mut c).map_err(|_| bad("COMM chunk cut short"))?;
            let channels = u16::from_be_bytes([c[0], c[1]]);
            let frames = u32::from_be_bytes(c[2..6].try_into().unwrap()) as u64;
            let rate = extended_rate(u16::from_be_bytes([c[8], c[9]]), u64::from_be_bytes(c[10..18].try_into().unwrap()));
            if rate == 0 || channels == 0 {
                return Err(bad("unusable AIFF format"));
            }
            return Ok(Facts { channels, frames, sample_rate: rate });
        }
        f.seek(SeekFrom::Current((len + (len & 1)) as i64)).map_err(|e| format!("{name}: {e}"))?;
    }
}

/// An 80-bit IEEE extended float (exponent, mantissa) as a whole sample rate.
fn extended_rate(exp: u16, mantissa: u64) -> u32 {
    if mantissa == 0 {
        return 0;
    }
    let e = (exp & 0x7fff) as i32 - 16383;
    (mantissa as f64 * 2f64.powi(e - 63)).round() as u32
}

/// A FLAC's STREAMINFO block: the first block, always, after the `fLaC` marker.
fn flac_facts(path: &Path, name: &str) -> Result<Facts, String> {
    let mut f = File::open(path).map_err(|e| format!("{name}: {e}"))?;
    let mut b = [0u8; 42];
    f.read_exact(&mut b).map_err(|_| format!("{name}: not a FLAC file"))?;
    if &b[0..4] != b"fLaC" || (b[4] & 0x7f) != 0 {
        return Err(format!("{name}: not a FLAC file"));
    }
    let packed = u64::from_be_bytes(b[18..26].try_into().unwrap());
    let sample_rate = (packed >> 44) as u32;
    let channels = (((packed >> 41) & 7) + 1) as u16;
    let frames = packed & ((1u64 << 36) - 1);
    if frames == 0 {
        return Err(format!("{name}: the FLAC header does not give its length"));
    }
    if sample_rate == 0 {
        return Err(format!("{name}: unusable FLAC format"));
    }
    Ok(Facts { channels, frames, sample_rate })
}

/// Copies `src` to `dst` and checks that the copy has the hash the folder is named by. A source that
/// changed while it was copied fails here, so the library never holds a file under the wrong name.
fn copy_verified(src: &Path, dst: &Path, expected: &str) -> Result<(), String> {
    let name = file_name_of(src)?;
    let mut input = File::open(src).map_err(|e| format!("{name}: {e}"))?;
    let mut output = File::create(dst).map_err(|e| format!("{name}: {e}"))?;
    let mut buf = vec![0u8; COPY_BUF];
    loop {
        let n = input.read(&mut buf).map_err(|e| format!("{name}: {e}"))?;
        if n == 0 {
            break;
        }
        output.write_all(&buf[..n]).map_err(|e| format!("{name}: {e}"))?;
    }
    output.sync_all().map_err(|e| format!("{name}: {e}"))?;
    let (hash, _) = hash_file(dst).map_err(|e| format!("{name}: {e}"))?;
    if hash != expected {
        return Err(format!("{name}: the file changed while it was copied; import it again"));
    }
    Ok(())
}

/// A name no other staging folder has: pid, a counter and the time.
fn unique_name(prefix: &str) -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let n = NEXT.fetch_add(1, Ordering::SeqCst);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{prefix}-{}-{n}-{nanos}", std::process::id())
}

impl Library {
    pub fn new(root: PathBuf) -> Self {
        Library { root, lock: Mutex::new(()) }
    }

    #[cfg(test)]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Imports a file. The same content is stored once: a second import returns the first sample, and a
    /// sample whose file went missing is copied back. Nothing is left behind when the import fails.
    pub fn import(&self, src: &Path) -> Result<Imported, String> {
        check_format(src)?;
        let name = file_name_of(src)?;
        if !CONVERTED.contains(&extension_of(src).as_str()) {
            return self.add(src, &name, &name, None);
        }
        // The same original again: the sample it made is selected, and nothing is converted.
        let (source_hash, _) = hash_file(src).map_err(|e| format!("{name}: {e}"))?;
        if let Some(entry) = self.present(&source_hash)? {
            return Ok(Imported::Existing { entry });
        }
        let work = self.root.join(STAGING).join(unique_name("convert"));
        fs::create_dir_all(&work).map_err(|e| format!("{name}: {e}"))?;
        let stored = format!("{}.wav", Path::new(&name).file_stem().and_then(|s| s.to_str()).unwrap_or(&name));
        let out = afconvert(src, &name, &work.join(&stored)).and_then(|()| self.add(&work.join(&stored), &name, &stored, Some(&source_hash)));
        let _ = fs::remove_dir_all(&work);
        // The shared staging folder goes only under the lock, so another import cannot be between creating it and
        // its own subfolder (remove_dir fails, harmlessly, while anything is inside).
        {
            let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
            let _ = fs::remove_dir(self.root.join(STAGING));
        }
        out
    }

    /// The sample for this original file, if it is listed and its file is in the library.
    fn present(&self, source_hash: &str) -> Result<Option<Entry>, String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        // No index yet means nothing is listed: a refused file must not create one (load_index would).
        if !self.root.join(INDEX).is_file() {
            return Ok(None);
        }
        let id = id_of(source_hash);
        let index = self.load_index()?;
        Ok(index.into_iter().find(|e| e.id == id).filter(|e| self.root.join(source_hash).join(&e.file_name).is_file()))
    }

    /// Stores `work` (a file PiStudio can read) as a sample. `display` is the name the user knows the file by;
    /// `stored` is the name it keeps; `identity` is the hash of the original when `work` was converted from it.
    fn add(&self, work: &Path, display: &str, stored: &str, identity: Option<&str>) -> Result<Imported, String> {
        let name = display;
        // What the file is, before anything in the library is touched: a refused file stores nothing.
        let (facts, warnings) = header(work, display)?;
        if let Some(f) = &facts {
            check_limits(name, f)?;
        }
        let (content, bytes) = hash_file(work).map_err(|e| format!("{name}: {e}"))?;
        let hash = identity.map_or_else(|| content.clone(), str::to_owned);
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut index = self.load_index()?;
        let id = id_of(&hash);
        let dir = self.root.join(&hash);
        let known = index.iter().find(|e| e.id == id).cloned();
        // The name the library keeps: the sample's own, or this file's.
        let file_name = known.as_ref().map_or_else(|| stored.to_string(), |e| e.file_name.clone());
        if let Some(entry) = known.as_ref().filter(|_| dir.join(&file_name).is_file()) {
            return Ok(Imported::Existing { entry: entry.clone() });
        }
        // A folder that already holds this content (left by a failed index write) is adopted.
        let adopt = dir.join(&file_name).is_file() && hash_file(&dir.join(&file_name)).map(|(h, _)| h == content).unwrap_or(false);
        if !adopt {
            fs::create_dir_all(self.root.join(STAGING)).map_err(|e| format!("{name}: {e}"))?;
            let staging = self.root.join(STAGING).join(unique_name("import"));
            let placed = (|| {
                fs::create_dir(&staging).map_err(|e| format!("{name}: {e}"))?;
                copy_verified(work, &staging.join(&file_name), &content)?;
                if dir.exists() {
                    // Whatever is there has no readable copy of this sample: it is replaced.
                    fs::remove_dir_all(&dir).map_err(|e| format!("{name}: {e}"))?;
                }
                fs::rename(&staging, &dir).map_err(|e| format!("{name}: {e}"))
            })();
            if let Err(e) = placed {
                let _ = fs::remove_dir_all(&staging);
                return Err(e);
            }
        }
        if let Some(entry) = known {
            // Listed already, its file was missing: the file is back, the entry is as it was.
            return Ok(Imported::Existing { entry });
        }
        let entry = Entry {
            id,
            name: Path::new(&file_name).file_stem().and_then(|s| s.to_str()).unwrap_or(&file_name).to_string(),
            file_name,
            bytes,
            facts,
        };
        index.push(entry.clone());
        if let Err(e) = self.save_index(&index) {
            // Not listed, so its folder would block a later import: it goes.
            let _ = fs::remove_dir_all(&dir);
            return Err(e);
        }
        Ok(Imported::Added { entry, warnings })
    }

    /// Every sample in the library. A missing or damaged index is rebuilt from the folders.
    pub fn entries(&self) -> Result<Vec<Entry>, String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        self.load_index()
    }

    /// Deletes a sample: its folder goes to the Trash, then it leaves the index. Returns its name. When the Trash
    /// refuses, nothing changes. When the index cannot be written after the folder moved, the sample stays listed
    /// as missing (its file is in the Trash, where it can be put back).
    /// `after` runs once the folder is in the Trash (the engine frees the sample's buffer there). A refused Trash
    /// runs nothing.
    pub fn delete(&self, id: &str, after: impl FnOnce()) -> Result<String, String> {
        self.delete_with(id, move_to_trash, after)
    }

    fn delete_with(&self, id: &str, trasher: impl FnOnce(&Path) -> Result<(), String>, after: impl FnOnce()) -> Result<String, String> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut index = self.load_index()?;
        let at = index.iter().position(|e| e.id == id).ok_or_else(|| format!("{id} is not in the library"))?;
        let folder = self.root.join(hash_of(id).ok_or_else(|| format!("{id} is not a library id"))?);
        if folder.exists() {
            trasher(&folder)?;
        }
        after();
        let gone = index.remove(at);
        self.save_index(&index)?;
        Ok(gone.name)
    }

    /// Changes a sample's display name. The file, its folder and its id stay as they are.
    pub fn rename(&self, id: &str, name: &str) -> Result<(), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("a sample needs a name".into());
        }
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut index = self.load_index()?;
        let entry = index.iter_mut().find(|e| e.id == id).ok_or_else(|| format!("{id} is not in the library"))?;
        entry.name = name.to_string();
        self.save_index(&index)
    }

    /// The file's path as text, for the webview's waveform. The error names the sample when it is not there.
    pub fn path_text(&self, id: &str) -> Result<String, String> {
        self.path_of(id)
            .map(|p| p.to_string_lossy().into_owned())
            .ok_or_else(|| format!("{id} is not in the sample library, or its file is missing"))
    }

    /// Where a sample's file is, when it is in the library and the file is there.
    pub fn path_of(&self, id: &str) -> Option<PathBuf> {
        let hash = hash_of(id)?;
        let entry = self.entries().ok()?.into_iter().find(|e| e.id == id)?;
        let path = self.root.join(hash).join(entry.file_name);
        path.is_file().then_some(path)
    }

    fn load_index(&self) -> Result<Vec<Entry>, String> {
        let path = self.root.join(INDEX);
        match fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<IndexFile>(&bytes) {
                Ok(file) if file.version <= INDEX_VERSION => return Ok(file.samples),
                Ok(file) => {
                    // Written by a newer build: not damage, and not ours to rewrite.
                    return Err(format!("the sample index is version {} (this build reads {}); update PiStudio", file.version, INDEX_VERSION));
                }
                _ => {
                    // Damaged: kept aside (not deleted), then rebuilt below.
                    let aside = self.root.join(unique_name(&format!("{INDEX}.damaged")));
                    fs::rename(&path, &aside).map_err(|e| format!("could not set the damaged index aside: {e}"))?;
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("could not read the sample index: {e}")),
        }
        let rebuilt = self.scan_folders()?;
        self.save_index(&rebuilt)?;
        Ok(rebuilt)
    }

    /// The samples the folders hold, by hash, in name order. The display name is the file's stem.
    fn scan_folders(&self) -> Result<Vec<Entry>, String> {
        let mut out = Vec::new();
        let dir = match fs::read_dir(&self.root) {
            Ok(d) => d,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(out),
            Err(e) => return Err(format!("could not read the sample library: {e}")),
        };
        for item in dir.flatten() {
            let hash = item.file_name().to_string_lossy().into_owned();
            if !is_hash_folder(&hash) || !item.path().is_dir() {
                continue;
            }
            let Ok(files) = fs::read_dir(item.path()) else { continue };
            let Some(file) = files.flatten().find(|f| f.path().is_file()) else { continue };
            let file_name = file.file_name().to_string_lossy().into_owned();
            let path = file.path();
            let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or(&file_name).to_string();
            let facts = header(&path, &file_name).ok().and_then(|(f, _)| f);
            out.push(Entry { id: id_of(&hash), name, file_name, bytes: file.metadata().map(|m| m.len()).unwrap_or(0), facts });
        }
        out.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
        Ok(out)
    }

    /// Writes the index to a temporary file and renames it over the old one: a failed write leaves the old one.
    fn save_index(&self, samples: &[Entry]) -> Result<(), String> {
        fs::create_dir_all(&self.root).map_err(|e| format!("could not create the sample library: {e}"))?;
        let body = serde_json::to_vec_pretty(&IndexFile { version: INDEX_VERSION, samples: samples.to_vec() })
            .map_err(|e| e.to_string())?;
        let tmp = self.root.join(unique_name(&format!("{INDEX}.tmp")));
        let write = (|| {
            let mut f = File::create(&tmp)?;
            f.write_all(&body)?;
            f.sync_all()?;
            fs::rename(&tmp, self.root.join(INDEX))
        })();
        write.map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("could not write the sample index: {e}")
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A fresh folder per call (tests run in parallel threads of one process).
    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(unique_name(&format!("pistudio-samples-{tag}")));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A PCM WAV of `channels` channels and `frames` frames at `rate` Hz (16-bit). `claim` overrides the
    /// data length in the header, to make a truncated file.
    fn wav_bytes(channels: u16, frames: u32, rate: u32, claim: Option<u32>) -> Vec<u8> {
        let mut data = Vec::new();
        for i in 0..frames {
            for _ in 0..channels {
                data.extend_from_slice(&((i % 1000) as i16).to_le_bytes());
            }
        }
        let mut fmt = Vec::new();
        fmt.extend_from_slice(&1u16.to_le_bytes());
        fmt.extend_from_slice(&channels.to_le_bytes());
        fmt.extend_from_slice(&rate.to_le_bytes());
        fmt.extend_from_slice(&(rate * channels as u32 * 2).to_le_bytes());
        fmt.extend_from_slice(&(channels * 2).to_le_bytes());
        fmt.extend_from_slice(&16u16.to_le_bytes());
        let mut body = b"WAVE".to_vec();
        body.extend_from_slice(b"fmt ");
        body.extend_from_slice(&16u32.to_le_bytes());
        body.extend_from_slice(&fmt);
        body.extend_from_slice(b"data");
        body.extend_from_slice(&claim.unwrap_or(data.len() as u32).to_le_bytes());
        body.extend_from_slice(&data);
        let mut file = b"RIFF".to_vec();
        file.extend_from_slice(&(body.len() as u32).to_le_bytes());
        file.extend_from_slice(&body);
        file
    }

    fn write(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
        let p = dir.join(name);
        fs::write(&p, bytes).unwrap();
        p
    }

    fn folders(root: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(root).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
        v.sort();
        v
    }

    #[test]
    fn an_import_copies_the_file_and_leaves_the_original_untouched() {
        let dir = temp_dir("copy");
        let bytes = wav_bytes(1, 4410, 44_100, None);
        let src = write(&dir, "Kick one.wav", &bytes);
        let lib = Library::new(dir.join("lib"));
        let Imported::Added { entry, warnings } = lib.import(&src).unwrap() else { panic!("expected a new sample") };
        assert!(warnings.is_empty());
        assert_eq!(entry.name, "Kick one");
        assert_eq!(entry.file_name, "Kick one.wav");
        assert_eq!(entry.facts, Some(Facts { channels: 1, frames: 4410, sample_rate: 44_100 }));
        let hash = hash_of(&entry.id).expect("a user id");
        assert_eq!(fs::read(lib.root().join(hash).join("Kick one.wav")).unwrap(), bytes, "the copy differs");
        assert_eq!(fs::read(&src).unwrap(), bytes, "the original changed");
        assert_eq!(lib.path_of(&entry.id), Some(lib.root().join(hash).join("Kick one.wav")));
        // The index is written through a temporary file, which is renamed away: none is left behind.
        assert!(folders(lib.root()).iter().all(|n| !n.contains(".tmp")), "{:?}", folders(lib.root()));
    }

    #[test]
    fn the_same_content_again_selects_the_existing_sample_and_stores_nothing_twice() {
        let dir = temp_dir("dedup");
        let bytes = wav_bytes(2, 1000, 44_100, None);
        let lib = Library::new(dir.join("lib"));
        let Imported::Added { entry: first, .. } = lib.import(&write(&dir, "a.wav", &bytes)).unwrap() else { panic!() };
        // Same bytes under another name: the same sample.
        let again = lib.import(&write(&dir, "renamed copy.wav", &bytes)).unwrap();
        assert_eq!(again, Imported::Existing { entry: first.clone() });
        assert_eq!(lib.entries().unwrap().len(), 1);
        assert_eq!(folders(lib.root()).iter().filter(|n| hash_of(&id_of(n)).is_some()).count(), 1);
    }

    #[test]
    fn a_failed_copy_leaves_nothing_behind() {
        let dir = temp_dir("fail");
        let src = write(&dir, "locked.wav", &wav_bytes(1, 100, 44_100, None));
        fs::set_permissions(&src, fs::Permissions::from_mode(0o000)).unwrap();
        let lib = Library::new(dir.join("lib"));
        let result = lib.import(&src);
        fs::set_permissions(&src, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(result.is_err(), "an unreadable file was imported");
        assert!(lib.entries().unwrap().is_empty());
        assert!(folders(lib.root()).iter().all(|n| n == INDEX), "left behind: {:?}", folders(lib.root()));
        assert!(folders(&lib.root().join(STAGING)).is_empty(), "a staging folder was left");
    }

    /// The failure after the copy: the sample's folder name is taken by a file, so the last rename fails.
    /// The staging folder with the copy must not stay behind.
    #[test]
    fn a_failed_placement_removes_its_staging_folder() {
        let dir = temp_dir("place");
        let bytes = wav_bytes(1, 100, 44_100, None);
        let src = write(&dir, "clash.wav", &bytes);
        let lib = Library::new(dir.join("lib"));
        fs::create_dir_all(lib.root()).unwrap();
        let (hash, _) = hash_file(&src).unwrap();
        write(lib.root(), &hash, b"in the way");
        assert!(lib.import(&src).is_err(), "a file was replaced by a sample folder");
        assert!(folders(&lib.root().join(STAGING)).is_empty(), "the staging copy was left behind");
        assert!(lib.entries().unwrap().is_empty());
    }

    /// An AIFF with only the COMM chunk (what the header check reads).
    fn aiff_bytes(channels: u16, frames: u32, rate: u32) -> Vec<u8> {
        let e = 31 - rate.leading_zeros();
        let mut ext = [0u8; 10];
        ext[0..2].copy_from_slice(&((16383 + e) as u16).to_be_bytes());
        ext[2..10].copy_from_slice(&((rate as u64) << (63 - e)).to_be_bytes());
        let mut comm = Vec::new();
        comm.extend_from_slice(&channels.to_be_bytes());
        comm.extend_from_slice(&frames.to_be_bytes());
        comm.extend_from_slice(&16u16.to_be_bytes());
        comm.extend_from_slice(&ext);
        let mut body = b"AIFF".to_vec();
        body.extend_from_slice(b"COMM");
        body.extend_from_slice(&18u32.to_be_bytes());
        body.extend_from_slice(&comm);
        let mut file = b"FORM".to_vec();
        file.extend_from_slice(&(body.len() as u32).to_be_bytes());
        file.extend_from_slice(&body);
        file
    }

    /// A FLAC with only the STREAMINFO block (what the header check reads), 16 bits per sample.
    fn flac_bytes(channels: u8, frames: u64, rate: u32) -> Vec<u8> {
        let packed: u64 = ((rate as u64) << 44) | (((channels - 1) as u64) << 41) | (15u64 << 36) | frames;
        let mut b = b"fLaC".to_vec();
        b.push(0x80);
        b.extend_from_slice(&[0, 0, 34]);
        b.extend_from_slice(&[0u8; 10]);
        b.extend_from_slice(&packed.to_be_bytes());
        b.extend_from_slice(&[0u8; 16]);
        b
    }

    #[test]
    fn an_aiff_or_flac_over_the_limit_is_refused_from_its_header() {
        let dir = temp_dir("long-aiff-flac");
        let lib = Library::new(dir.join("lib"));
        // At 1 Hz, 301 frames is over 5 minutes.
        let err = lib.import(&write(&dir, "long.aiff", &aiff_bytes(1, 301, 1))).unwrap_err();
        assert!(err.contains("5 minutes"), "{err}");
        let err = lib.import(&write(&dir, "long.flac", &flac_bytes(1, 301, 1))).unwrap_err();
        assert!(err.contains("5 minutes"), "{err}");
        // Twelve minutes at 44.1 kHz is over 2^24 frames.
        let err = lib.import(&write(&dir, "twelve.flac", &flac_bytes(1, 44_100 * 720, 44_100))).unwrap_err();
        assert!(err.contains("2^24"), "{err}");
        assert!(lib.import(&write(&dir, "ok.aiff", &aiff_bytes(1, 300, 1))).is_ok());
        assert!(lib.import(&write(&dir, "ok.flac", &flac_bytes(1, 300, 1))).is_ok());
        assert!(lib.import(&write(&dir, "six.flac", &flac_bytes(1, 300, 1))).is_ok());
    }

    #[test]
    fn aiff_and_flac_facts_come_from_their_headers() {
        let dir = temp_dir("facts");
        let lib = Library::new(dir.join("lib"));
        let want = Some(Facts { channels: 2, frames: 4410, sample_rate: 44_100 });
        let Imported::Added { entry, .. } = lib.import(&write(&dir, "s.aiff", &aiff_bytes(2, 4410, 44_100))).unwrap() else { panic!() };
        assert_eq!(entry.facts, want);
        let Imported::Added { entry, .. } = lib.import(&write(&dir, "s.flac", &flac_bytes(2, 4410, 44_100))).unwrap() else { panic!() };
        assert_eq!(entry.facts, want);
    }

    #[test]
    fn a_sample_whose_folder_was_deleted_is_copied_back_on_the_next_import() {
        let dir = temp_dir("restore");
        let src = write(&dir, "a.wav", &wav_bytes(1, 100, 44_100, None));
        let lib = Library::new(dir.join("lib"));
        let Imported::Added { entry, .. } = lib.import(&src).unwrap() else { panic!() };
        fs::remove_dir_all(lib.root().join(hash_of(&entry.id).unwrap())).unwrap();
        assert!(lib.path_of(&entry.id).is_none());
        assert_eq!(lib.import(&src).unwrap(), Imported::Existing { entry: entry.clone() });
        assert!(lib.path_of(&entry.id).is_some(), "the file was not copied back");
    }

    #[test]
    fn a_folder_with_this_content_and_no_index_entry_is_adopted_not_a_blocker() {
        let dir = temp_dir("adopt");
        let bytes = wav_bytes(1, 100, 44_100, None);
        let src = write(&dir, "a.wav", &bytes);
        let lib = Library::new(dir.join("lib"));
        // An index that lists another sample but not this one: the state after a failed index write.
        lib.import(&write(&dir, "other.wav", &wav_bytes(1, 50, 44_100, None))).unwrap();
        let (hash, _) = hash_file(&src).unwrap();
        fs::create_dir_all(lib.root().join(&hash)).unwrap();
        write(&lib.root().join(&hash), "a.wav", &bytes);
        let r = lib.import(&src);
        assert!(matches!(r, Ok(Imported::Added { .. })), "{r:?}");
        assert_eq!(lib.entries().unwrap().len(), 2);
    }

    #[test]
    fn an_index_from_a_newer_build_is_an_error_and_is_not_moved_aside() {
        let dir = temp_dir("newer");
        let lib = Library::new(dir.join("lib"));
        fs::create_dir_all(lib.root()).unwrap();
        write(lib.root(), INDEX, br#"{"version": 99, "samples": []}"#);
        assert!(lib.entries().is_err(), "a newer index was read as empty");
        assert!(lib.root().join(INDEX).is_file(), "the newer index was moved aside");
        assert!(folders(lib.root()).iter().all(|n| !n.contains("damaged")));
    }

    #[test]
    fn each_damaged_index_is_kept_aside_under_its_own_name() {
        let dir = temp_dir("damaged-twice");
        let lib = Library::new(dir.join("lib"));
        fs::create_dir_all(lib.root()).unwrap();
        write(lib.root(), INDEX, b"{ broken");
        lib.entries().unwrap();
        write(lib.root(), INDEX, b"{ broken again");
        lib.entries().unwrap();
        let kept = folders(lib.root()).iter().filter(|n| n.starts_with("index.json.damaged-")).count();
        assert_eq!(kept, 2, "{:?}", folders(lib.root()));
    }

    /// Apple's afconvert is on every Mac; the conversion tests need it and are skipped elsewhere.
    fn afconvert_here() -> bool {
        Path::new("/usr/bin/afconvert").is_file()
    }

    /// Makes `out` from `wav` with afconvert and the given arguments (the formats are the test's own).
    fn afconvert_to(wav: &Path, out: &Path, args: &[&str]) {
        let st = std::process::Command::new("/usr/bin/afconvert").args(args).arg(wav).arg(out).status().unwrap();
        assert!(st.success(), "afconvert failed");
    }

    #[test]
    fn an_m4a_is_converted_to_a_wav_and_imported_and_the_original_is_untouched() {
        if !afconvert_here() { return; }
        let dir = temp_dir("m4a");
        let lib = Library::new(dir.join("lib"));
        let wav = write(&dir, "src.wav", &wav_bytes(2, 44100, 44100, None));
        let m4a = dir.join("Loop one.m4a");
        afconvert_to(&wav, &m4a, &["-f", "m4af", "-d", "aac"]);
        let before = fs::read(&m4a).unwrap();
        let Imported::Added { entry, .. } = lib.import(&m4a).unwrap() else { panic!("expected an added sample") };
        assert_eq!(fs::read(&m4a).unwrap(), before, "the original must not change");
        assert!(entry.file_name.ends_with(".wav"), "{}", entry.file_name);
        let f = entry.facts.expect("a converted sample has facts");
        assert_eq!((f.channels, f.sample_rate), (2, 44100));
        assert!((f.frames as i64 - 44100).abs() < 4096, "{}", f.frames);
        assert!(lib.path_of(&entry.id).unwrap().is_file());
    }

    #[test]
    fn the_same_m4a_again_selects_the_first_sample_and_stores_nothing_new() {
        if !afconvert_here() { return; }
        let dir = temp_dir("m4a-again");
        let lib = Library::new(dir.join("lib"));
        let wav = write(&dir, "src.wav", &wav_bytes(1, 8000, 8000, None));
        let m4a = dir.join("Again.m4a");
        afconvert_to(&wav, &m4a, &["-f", "m4af", "-d", "aac"]);
        let first = lib.import(&m4a).unwrap();
        let folders_after_first = folders(lib.root());
        let second = lib.import(&m4a).unwrap();
        assert!(matches!(second, Imported::Existing { .. }));
        assert_eq!(second.entry().id, first.entry().id);
        assert_eq!(folders(lib.root()), folders_after_first, "nothing new is stored");
        assert!(folders(&lib.root().join(STAGING)).is_empty(), "no conversion is left in staging");
    }

    #[test]
    fn an_m4a_over_the_length_limit_is_refused_after_conversion_and_nothing_is_stored() {
        if !afconvert_here() { return; }
        let dir = temp_dir("m4a-long");
        let lib = Library::new(dir.join("lib"));
        // 301 seconds at 16 kHz mono: over the five-minute limit, which is checked on the converted WAV.
        let wav = write(&dir, "long.wav", &wav_bytes(1, 16000 * 301, 16000, None));
        let m4a = dir.join("Long.m4a");
        afconvert_to(&wav, &m4a, &["-f", "m4af", "-d", "aac"]);
        let err = lib.import(&m4a).unwrap_err();
        assert!(err.contains("Long.m4a") && err.contains("5 minutes"), "{err}");
        assert!(folders(lib.root()).is_empty());
        assert!(folders(&lib.root().join(STAGING)).is_empty(), "the conversion is removed");
    }

    #[test]
    fn a_file_afconvert_cannot_read_is_refused_by_name_and_nothing_is_stored() {
        if !afconvert_here() { return; }
        let dir = temp_dir("mp3-bad");
        let lib = Library::new(dir.join("lib"));
        let err = lib.import(&write(&dir, "loop.mp3", b"not really an mp3")).unwrap_err();
        assert!(err.contains("loop.mp3") && err.contains("could not"), "{err}");
        assert!(folders(lib.root()).is_empty(), "{:?}", folders(lib.root()));
        assert!(folders(&lib.root().join(STAGING)).is_empty(), "the conversion is removed");
    }

    /// An MP3 is not generated here (no encoder on the Mac). Point PISTUDIO_TEST_MP3 at any MP3 to run it; it is
    /// read in place and never copied into the repo.
    #[test]
    fn an_mp3_is_converted_and_imported_when_a_test_file_is_given() {
        let Ok(src) = std::env::var("PISTUDIO_TEST_MP3") else { return };
        if !afconvert_here() { return; }
        let dir = temp_dir("mp3");
        let lib = Library::new(dir.join("lib"));
        let src = PathBuf::from(src);
        let before = fs::read(&src).unwrap();
        let Imported::Added { entry, .. } = lib.import(&src).unwrap() else { panic!("expected an added sample") };
        assert_eq!(fs::read(&src).unwrap(), before, "the original must not change");
        assert!(entry.file_name.ends_with(".wav"));
        assert!(entry.facts.expect("facts").frames > 0);
    }

    #[test]
    fn other_formats_are_refused_by_name() {
        let dir = temp_dir("fmt");
        let lib = Library::new(dir.join("lib"));
        let err = lib.import(&write(&dir, "notes.txt", b"hello")).unwrap_err();
        assert!(err.contains("notes.txt") && err.contains("WAV, AIFF, FLAC, MP3 and M4A"), "{err}");
    }

    #[test]
    fn the_length_limit_is_five_minutes_or_two_to_the_24_frames() {
        // At 1 Hz, a frame is a second: 300 frames is 5 minutes (allowed), 301 is over.
        let dir = temp_dir("len");
        let lib = Library::new(dir.join("lib"));
        assert!(lib.import(&write(&dir, "five.wav", &wav_bytes(1, 300, 1, None))).is_ok());
        let err = lib.import(&write(&dir, "six.wav", &wav_bytes(1, 301, 1, None))).unwrap_err();
        assert!(err.contains("5 minutes"), "{err}");
        // At 96 kHz, 2^24 frames is 174.76 s: the frame limit is the first one hit.
        let over = Facts { channels: 1, frames: MAX_FRAMES + 1, sample_rate: 96_000 };
        assert!(check_limits("x.wav", &over).unwrap_err().contains("2^24"));
        assert!(check_limits("x.wav", &Facts { channels: 1, frames: MAX_FRAMES, sample_rate: 96_000 }).is_ok());
    }

    #[test]
    fn more_than_two_channels_and_empty_files_are_refused() {
        let dir = temp_dir("ch");
        let lib = Library::new(dir.join("lib"));
        let err = lib.import(&write(&dir, "quad.wav", &wav_bytes(4, 100, 44_100, None))).unwrap_err();
        assert!(err.contains("4 channels") && err.contains("mono and stereo"), "{err}");
        let err = lib.import(&write(&dir, "empty.wav", &wav_bytes(1, 0, 44_100, None))).unwrap_err();
        assert!(err.contains("no audio"), "{err}");
        assert!(folders(lib.root()).is_empty());
    }

    #[test]
    fn a_truncated_wav_imports_what_can_be_read_with_a_warning() {
        let dir = temp_dir("broken");
        // The header claims 10 times the data that is there.
        let claim = (4410 * 2 * 10) as u32;
        let src = write(&dir, "cut.wav", &wav_bytes(1, 4410, 44_100, Some(claim)));
        let lib = Library::new(dir.join("lib"));
        let Imported::Added { entry, warnings } = lib.import(&src).unwrap() else { panic!() };
        assert_eq!(entry.facts.as_ref().map(|f| f.frames), Some(4410), "only the readable frames count");
        assert_eq!(warnings.len(), 1, "{warnings:?}");
        assert!(warnings[0].contains("header says 1.00 s") && warnings[0].contains("holds 0.10 s"), "{}", warnings[0]);
    }

    #[test]
    fn a_missing_index_is_rebuilt_from_the_folders() {
        let dir = temp_dir("rebuild");
        let lib = Library::new(dir.join("lib"));
        let Imported::Added { entry: a, .. } = lib.import(&write(&dir, "a.wav", &wav_bytes(1, 10, 44_100, None))).unwrap() else { panic!() };
        let Imported::Added { entry: b, .. } = lib.import(&write(&dir, "b.wav", &wav_bytes(2, 20, 44_100, None))).unwrap() else { panic!() };
        fs::remove_file(lib.root().join(INDEX)).unwrap();
        let rebuilt = Library::new(lib.root().to_path_buf()).entries().unwrap();
        let mut ids: Vec<String> = rebuilt.iter().map(|e| e.id.clone()).collect();
        ids.sort();
        let mut want = vec![a.id, b.id];
        want.sort();
        assert_eq!(ids, want);
        assert!(rebuilt.iter().all(|e| e.facts.is_some()), "the WAV facts come back from the header");
    }

    #[test]
    fn a_damaged_index_is_set_aside_and_rebuilt() {
        let dir = temp_dir("damaged");
        let lib = Library::new(dir.join("lib"));
        lib.import(&write(&dir, "a.wav", &wav_bytes(1, 10, 44_100, None))).unwrap();
        fs::write(lib.root().join(INDEX), b"{ not json").unwrap();
        assert_eq!(lib.entries().unwrap().len(), 1);
        assert!(folders(lib.root()).iter().any(|n| n.starts_with("index.json.damaged-")), "the damaged index was deleted");
    }

    #[test]
    fn a_failed_import_keeps_the_index_as_it_was() {
        let dir = temp_dir("index");
        let lib = Library::new(dir.join("lib"));
        let before = lib.import(&write(&dir, "a.wav", &wav_bytes(1, 10, 44_100, None))).unwrap();
        // The library folder cannot take a new staging folder any more.
        fs::set_permissions(lib.root(), fs::Permissions::from_mode(0o555)).unwrap();
        let result = lib.import(&write(&dir, "b.wav", &wav_bytes(1, 20, 44_100, None)));
        fs::set_permissions(lib.root(), fs::Permissions::from_mode(0o755)).unwrap();
        assert!(result.is_err());
        let Imported::Added { entry, .. } = before else { panic!() };
        assert_eq!(lib.entries().unwrap(), vec![entry]);
    }

    #[test]
    fn renaming_changes_only_the_display_name() {
        let dir = temp_dir("rename");
        let lib = Library::new(dir.join("lib"));
        let Imported::Added { entry, .. } = lib.import(&write(&dir, "a.wav", &wav_bytes(1, 10, 44_100, None))).unwrap() else { panic!() };
        lib.rename(&entry.id, "  Snare  ").unwrap();
        let after = lib.entries().unwrap();
        assert_eq!(after[0].name, "Snare");
        assert_eq!((after[0].id.as_str(), after[0].file_name.as_str()), (entry.id.as_str(), "a.wav"));
        assert!(lib.path_of(&entry.id).is_some());
        assert!(lib.rename(&entry.id, "   ").is_err(), "an empty name was accepted");
    }

    /// A stand-in for the Trash: moves the folder into `bin`, as the Trash would.
    fn fake_trash(bin: PathBuf) -> impl FnOnce(&Path) -> Result<(), String> {
        move |p: &Path| {
            fs::create_dir_all(&bin).unwrap();
            fs::rename(p, bin.join(p.file_name().unwrap())).map_err(|e| e.to_string())
        }
    }

    #[test]
    fn deleting_moves_the_folder_to_the_trash_and_drops_the_sample() {
        let dir = temp_dir("delete");
        let src = write(&dir, "Kick one.wav", &wav_bytes(1, 4410, 44_100, None));
        let lib = Library::new(dir.join("lib"));
        let Imported::Added { entry, .. } = lib.import(&src).unwrap() else { panic!("expected a new sample") };
        let folder = lib.root().join(hash_of(&entry.id).unwrap());
        let bin = dir.join("bin");
        let mut told = 0;
        assert_eq!(lib.delete_with(&entry.id, fake_trash(bin.clone()), || told += 1), Ok("Kick one".to_string()));
        assert_eq!(told, 1, "the engine was not told after the Trash");
        assert!(!folder.exists(), "the folder is still in the library");
        assert!(bin.join(hash_of(&entry.id).unwrap()).is_dir(), "the folder is not in the Trash");
        assert!(lib.entries().unwrap().is_empty(), "the sample is still listed");
        assert!(src.is_file(), "the original was touched");
    }

    #[test]
    fn a_refused_trash_keeps_the_sample_and_its_file() {
        let dir = temp_dir("delete-refused");
        let src = write(&dir, "Kick one.wav", &wav_bytes(1, 4410, 44_100, None));
        let lib = Library::new(dir.join("lib"));
        let Imported::Added { entry, .. } = lib.import(&src).unwrap() else { panic!("expected a new sample") };
        let mut told = 0;
        let err = lib.delete_with(&entry.id, |_| Err("could not move it to the Trash".into()), || told += 1).unwrap_err();
        assert!(err.contains("Trash"), "{err}");
        assert_eq!(told, 0, "the engine's buffer was freed although the Trash refused");
        assert_eq!(lib.entries().unwrap(), vec![entry.clone()]);
        assert!(lib.path_of(&entry.id).is_some(), "the file was removed");
    }

    #[test]
    fn deleting_an_unknown_sample_says_so_and_touches_nothing() {
        let dir = temp_dir("delete-unknown");
        let lib = Library::new(dir.join("lib"));
        let err = lib.delete_with(&id_of(&"ab".repeat(32)), |_| panic!("the Trash was asked for a sample not there"), || panic!("the engine was told")).unwrap_err();
        assert!(err.contains("not in the library"), "{err}");
    }

    #[test]
    fn an_import_report_says_whether_the_sample_was_already_there() {
        let dir = temp_dir("report");
        let src = write(&dir, "Kick one.wav", &wav_bytes(1, 4410, 44_100, None));
        let lib = Library::new(dir.join("lib"));
        let first = ImportReport::from(lib.import(&src).unwrap());
        assert!(!first.existing);
        let again = ImportReport::from(lib.import(&src).unwrap());
        assert!(again.existing, "the same content was imported as a new sample");
        assert_eq!(again.entry, first.entry);
    }

    #[test]
    fn the_path_text_of_an_imported_sample_is_its_library_file_and_missing_ones_are_named() {
        let dir = temp_dir("path-text");
        let bytes = wav_bytes(1, 4410, 44_100, None);
        let src = write(&dir, "Kick one.wav", &bytes);
        let lib = Library::new(dir.join("lib"));
        let Imported::Added { entry, .. } = lib.import(&src).unwrap() else { panic!("expected a new sample") };
        let text = lib.path_text(&entry.id).expect("the file is in the library");
        assert_eq!(text, lib.path_of(&entry.id).unwrap().to_string_lossy());
        assert!(text.ends_with("Kick one.wav"), "{text}");
        // A sample not in the library, and a sample whose folder was deleted, are both named in the error.
        let unknown = lib.path_text("user:".to_string().as_str()).unwrap_err();
        assert!(unknown.contains("user:") && unknown.contains("missing"), "{unknown}");
        let folder = lib.root().join(hash_of(&entry.id).unwrap());
        fs::remove_dir_all(&folder).unwrap();
        let gone = lib.path_text(&entry.id).unwrap_err();
        assert!(gone.contains(&entry.id) && gone.contains("missing"), "{gone}");
    }

    #[test]
    fn only_a_well_formed_user_id_names_a_library_sample() {
        let good = id_of(&"ab".repeat(32));
        assert_eq!(hash_of(&good), Some("ab".repeat(32).as_str()));
        assert_eq!(hash_of("bd_haus"), None);
        assert_eq!(hash_of("user:../../etc"), None);
        assert_eq!(hash_of(&format!("user:{}", "AB".repeat(32))), None, "upper-case hex is not a folder name");
    }

    /// A converter script: it sleeps `secs`, then copies its source (the fifth argument) to its output (sixth).
    fn slow_converter(dir: &Path, secs: &str) -> PathBuf {
        let p = dir.join("afconvert-fake");
        fs::write(&p, format!("#!/bin/sh\nsleep {secs}\ncp \"$5\" \"$6\"\n")).unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o755)).unwrap();
        p
    }

    #[test]
    fn a_converter_that_never_answers_is_stopped_at_the_limit_and_named() {
        let dir = temp_dir("convert-hang");
        let src = write(&dir, "Hang.mp3", b"x");
        let out = dir.join("Hang.wav");
        let prog = slow_converter(&dir, "30");
        let started = std::time::Instant::now();
        let err = afconvert_with(&prog, &src, "Hang.mp3", &out, std::time::Duration::from_millis(300)).unwrap_err();
        assert!(err.contains("Hang.mp3") && err.contains("too long"), "{err}");
        assert!(started.elapsed() < std::time::Duration::from_secs(10), "waited {:?}", started.elapsed());
        assert!(!out.exists());
    }

    #[test]
    fn a_converter_that_answers_late_within_the_limit_still_converts() {
        let dir = temp_dir("convert-late");
        let src = write(&dir, "Late.mp3", &wav_bytes(1, 800, 8000, None));
        let out = dir.join("Late.wav");
        let prog = slow_converter(&dir, "0.3");
        afconvert_with(&prog, &src, "Late.mp3", &out, std::time::Duration::from_secs(10)).unwrap();
        assert!(out.is_file());
    }

    #[test]
    fn a_converter_that_cannot_start_says_so_instead_of_blaming_the_file() {
        let dir = temp_dir("convert-missing");
        let src = write(&dir, "Ok.m4a", b"x");
        let err = afconvert_with(&dir.join("no-such-program"), &src, "Ok.m4a", &dir.join("Ok.wav"), std::time::Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("could not start") && err.contains("Ok.m4a"), "{err}");
    }

    #[test]
    fn a_converted_sample_names_the_file_the_user_picked_in_its_errors() {
        let dir = temp_dir("header-name");
        let lib = Library::new(dir.join("lib"));
        // A file called .wav that is not one: the error must name the file the user picked (Loop.m4a),
        // not the converted name (Loop.wav).
        let work = write(&dir, "Loop.wav", b"not a wav");
        let err = lib.add(&work, "Loop.m4a", "Loop.wav", None).unwrap_err();
        assert!(err.starts_with("Loop.m4a:") && !err.contains("pistudio-samples") && !err.contains("Loop.wav"), "{err}");
        assert!(folders(lib.root()).is_empty());
    }

    #[test]
    fn an_mp3_name_takes_the_conversion_path_whatever_the_bytes() {
        if !afconvert_here() { return; }
        let dir = temp_dir("mp3-name");
        let lib = Library::new(dir.join("lib"));
        let wav = write(&dir, "src.wav", &wav_bytes(1, 8000, 8000, None));
        let m4a = dir.join("named.m4a");
        afconvert_to(&wav, &m4a, &["-f", "m4af", "-d", "aac"]);
        // The same AAC bytes under an .mp3 name: the importer must convert them (the stored name ends .wav).
        let mp3 = dir.join("named.mp3");
        fs::copy(&m4a, &mp3).unwrap();
        let entry = lib.import(&mp3).unwrap().entry().clone();
        assert!(entry.file_name.ends_with(".wav"), "{}", entry.file_name);
    }

    #[test]
    fn concurrent_imports_of_a_converted_and_a_plain_file_both_succeed() {
        if !afconvert_here() { return; }
        let dir = temp_dir("race");
        let lib = std::sync::Arc::new(Library::new(dir.join("lib")));
        let wav = write(&dir, "race.wav", &wav_bytes(1, 800, 8000, None));
        let m4a = dir.join("Race.m4a");
        afconvert_to(&wav, &m4a, &["-f", "m4af", "-d", "aac"]);
        for round in 0..10 {
            let plain = write(&dir, &format!("plain{round}.wav"), &wav_bytes(1, 800, 8000 + round, None));
            let (a, b) = (lib.clone(), lib.clone());
            let converted = m4a.clone();
            let t1 = std::thread::spawn(move || a.import(&converted));
            let t2 = std::thread::spawn(move || b.import(&plain));
            t1.join().unwrap().expect("the converted import");
            t2.join().unwrap().expect("the plain import");
        }
    }

    #[test]
    fn the_picker_list_is_the_importers_list() {
        assert_eq!(EXTENSIONS, &["wav", "wave", "aif", "aiff", "flac", "mp3", "m4a"]);
    }
}
