# PiStudio

Multi-track DAW built on Sonic Pi & SuperCollider

PiStudio is an independent project built on the open-source Sonic Pi and SuperCollider (scsynth) audio engines, and is not officially affiliated with Sonic Pi.

## Development

Built with Tauri 2, React and TypeScript (Vite). The audio engine (scsynth, its plugins, synthdefs and samples) is fetched from a pinned Sonic Pi release by `npm run fetch-engine`, which runs before dev and build.

- `npm run tauri dev` — run the app
- `npm run test:all` — TypeScript tests, Rust tests and clippy
- `npm run test:bounce` — realtime bounce tests (close the app first; they boot their own scsynth)

## Recommended IDE Setup

- [VS Code](https://code.visualstudio.com/) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)
