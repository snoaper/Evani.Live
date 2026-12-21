# Evani Live third-party notices

Original Evani Live code is MIT licensed. Third-party code remains under the terms stated by its authors.

## Software in the Windows download

The desktop runtime is [Electron](https://github.com/electron/electron) 44.5.1. The distribution includes its LICENSE and LICENSES.chromium.html in the runtime folder. See [JavaScript licenses](BUNDLED-LICENSES.txt) for React, the Model Context Protocol SDK, Zod, ws and supporting libraries.

The Windows display helper uses [webview2-com](https://github.com/wravery/webview2-rs), the Microsoft WebView2 loader, windows-rs and the other crates listed in native/strip/Cargo.lock. See [native licenses](NATIVE-LICENSES.txt) and the [Microsoft WebView2 SDK](https://aka.ms/webview2).

## Camera backgrounds

The Windows app uses [MediaPipe Tasks Vision](https://www.npmjs.com/package/@mediapipe/tasks-vision) 1.5.0 with the [Selfie Segmenter model](https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite) from Google. The WebAssembly runtime, model, LICENSE and NOTICE files are bundled in `dist/camera`. Inference runs locally. No camera images go to a segmentation service.

## scrcpy (adapted code in the phone camera server)

- What it does in Evani Live: the Live Stream tab's phone camera. A small
  program Evani Live copies to a phone over USB and runs there as the adb shell
  user (`android/phonecam/`, built to `plugins/evani-live/assets/evani-phonecam.jar`),
  so no app is installed. Its way of getting a context as the shell user
  (`Workarounds.java`, from scrcpy's `Workarounds.java` and `FakeContext.java`)
  and its camera pipeline (`CameraStream.java`: the Camera2 session with
  `TEMPLATE_RECORD` and a fixed frame rate, rendering straight into the
  hardware encoder, and the encoder settings, from scrcpy's `CameraCapture.java`
  and `SurfaceEncoder.java`) are adapted from scrcpy's server. Changed: only
  the parts a camera needs, our own socket protocol, controls and probe.
- Source: https://github.com/Genymobile/scrcpy
- Licence: Apache License, Version 2.0 (`LICENSE-scrcpy`,
  https://www.apache.org/licenses/LICENSE-2.0). scrcpy has no NOTICE file.
- Copyright (C) 2018 Genymobile; Copyright (C) 2018-2026 Romain Vimont.

## Tango / ya-webadb (adapted code in the phone camera preview)

- What it does in Evani Live: the Live Stream tab's Camera panel shows the
  phone's own compressed video with the window's WebCodecs decoder
  (`src/renderer/src/phoneCamPreview.ts`). The H.264 codec name taken from the
  stream's set-up (RFC 6381, as `toCodecString` in `@yume-chan/media-codec`)
  and handing the set-up in with the first key frame (as
  `H26xTransformStream` in `@yume-chan/scrcpy-decoder-webcodecs`) are adapted
  from it. No package is installed; only these few lines are adapted.
- Source: https://github.com/yume-chan/ya-webadb
- Licence: MIT. Copyright (c) 2020-2026 Simon Chan.

  Permission is hereby granted, free of charge, to any person obtaining a copy
  of this software and associated documentation files (the "Software"), to deal
  in the Software without restriction, including without limitation the rights
  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in
  all copies or substantial portions of the Software.

  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  SOFTWARE.

## Streaming tools installed separately

## FFmpeg (LGPL build)

- What it does in Evani Live: the studio's streaming tool. It
  captures the chosen screen, window or game, encodes it (the PC's own NVIDIA,
  AMD or Intel encoder, else Windows' or OpenH264) and sends it to YouTube
  Live. Evani Live runs it as a separate program (`src/main/liveStream.ts`);
  it does not link to it or change it.
- Not bundled: downloaded only when you click Download in the tab, from
  BtbN's FFmpeg-Builds (https://github.com/BtbN/FFmpeg-Builds), the LGPL
  variant `ffmpeg-n9.0-latest-win64-lgpl-9.0.zip`, pinned in
  `src/main/liveStreamCore.ts`. Its SHA-256 is checked against the release's
  published list and the build is refused unless it says it is LGPL (never a
  GPL or non-free build: no x264). It is kept in
  `%APPDATA%\Evani Live Codex\tools\ffmpeg-lgpl`.
- Version: FFmpeg 9.0 (release branch `n9.0`).
- Source: https://ffmpeg.org (https://git.ffmpeg.org/ffmpeg.git, tag `n9.0`);
  the build scripts: https://github.com/BtbN/FFmpeg-Builds (MIT).
- Licence: GNU Lesser General Public License, version 2.1 or later. The full
  text is the `LICENSE.txt` in the downloaded folder and at
  https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html. The build's other
  libraries keep their own licences, listed in the same folder.

## OpenH264 (inside the FFmpeg build)

- What it does in Evani Live: the software video encoder the streaming tool
  falls back to when the PC has no hardware encoder.
- Source: https://github.com/cisco/openh264
- Licence: BSD-2-Clause, Copyright (c) 2013, Cisco Systems

## Design references

The banner manifest draws on the OGraf schema design. The deck draws on Bitfocus Companion and Elgato Stream Deck concepts. The temporary directory follows pytest cache conventions. Camera capability checks use the Android Camera2 documentation. These references contributed design ideas only.
