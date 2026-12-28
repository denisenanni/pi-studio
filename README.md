# PiStudio

Multi-track DAW built on Sonic Pi & SuperCollider

PiStudio is an independent project built on the open-source Sonic Pi and SuperCollider (scsynth) audio engines, and is not officially affiliated with Sonic Pi.

## Development

Built with Tauri 2, React and TypeScript (Vite). The audio engine (scsynth, its plugins, synthdefs and samples) is fetched from a pinned Sonic Pi release by `npm run fetch-engine`, which runs before dev and build.

- `npm run tauri dev` — run the app
- `npm run test:all` — TypeScript tests, Rust tests and clippy
- `npm run test:bounce` — realtime bounce tests (close the app first; they boot their own scsynth)

## Build and install (this Mac, unsigned)

The app is built ad hoc (`signingIdentity: "-"` in `src-tauri/tauri.conf.json`): no certificate, no notarization. It runs on the Mac that built it. Requires Node, Rust and Xcode command line tools.

```sh
npm install
npm run fetch-engine                      # already run by the build; skips when up to date
npx tauri build --bundles app             # writes src-tauri/target/release/bundle/macos/PiStudio.app
```

Install (replace an older copy by moving it to the Trash first, so it can be restored):

```sh
[ -d /Applications/PiStudio.app ] && mv /Applications/PiStudio.app ~/.Trash/
ditto src-tauri/target/release/bundle/macos/PiStudio.app /Applications/PiStudio.app
codesign --verify --deep --strict /Applications/PiStudio.app && \
  rm -rf src-tauri/target/release/bundle/macos/PiStudio.app   # build copy removed only after the install verifies (Spotlight would list two)
```

The installed app keeps its autosave and sample library in `~/Library/Application Support/dev.pistudio.app/`. A dev run (`npm run tauri dev`) uses its own folder, `~/Library/Application Support/PiStudio Dev/`, so it never reads or changes the installed app's files. Window settings (the last song, the Inspector width) are kept per build too, because the dev window and the installed app load from different addresses. Don't run the installed app and `npm run tauri dev` at the same time: both start scsynth on UDP port 57130.

Random functions in code regions (`rrand`, `choose`, and the rest) use Sonic Pi's random table. The installed app reads it, read-only, from `/Applications/Sonic Pi.app` or `~/Applications/Sonic Pi.app` (and checks its SHA-256), so **Sonic Pi 4.6.0 must be installed**. Without it, those regions stay silent and the editor and the bounce dialog say that random functions need Sonic Pi. PiStudio never copies the table.

To update: `git pull`, then run the build and install commands again.

## Recommended IDE Setup

- [VS Code](https://code.visualstudio.com/) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)
