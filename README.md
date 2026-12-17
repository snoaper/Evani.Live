# Evani Live for Codex

Run a YouTube Live studio from a Codex conversation on Windows. Set up scenes, mix audio, prepare a show, and check the preview in a dedicated studio window. Going live still takes a click in that window.

[**Download for Windows x64**](https://github.com/snoaper/Evani.Live/releases/latest/download/Evani-Live-Codex-win-x64.zip) · [Studio guide](plugins/evani-live/README.md) · [Release notes](https://github.com/snoaper/Evani.Live/releases) · [MIT license](LICENSE)

![Evani Live showing an offline rehearsal with a test picture, scenes, camera and audio controls](docs/studio.png)

## Install

You need Windows x64, Node.js 22.12 or later and the Codex CLI. Make sure `node` and `codex` work in PowerShell.

1. Download the [Windows ZIP](https://github.com/snoaper/Evani.Live/releases/latest/download/Evani-Live-Codex-win-x64.zip) and extract it to a permanent folder. The ZIP includes the desktop runtime, USB camera helper and Windows display helper.
2. Open PowerShell in the extracted folder and run the two commands below. The installer registers a local marketplace and enables the plugin. The check asks Codex to list its tools.
3. Start a fresh Codex chat in your project and ask **“Open Evani Live for this project.”** If the tools are missing, reopen Codex.

```powershell
node scripts/install.mjs
node scripts/verify-codex.mjs
```

In **Computer Setup**, download the streaming tool if prompted. You can rehearse without connecting to YouTube. To sign in, ask **“Connect Google to Evani Live.”** On first use, select your Desktop OAuth client JSON in the studio picker. Approve access in your browser and Codex will verify the YouTube channel. [First-time setup](plugins/evani-live/README.md#connect-google) includes the Google Cloud links. Keep credentials out of chat.

## Try it in Codex

- “Use the test picture, mute the microphone and desktop sound, and check the encoder.”
- “Create a screen-only scene and a scene with the camera on the right.”
- “Draft a plan for Friday at 7 pm and prepare a poll with three options.”
- “Check the stream health and summarise the latest chat messages.”

The plugin exposes 47 tools over MCP. Each chat connects to a specific project. The studio stays open if the chat disconnects. Ask Codex to end the stream or use **End stream** in the studio, then confirm in the window. Read the [studio guide](plugins/evani-live/README.md) for controls, banner drafts, permissions and storage.

## Stream with friends

Open **Group Studio** to bring up to four people into one YouTube broadcast with four cameras and one shared screen. The owner selects the screen and controls guest permissions. Group members can also offer files directly to each other. [Set up Group Studio](plugins/evani-live/README.md#stream-together).

## Control latency

Codex talks to a local MCP server over standard input and output. The server reuses an authenticated Windows named pipe to the studio. Each request has its own reply ID, so a slow request can stay open while a faster control returns. The server never retries a dropped action automatically.

Use `live_control` for several changes in one call. It validates the argument shapes first and returns a compact summary of the new settings. A runtime error or a studio review stops later steps. Earlier changes stay in effect. Use the dedicated tools for actions such as signing in, going live and posting chat messages.

After building, run `npm run bench:controls` to measure the local MCP round trip. It opens a hidden test studio, warms it up and reports the median and tail latency over 100 samples per operation. Startup is measured separately. Results exclude model time, screen repaint, hardware response and viewer delay.

## Build from source

The studio runs independently of Evani.App. Use Windows x64 and a current Node.js LTS version that meets the minimum above. The first build fetches the pinned Electron runtime. The basic build includes the studio and Codex tools. The optional native build adds the two helpers in the release ZIP.

```powershell
npm ci --include=dev
npm run typecheck
npm run build
npm test
npm run installLocal
node scripts/verify-codex.mjs
```

For the complete build, replace `npm run build` with `npm run build:full`. This requires Rust with the MSVC toolchain, Visual Studio C++ Build Tools, a Windows SDK, JDK 21, and an Android SDK with a recent platform and Build Tools. Set `JAVA_HOME` and `ANDROID_HOME` to those installations. The USB camera helper supports Android 12 and newer with Android Debug Bridge.

After a complete build, run `npm run package` to create the Windows ZIP and its checksum in `release/`.

The integration suite starts the real MCP server and a hidden, muted studio with a temporary project. It checks project isolation, offline safeguards, saving and reopening, plan and banner replies, and nine layout combinations. With the streaming tool installed, it checks preview pixels and the local encoder. Set `$env:EVANI_TEST_DELAY = '1'` before `npm test` to include the local loopback test. It sends a test picture to a receiver on the same PC.

## Source layout

| Location | Purpose |
| --- | --- |
| [src/server.ts](src/server.ts) | Codex MCP server and project connection |
| [src/main/studioControls.ts](src/main/studioControls.ts) | Production controls, scoped inspection and review requests |
| [src/main](src/main) | Desktop host, stream engine, YouTube, camera, audio and banner services |
| [src/renderer/src/components](src/renderer/src/components) | React studio, project setup and computer setup |
| [src/shared](src/shared) | Data models, checks and scene geometry |
| [native/strip](native/strip) | Windows display helper |
| [android/phonecam](android/phonecam) | USB camera and microphone helper |
| [plugins/evani-live](plugins/evani-live) | Plugin manifest, skill, MCP configuration and notices |

## Uninstall

Close the studio and run the following commands. Project files and saved studio settings remain in place.

```powershell
codex plugin remove evani-live@evani-live-local
codex plugin marketplace remove evani-live-local
```

## License

Snoaper publishes the original Evani Live code under the [MIT License](LICENSE). This release covers the standalone plugin. The parent Evani.App project has its own license. Third-party components retain their [licenses and attributions](plugins/evani-live/THIRD_PARTY_NOTICES.md).

## Project governance

[Chris Pearson (@snoaper)](https://github.com/snoaper) is the sole maintainer of this official repository. He sets the project's direction, decides which contributions to merge, appoints maintainers and publishes official releases.

Community contributions are welcome. You can fork this project, maintain your own version and share it under the [MIT License](LICENSE). Independent forks are unofficial unless Chris explicitly endorses them.
