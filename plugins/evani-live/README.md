# Evani Live for Codex

Ask Codex **“Open Evani Live for this project.”** The standalone studio opens in its own window. It works on Windows x64 with Node.js 22.12 or later. Each project has its own scenes, title, planner, scripts and polls. One project can use the studio at a time. Close the window to switch projects.

## Controls and voice

- **Screen** opens a picker. Choose a picture, then **Use source**. **Guests** opens Group Studio. You decide whether to connect, invite people or share media there.
- **Stream details** shows your thumbnail, title, description and visibility. Click **Edit** for the full text, replacement artwork and audience. **Output quality** shows resolution and frame rate, plus target bitrate offline or actual bitrate and drops on air. Open it for settings or diagnostics.
- **Mic** controls the broadcast input. With it enabled, select **Check mic level** for a local input reading during rehearsal. On air the input meter runs while the simple studio is visible. This measures the selected input before mixing. Select the mic and adjust gain, desktop audio, ducking, voice compression and EQ in **Settings**. **Chat** shows messages, emoji and polls. Click a paired shared screen in **Sources** to switch to it. A device the window cannot identify or read shows an unavailable level.
- Use the sliders in the header for advanced controls, device selection, readiness, music, chat and health. The gear opens Computer Setup. Use the studio tab to return.
- Talk to Codex in the project chat or type your request there. The plugin uses its MCP connection. Dictation is separate from the broadcast mic. Your audience may hear spoken commands via that mic, desktop audio or room audio. Check all audio paths before saying anything private.
- **Review & go live** opens the review. Only your final **Go live** click starts the broadcast.
- On Windows, **Settings → Intro video → + Add video** remembers the file for this project. Keep the original in place. Expand the row to preview the clip or choose **After intro**. The clip plays once with its own sound before the selected scene and audio take over. **Skip intro** switches early. Check the opening scene in Review when using a show plan.
- **Auto SEO** is on at each review, including Group Studio. It prepares the title, description and keyword tags from your saved details. Click the tag count to review them, or enter **Today’s topic** to replace the previous episode’s text and links. **Done** keeps edits for this broadcast only. Uncheck **Auto SEO** to use the saved text. You can also give Codex your topic in chat before opening Review.

## Rehearse

1. Open **Computer Setup**. Check the streaming tool, microphone and camera. If FFmpeg is missing, use the built-in download button.
2. In **Live Studio**, choose **Screen** and the test picture. Switch off the microphone, camera and desktop audio for a silent rehearsal.
3. Ask Codex to test the encoder or measure local delay. The delay test sends the picture to a receiver on this computer.
4. Save scenes, add music, edit the layout and prepare your show. To use a planner or banner draft button, ask Codex **“Handle pending Evani Live requests.”** Drafts wait for up to 15 minutes. You review the banner preview in the studio.

## Direct the studio from Codex

For quick changes, ask for several actions together. For example, “Switch to Screen only, mute my microphone, and set desktop volume to 50%.” Codex can send up to 16 controls in one call and read back the result. If a step needs your review or fails, subsequent steps wait for a new request. Earlier changes stay in effect. Keep the studio open for the fastest response.

Ask Codex to read the current settings first, then make the changes you want. Try these requests.

- “Open the mixer, lower desktop sound to 60%, and dip it by 12 dB while I talk.”
- “Move my camera to the upper right, put the banner along the bottom, and show me the full preview.”
- “List my microphones and check which graphics card handles encoding.”
- “Add the tracks in this project to my playlist and route them to viewers only.”
- “Write a show script that switches to my opening scene, waits ten seconds, then cuts to screen only.”
- “Check the schedule and prepare tomorrow’s show for review on YouTube.”
- “Show me the current poll results and check the stream for dropped frames.”

Codex can also manage the stream deck, shortcuts, dynamic display, break card, camera tests, local defaults, branding, interactive banners, chat moderation and lost sources. Computer Setup defaults apply to all projects. This stream’s device overrides end with the broadcast. For project media, use a relative path or the studio’s file picker.

Some actions open a review in Evani Live. The review shows the proposed action and waits for your decision. A queued request has no effect until you apply it. New production reviews expire after five minutes or if the reviewed setup changes. Codex can check the result after you respond.

## Connect Google

Ask **“Connect Google to Evani Live.”** Codex opens the studio and starts sign-in. If the studio already has a working connection, it checks the channel and skips the browser.

