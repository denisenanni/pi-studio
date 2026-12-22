// Build script. Besides Tauri's own build step, it refuses a release build that would bundle Sonic
// Pi's random table while its licence is unsettled (TODO.md, Code regions).

#[path = "src/engine/rand_table.rs"]
mod rand_table;

use std::path::Path;

/// Flip to `true` only once the licence of `rand-stream.wav` is confirmed (see TODO.md).
const TABLE_LICENCE_CONFIRMED: bool = false;

/// Folders a release build bundles: Tauri's resources, the Vite public folder and the built frontend.
const BUNDLED_DIRS: [&str; 3] = ["resources", "../public", "../dist"];

fn main() {
    // A change in a bundled folder (a table copied in) reruns this script, so a cached build can't skip the check.
    println!("cargo:rerun-if-changed=build.rs");
    for d in BUNDLED_DIRS {
        println!("cargo:rerun-if-changed={d}");
    }
    if std::env::var("PROFILE").as_deref() == Ok("release") && !TABLE_LICENCE_CONFIRMED {
        let dirs: Vec<&Path> = BUNDLED_DIRS.iter().map(Path::new).collect();
        let copies = rand_table::table_copies_in(&dirs);
        if !copies.is_empty() {
            let list: Vec<String> = copies.iter().map(|p| p.display().to_string()).collect();
            panic!(
                "release build refused: Sonic Pi's random table would be bundled ({}). \
                 Its licence is not settled (TODO.md, Code regions). Remove it from the bundled folders.",
                list.join(", ")
            );
        }
    }
    tauri_build::build()
}
