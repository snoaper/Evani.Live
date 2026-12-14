# Evani Live for Codex

Ask Codex **“Open Evani Live for this project.”** The standalone studio opens in its own window. It works on Windows x64 with Node.js 22.12 or later. Each project has its own scenes, title, planner, scripts and polls. One project can use the studio at a time. Close the window to switch projects.

## Rehearse

1. Open **Computer Setup**. Check the streaming tool, microphone and camera. If FFmpeg is missing, use the built-in download button.
2. In **Live Studio**, choose **Share source** and the test picture. Switch off the microphone, camera and desktop audio for a silent rehearsal.
3. Ask Codex to test the encoder or measure local delay. The delay test sends the picture to a receiver on this computer.
4. Save scenes, add music, edit the layout and prepare your show. To use a planner or banner draft button, ask Codex **“Handle pending Evani Live requests.”** Drafts wait for up to 15 minutes. You review the banner preview in the studio.

## Connect Google

Ask **“Connect Google to Evani Live.”** Codex opens the studio and starts sign-in. If the studio already has a working connection, it checks the channel and skips the browser.

On the first connection, select the JSON for a Google **Desktop app** OAuth client in the Windows file picker. If you need one, cancel the picker and follow the steps under **Computer Setup → YouTube**. Select a Google Cloud project, [enable YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com), configure the consent screen and [create a Desktop app client](https://console.cloud.google.com/apis/credentials). Add your account as a test user if the app is in testing. Download the client JSON and ask Codex to connect again.

Choose the account for your channel and review access on Google's page. Codex reports the verified YouTube channel. Ask **“Which YouTube channel is connected?”** to check progress. You can cancel or sign out in Computer Setup.

Evani Live keeps the client and sign-in encrypted on this PC. Select the file only in the studio picker. Keep JSON, login codes and passwords out of chat. The optional API key can read public data but cannot authorize a broadcast.

## Broadcast

Verify the title, visibility, source, sound and camera before you click **Go live**. The initial setting is Unlisted, which means anyone with the link can watch. Pick Private for a private broadcast. The final confirmation is in the studio window. Use **End stream** there to stop. Closing a Codex conversation does not end a broadcast.

## What stays local

The plugin keeps settings and the encrypted YouTube connection under `%APPDATA%\Evani Live Codex`. Saved artwork, thumbnails and chat logs use the selected project. Source lists and chat text can be returned to Codex when you ask for them. The plugin does not migrate Evani.App secrets or sessions.

Evani.Link reception needs a separately configured agent. USB phone cameras need Android Debug Bridge. The deck editor saves locally. Pairing the Evani.App phone remote, Evani Center metrics, app workflow dispatch and pausing other Evani.App jobs are outside the standalone studio.

If tools are missing, reopen Codex and start a fresh chat. If an encoder check fails, use Computer Setup to recheck the streaming tool or try another encoder.
