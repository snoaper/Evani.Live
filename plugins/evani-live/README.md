# Evani Live for Codex

Ask Codex **“Open Evani Live for this project.”** The standalone studio opens in its own window. It works on Windows x64 with Node.js 22.12 or later. Each project has its own scenes, title, planner, scripts and polls. One project can use the studio at a time. Close the window to switch projects.

## Rehearse

1. Open **Computer Setup**. Check the streaming tool, microphone and camera. If FFmpeg is missing, use the built-in download button.
2. In **Live Studio**, choose **Share source** and the test picture. Switch off the microphone, camera and desktop audio for a silent rehearsal.
3. Ask Codex to test the encoder or measure local delay. The delay test sends the picture to a receiver on this computer.
4. Save scenes, add music, edit the layout and prepare your show. To use a planner or banner draft button, ask Codex **“Handle pending Evani Live requests.”** Drafts wait for up to 15 minutes. You review the banner preview in the studio.

## Broadcast

Use **Computer Setup → YouTube connections** to sign in with Google using your own Desktop OAuth client file. The optional key for public data cannot start a broadcast. Credentials are stored separately from Evani.App using Electron safeStorage. Never paste keys into Codex.

Verify the title, visibility, source, sound and camera before you click **Go live**. The initial setting is Unlisted, which means anyone with the link can watch. Pick Private for a private broadcast. The final confirmation is in the studio window. Use **End stream** there to stop. Closing a Codex conversation does not end a broadcast.

## What stays local

The plugin keeps settings and the encrypted YouTube connection under `%APPDATA%\Evani Live Codex`. Saved artwork, thumbnails and chat logs use the selected project. Source lists and chat text can be returned to Codex when you ask for them. The plugin does not migrate Evani.App secrets or sessions.

Evani.Link reception needs a separately configured agent. USB phone cameras need Android Debug Bridge. The deck editor saves locally. Pairing the Evani.App phone remote, Evani Center metrics, app workflow dispatch and pausing other Evani.App jobs are outside the standalone studio.

If tools are missing, reopen Codex and start a fresh chat. If an encoder check fails, use Computer Setup to recheck the streaming tool or try another encoder.