On the first connection, select the JSON for a Google **Desktop app** OAuth client in the Windows file picker. If you need one, cancel the picker and follow the steps under **Computer Setup → YouTube**. Select a Google Cloud project, [enable YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com), configure the consent screen and [create a Desktop app client](https://console.cloud.google.com/apis/credentials). Add your account as a test user if the app is in testing. Download the client JSON and ask Codex to connect again.

Choose the account for your channel and review access on Google's page. Codex reports the verified YouTube channel. Ask **“Which YouTube channel is connected?”** to check progress. You can cancel or sign out in Computer Setup.

Evani Live keeps the client and sign-in encrypted on this PC. Select the file only in the studio picker. Keep JSON, login codes and passwords out of chat. The optional API key can read public data but cannot authorize a broadcast.

## Private planning and camera effects

Open **Planner → Producer** before streaming. **Talk to Producer** starts a GPT-Live 1.2 audio call. Use **Draft my shows** and let Producer finish reading the ideas back. End the call, check times and agendas, then save the local drafts you want. Choose **Schedule on YouTube** separately. Planning uses your computer microphone and plays replies locally. Each conversation is limited to about $1 (just under 20 minutes).

Use **Layout → Camera background** for local blur or a replacement image. Rehearse with the selected effect. The app saves a resized copy on this PC. Choose **Off** for the original picture.

To use two local webcams on Windows, set the first one in **Computer Setup**, then open **Scenes → Set up two cameras**. Choose the second webcam and click **Use both cameras**. Both pictures appear side by side, or stacked in Evani’s custom portrait output. The desktop picture stays hidden. The audio mix stays the same. Switch scenes to return to a single camera or a screen share.

## Broadcast

Verify the title, visibility, source, sound and camera before you click **Go live**. The initial setting is Unlisted, which means anyone with the link can watch. Pick Private for a private broadcast. The final confirmation is in the studio window. Use **End stream** there to stop. Closing a Codex conversation does not end a broadcast.

For dual-format shows, choose **Add 9:16 · Find stream** in Review. Select the Studio event, then match the Vertical canvas settings. Choose YouTube Fit or Crop for a single upload. **Wide + custom 9:16** requires a separate vertical key assigned to the same event in Studio. Check the Studio previews and allow twice the upload bitrate. [Mobile Shorts viewers see portrait](https://support.google.com/youtube/answer/2474026?hl=en), while a regular phone watch page stays wide. [Scheduled shows are excluded from the vertical live feed](https://support.google.com/youtube/answer/13822251?hl=en).

**Agenda** in the private Dynamic panel keeps notes and completion marks off the program. Enable Producer to send the PC microphone, current and next topics, stream title and recent viewer chat to GPT-Live 1.2. Screen input is optional. The private cues expire in 15 seconds. Producer stops near $20 estimated spend per broadcast. Both Producer modes need a host API key in `EVANI_OPENAI_API_KEY` or `OPENAI_API_KEY`. Never enter the key in chat.

## Stream together

Open **Group Studio** and connect each Evani Live installation to the same room service. Use **Start local rehearsal** to try the controls on this PC. For friends on separate computers, paste the private room service link supplied by the host. Once connected, **Copy service link** copies the full link for other guests.

1. Copy your friend code, enter a friend's code, and have them accept your request. The room owner creates a room and invites up to three friends. Each friend accepts the room invitation.
2. Switch on your camera or microphone in Group Studio. Anyone with screen permission can choose a screen or window. The owner chooses which shared screen goes into the broadcast. Use **Listen to room** with headphones to hear other participants.
3. Use **Review & go live** inside Group Studio to broadcast the group preview. The owner confirms on their connected YouTube channel. The broadcast shows one screen and up to four cameras, with audio from the group microphones.
4. The owner can mute or remove a guest and turn off camera, microphone, screen and file permissions individually. Drop a file of up to 256 MiB onto a friend's card, or choose it there. The recipient selects **Accept & save** and chooses where to save it before transfer begins.

Run the bundled room service from the plugin directory with `node dist/roomService.cjs`. It listens on `127.0.0.1:7926` by default. For remote use, keep the service on loopback behind a trusted TLS proxy or tunnel that forwards WebSocket upgrades and authorization headers. Generate a random 64-character lowercase hex access code, save it in a private file, and set `EVANI_ROOM_ACCESS_FILE` to that file's path before launching the service. Give guests a link in the form `wss://your-room-host.example/#ACCESS_CODE`. The app uses that code at sign-in and keeps the saved copy in the operating system's credential protection. Share the link privately and replace the code file and restart the service if the link needs to be revoked.

The service stores friend relationships and relays connection information. Camera, screen, microphone and file data use direct WebRTC connections. A shared private network can help if a guest's network blocks direct connections. The service accepts `EVANI_ROOM_PORT`, `EVANI_ROOM_BIND`, and `EVANI_ROOM_DATA` as environment variables. Keep the service and its proxy online while guests are connected.

On the Windows host, save the public `wss://` address in `%LOCALAPPDATA%/EvaniLive/GroupRoomService/service.url` and place that service's access code in `access.code` in the same folder. **Connect to my room service** in Group Studio uses those files. Guests connect with the link the host copies from the app.

## What stays local

The plugin keeps settings and the encrypted YouTube connection under `%APPDATA%\Evani Live Codex`. Saved artwork, thumbnails and chat logs use the selected project. Source lists and chat text can be returned to Codex when you ask for them. The plugin does not migrate Evani.App secrets or sessions.

Evani.Link reception needs a separately configured agent. USB phone cameras need Android Debug Bridge. The deck editor saves locally. Pairing the Evani.App phone remote, Evani Center metrics, app workflow dispatch and pausing other Evani.App jobs are outside the standalone studio.

If tools are missing, reopen Codex and start a fresh chat. If an encoder check fails, use Computer Setup to recheck the streaming tool or try another encoder.
