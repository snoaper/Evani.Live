# Evani Live for Codex

Run a YouTube Live studio from a Codex conversation on Windows. Set up scenes, mix audio, prepare a show, and check the preview in a dedicated studio window. Going live still takes a click in that window.

[**Download for Windows x64**](https://github.com/snoaper/Evani.Live/releases/latest/download/Evani-Live-Codex-win-x64.zip) · [Studio guide](plugins/evani-live/README.md) · [Release notes](https://github.com/snoaper/Evani.Live/releases) · [MIT license](LICENSE)

![Evani Live showing an offline rehearsal with a test picture, scenes, camera and audio controls](docs/studio.png)

## Simple studio

The main preview uses the existing studio renderer. Click **Screen** to choose a source, **Scenes** to switch, **Layout** to arrange layers, or **Guests** to open Group Studio. Check the thumbnail, description, visibility, output quality and mic input beside the picture. Use voice or text in your Codex chat to control the studio. [Controls and examples](plugins/evani-live/README.md#controls-and-voice).

### Save and switch scenes

On Mac, arrange the picture in **Layout** and **Edit 9:16**, then choose **Scenes → Add scene**. Name the shot and save it. Under **Edit scenes**, rename a saved scene, replace its framing with **Use current setup**, or delete it. Editing a built-in saves a copy. After reopening the studio, approve the screen and camera sources before recalling them. Backgrounds follow each camera.

Open **Studio tools → Dynamic side view** on Mac, or toggle **Dynamic panel** in Presenter. Its Settings tab shares the studio’s scene picker, camera backgrounds, sound and output controls. The separate **Dynamic demo** uses simulated sources for rehearsal.

On Windows, **Scenes → Add scene** copies the current single-camera or screen layout. **Edit scene** opens the layer editor. Studio, Project Setup and the Dynamic panel use the same scene names and camera presets. Changes stay on the computer where you made them.

Choose **Scenes → Delete scenes** to clear unused layouts without switching to them. Check the name before confirming each deletion. On Mac, deleting a saved layout leaves the picture in place. Use **Hide** or **Show** to tidy up the five built-in shortcuts. On Windows, deleting the current scene switches to another layout. Keep at least one scene that works without a second camera.

### Show two cameras

Use this scene when you want two angles on air together, such as your face and a desk camera. The two pictures fill the frame side by side. Evani’s custom 9:16 output stacks them vertically. YouTube’s automatic vertical formats still use the widescreen picture.

- **Mac** — Choose **Scenes → Two cameras**, check the camera names and click **Show both cameras**. If prompted, use **Find cameras** to give the studio camera access. During a stream the button says **Show both on stream**. Choose **Scenes → Camera only** to keep the first camera and release the second.
- **Windows** — Choose your main webcam in **Computer Setup**. Under **Scenes → Set up two cameras**, select a different local webcam and choose **Use both cameras**. Switch to another scene to leave the split. The saved **Two cameras** scene lets you return.

The desktop picture stays hidden. Your microphone and desktop sound keep their current settings, so mute desktop sound separately if needed. Each camera keeps its own background. Check both crops and backgrounds in the preview before going live.

### Set up Producer on this computer

While off air, open **Computer settings → OpenAI API key → Add key**. Paste a key for a project with GPT-Live 1.2 access and click **Save key**. Mac uses a separate Keychain item. Windows stores an encrypted copy under your Windows account. **Configured** means a key is available. You can **Change key** or **Remove** it without displaying the saved value.

Voice planning and live cues use this API key. The agenda and timed teleprompter work without it. You can also set `EVANI_OPENAI_API_KEY` or `OPENAI_API_KEY` in the host environment. The Mac server also checks `OPENAI_API_KEY` in a private `.env.local` in its launch directory. Removing a saved key leaves external settings intact. Keep keys out of chat, projects, templates and release packages.

When deploying the Mac studio, keep `evani-openai-keychain` beside `evani-server.cjs` so Settings can save and retrieve the key.

### Talk to Producer before going live

For **one complete show**, open **Schedules → Plan stream → Talk to Producer** on Mac or **Planner → Lineup → Talk to Producer** on Windows. Choose **Start conversation** to talk through the show, or type the idea. End the call to edit the transcript if needed. Paste exact public HTTPS addresses for any games, posts or demos. Producer can suggest a familiar homepage, but cannot open a URL or read a linked document. Include the details you want covered.

Producer opens below the lineup. Select a segment and type directly in its large **Private script** box, even during a conversation. On Mac, use **Script** and **Picture** to switch between editing and checking the selected shot. Switching views keeps your changes. Save the draft to keep them after closing the editor.

**Start conversation** shares your microphone and a copy of the current show with OpenAI, including unsaved edits, the listing, date and time zone, selected segment, topics, durations, shots, public links, private scripts, notes and any transcript in the panel. During the call Producer follows the selected topic, duration, shot and a short excerpt around the words you edit. Start a new call to share the whole updated lineup again. Screen and camera video, device IDs and unrelated shows stay out of the call.

**Build lineup** ends the call and sends the current lineup, brief, transcript and any saved speaking guide to your signed-in Codex subscription. It drafts a title, description, running order, timings, shots, links and private scripts. Review the links and scripts, choose **Use lineup**, then edit or rehearse. **Undo draft** restores the previous outline before further edits. Saving and scheduling are separate.

For an existing Evani JSON proposal, choose **Open lineup file** in the Producer panel. The file is validated locally and shown for review without a model call. It contains private script text. Share it only with people who should see those notes. If you edit the show while a draft is being prepared or reviewed, go back and build or open it again before applying it.

For **several ideas**, use the calendar conversation below.

Open **Schedules → Producer** on Mac or **Planner → Producer** on Windows. Choose **Talk to Producer** to start a private microphone conversation. Ask for a few ideas, refine them, then choose **Draft my shows**. Wait for the readback and select **End conversation**. Review up to three drafts. Each has an editable title, private agenda and local start time. Check the suggested times, especially if you spoke a relative date. **Save draft** keeps the plan local. Scheduling on YouTube is a separate confirmation.

The call shares microphone audio with GPT-Live 1.2 and plays the replies on your device. It runs only off air. Evani keeps the working transcript in memory and closes the microphone when you end the conversation or leave the planner. At $0.05 per minute, each planning call stops just before 20 minutes, about $1. **Add draft** also works without an API key.

### Choose a thumbnail by voice

During the private conversation, say **“Make three thumbnails”** after Producer reads back a draft. For an upcoming YouTube event, say **“Make thumbnails for my next stream.”** On Windows this looks at scheduled events linked to the Planner. If several shows are listed, say **“Make thumbnails for show two.”** Check the displayed title, channel and time before choosing.

- **“Number two”** keeps the second image on a draft or previews it for a YouTube event. For a new draft, finish the call and save the draft to keep the picture.
- **“Publish number two”** sends the selected image straight to the displayed upcoming event on YouTube. Nothing else on the event changes. It never schedules a draft or starts a broadcast.
- **“Cancel thumbnails”** dismisses the options. A Codex job already running can finish in the background.

Evani gives only the show title to a local Codex image job. Sign into a current Codex CLI with ChatGPT on the computer running Evani. On Mac the bundled CLI is also detected. Requests use Codex subscription limits. There is no Images API fallback. The GPT-Live voice call continues to use the API while you talk or wait. The studio runs one image job at a time, up to eight sets per hour.

### Camera backgrounds

Choose a background for each camera. **Off** restores the original view. **Blur** softens the room. Photos and silent looping videos run locally. Preview every camera before going live. Changes to a live camera appear immediately, and the cutout can miss details.

- **Mac** — Turn on the camera and open **Camera background → Add image or video**. Name the preset and click **Save and use**. Choose JPG, PNG or WebP up to 20 MB or a playable MP4, MOV or WebM up to 150 MB. **This session only** means the preset will need to be added again.
- **Windows** — In **Layout → Camera background**, select the camera. Use **Replace** for a photo or **Video** for a clip. Video import needs the streaming tool. Click **Save as template**, name it and click **Save**. Choose a camera and use **Templates → Apply** to reuse it. Camera assignments persist across projects. Webcam and USB phone effects run at up to 720p at 30 fps before placement. Test clips include the effect.

### Intro and banner templates

Under **Intro video**, choose **Save as template**, name the clip and click **Save**. Later, open **Intro templates**, select one and click **Use**. Check the opening switch separately. Mac keeps a local copy. Windows remembers the original file and volume, so keep that file in place.

For banners, enter a template name and click **Save template**. **Load a template** fills the editor. Review it before changing the output.

- **Mac** — In **Banners**, edit the headline, optional second line, style, placement and accent. **Show in preview** clears when streaming or recording starts. Use **Show on output**, **Update on output** or **Hide banner** during the show. Templates are local to the channel.
- **Windows** — Open **Studio tools → Project setup → Edit branding → Banner templates**. Loading keeps the project logo and locks. Enable branding and save to apply it across scenes. During a stream, **Save and show on stream** changes the live picture.

### Dual output on Windows

1. Set up **Stream now** or an upcoming event in YouTube Studio. Enable Auto-start and use a dedicated, idle widescreen stream key. Set the audience and visibility.
2. In Evani Live, open **Review → Add 9:16 · Find stream** and choose that event. Match **Formats** to YouTube Studio. **YouTube Fit** and **YouTube Crop** send one landscape feed. Set the corresponding Vertical canvas layout in Studio.
3. For **Wide + custom 9:16**, assign a different, uniquely named reusable key via **Vertical canvas → Encoder** in Studio. Pick the same second key in Evani, edit the portrait framing and confirm both assignments before going live. Allow roughly twice the selected upload bitrate.
4. Check whether YouTube is receiving the second feed. Only Studio shows its actual assignment. If it fails during a show, the widescreen feed can keep running.

The [normal watch page stays widescreen](https://support.google.com/youtube/answer/2474026?hl=en) on phones as well as PCs. The portrait version is for the mobile Shorts feed. [Scheduled shows are excluded from vertical live discovery](https://support.google.com/youtube/answer/13822251?hl=en). Use public **Stream now** to be eligible. Placement is up to YouTube.

### Private agenda and live producer

Keep the studio, your notes and any browser opened from the agenda outside every captured area. On Windows, choose **Dynamic screen** on a display wider than 16:9. On Mac, move the studio off the shared display before confirming **Studio is outside the capture**.

#### Agenda and links

Open **Agenda** in the Dynamic panel. Enter one topic per line. To attach a private link, use `Camera comparison | https://example.com`. Save, then use **Done & next** or click a topic to jump to it. The studio saves the list and links locally and resets progress each show. Windows starts from the planned show's playlist when available. The list works offline.

Open **Templates**, enter a name and click **Save template**. To reuse it, select the name and click **Use**. This replaces the current agenda, keeps the saved links, resets progress and leaves the page private. Choose **Update from agenda** to replace a template. Templates are available across shows in this Mac browser or the current Windows project.

Choose **Producer** to match channel colors locally or **Codex** to use your ChatGPT subscription through the signed-in Codex CLI. Codex receives the channel name, available banner and logo, stream title and topics. Links stay out of the design request and live cues. **Exported HTML includes your links.** Check where your browser will open before following one.

- **Windows** — Choose **Open page** or **Save HTML**. The protected agenda window stays private, including when you say **“Okay, agenda today”** while Producer is listening.
- **Mac** — Choose **Build page** and review the private preview. **Download HTML** saves a copy. To show viewers the topics, enable **On air with voice** and say **“Okay, agenda today”** while Producer listens. Both video formats show the agenda without links. Say **“Hide the agenda”** or click **Take off air** to return. Review the page again after changing topics.

#### Plan and schedule a stream

On Mac, open **Schedules → Plan stream** or choose a day on the calendar. You can also add a date to **Agenda → Show lineup**. On Windows, open **Project Setup → Planner → Lineup**. Enter the stream title, what viewers can expect and the local date and start time above the segments.

Add **Minutes** to each segment for estimated start times. Moving a segment keeps its script, link, shot and length together. If a length is blank, later times stay blank until you fill it in. Only **Next** advances the show.

Choose **Save draft** on Mac or **Save to Planner** on Windows to keep a dated plan locally. Reopen it from the calendar with **Show lineup** on Mac or select the plan and open **Lineup** on Windows. The private lineup stays on that installation. Approve capture sources again when needed.

To create a YouTube event, choose **Schedule on YouTube** on Mac or **Review YouTube schedule** on Windows. Check the channel, time, visibility and audience before confirming. Scheduling and going live are separate actions.

#### Rehearse a show and run it with Next

1. Off air, open **Agenda → Show lineup** on Mac or **Project Setup → Planner → Lineup** on Windows. Give each segment a topic, a shot and an optional private script or HTTPS link. Use the up and down arrows to move everything together.
2. Choose **Rehearse** to walk through the order and **Edit segment** to make changes. On Mac, **Check show** checks local pictures, output dimensions and mic state. Stream review rechecks the assigned sources. On Windows, **Preview link** loads a page muted. Check the game, its controls and audio before going live. Site login, gameplay, audio quality and delivery to YouTube need a real rehearsal.
3. Save your dated plan or choose **Save lineup** for an undated show. Rehearsal does not advance your live agenda. On Windows, a saved lineup is independent of later playlist edits. For a scheduled plan choose **Load today’s plan** in Live Studio. Keep the studio out of the capture.
4. In the private Agenda, choose **Start lineup** on Mac (**Try lineup** off air) or **Start** on Windows. **Next** switches to the selected view and advances the topic and script. Live cues use the updated topic if Producer is enabled. You play the game yourself. There is no timer. Leave automatic Director switching off while using guided shots.
5. **Step away** pauses the prompter while you improvise. Your mic and picture stay on. **Resume** returns to the current segment and reading position. **Next** can move on directly. **Finish** ends the guide and returns to the studio view. It never ends a broadcast.

For a game, use a camera introduction, a full-screen game segment and a return to the camera for the verdict.

- **Mac** — Choose **Show window · link**, paste a link, click **Open show window**, then choose **Full screen** in that tab. In the lineup choose **Share window** and approve only that tab with its sound. Evani can reuse the tab for subsequent links. A browser may block embedding or focus. Open those games separately and assign their already shared windows. A game view fills the program frame while keeping its aspect ratio. Custom portrait framing still applies. Select the intended screen again after reloading the studio.
- **Windows** — Leave the muted show window prepared, approve the required sources with **+ Allow** in Director, and open **Agenda → Set up segments**. Assign approved shots and choose **Check setup**. The private panel verifies sources again on Start. **Use window** brings the game forward for play. Windows keeps the panel accessible and uses a separate 16:9 window for the program. A new broadcast needs fresh approvals.

#### Live cues

**Producer** starts only when enabled during a live stream. It sends the studio microphone, title, current and next topics, and recent viewer chat to OpenAI’s GPT-Live 1.2. **Check**, **Chat** and **Try this** cues appear at the top of the private panel for up to 15 seconds. Set the text to **22**, **28** or **36** pixels. On Windows, click **Aa** to cycle sizes. On Mac, try **Sample cues** before the show. The model's voice stays out of the show. Mute, take a break or press **Pause** to stop monitoring.

Video is optional. Windows uses a PC mic and can share the on-air screen at about one frame per second. It runs independently of the Mac. On Mac, **Include outgoing video** shares the program picture. While Director is active, video sharing also sends approved previews to OpenAI, including shots viewers cannot see.

At [GPT-Live 1.2 rates](https://developers.openai.com/api/docs/models/gpt-live-1.2), three active hours cost about $9 for audio or $12.60 including video. Evani stops Producer as the estimated cost approaches $20 per stream and leaves the broadcast running. The estimate includes reconnects within that broadcast. Check actual charges in your OpenAI project.

#### Director

Director starts **Off**. It switches pictures while Producer keeps listening to one studio mic. **Any approved source can go on air.** Check every view for private windows and notifications before allowing it.

1. On Windows, start Producer, open **Director** and select **+ Allow** beside each source. A USB phone must already be active as the main camera or camera spot. On Mac, add screens in **Screens**, then choose a Director mode under **Agenda** and check the sources you want.
2. Approve up to four cameras and four screens or windows. Choose the host camera first so it is **Camera 1**. Check the numbers after changing sources.
3. Use **Voice only** for manual cuts without requiring video sharing. Say **“Just me”**, **“Camera two”**, **“Screen one”** or **“Back to screen”** as a separate request. **“Zoom in on me for a second”** takes the host shot for five seconds.
4. To let Producer switch shots itself, opt into video sharing and choose **Auto + voice**. Say **“Hold shot”** to stop automatic cuts while keeping voice commands available.

To stop all Director cuts immediately, click **Turn director off** on Windows or **Director off** on Mac. Check the program picture and choose a scene manually if needed. **Pause** also stops Producer listening.

#### Speak like me

Open **Computer settings → Speak like me** while off air. Write a few lines about your rhythm, how you talk to chat and what you’d skip. Or ask Codex “Set up my Evani Live speaking profile.” On Windows, review the proposed wording and choose **Apply**. Reopen Settings to see it.

- **Mac** — **Build from replays** samples up to 16 recent, ready transcripts on this Mac for the connected channel. Save a separate profile for each channel.
- **Windows** — **Choose transcripts** accepts up to 16 local UTF-8 TXT, SRT or VTT files, up to 2 MB each and 8 MB total. The guide belongs to this Windows account across shows.

Use solo shows when possible. The analyzer counts patterns in English captions and cannot reliably separate guests. **Save profile** keeps your guide and summary locally. You can edit or remove it at any time. Removing it leaves your replays alone.

In **Teleprompter → Edit script**, click **Speak like me** to send just the draft and saved profile to subscription Codex. Raw replay transcripts stay local. Review names, claims and prices, then choose **Use this draft → Save script** or **Keep original**. The rewrite limit is 12,000 characters on Mac or 3,800 JSON-encoded bytes on Windows. Longer scripts can be read without rewriting.

#### Teleprompter and off-air demo

Open **Teleprompter** in the private panel. Enter one script and choose **Save script**. Drag the reading marker under your camera or focus it and use the arrow keys. Choose a pace, then press **Play**.

- **Words per minute** is the default. It starts at 150 and adjusts from 60 to 240. This mode works offline.
- **Follow my voice** uses the live Producer microphone transcript. Start Producer separately. The reader matches nearby words locally and waits through pauses, mute or a lost connection. It never starts another microphone or sends the saved script. If you skip ahead or improvise, read a few words near the marker or switch to timed reading.

Both studios remember the pace, speed and marker position. On Windows, hiding the teleprompter pauses it. Keep a separate copy because closing the Dynamic panel clears the script. On Mac, the browser keeps a script for each show.

While off air, choose **Studio tools → Dynamic demo**. In **Teleprompter**, choose **Follow my voice**, press **Play** and click **Simulate phrase** to rehearse with the mic off. The desktop is simulated. Clicks never reach a live source or start a broadcast.

Click inside the simulated desktop to lock focus there. Double-tap **Esc** within 700 ms to unlock the studio controls. Holding the key counts as one tap. Switching applications still works.

### Local studio in Codex

Run `node scripts/preview.mjs --local` after installing the dependencies below. For broadcasting, [prepare the Mac encoder](#mac-encoder) once. Run `node .tmp/evani-server.cjs` and open [the studio](http://127.0.0.1:41783/) in the Codex in-app browser. One studio at a time controls the Mac. Use the same Codex tab if you pop it out or dock it. A second window shows **The studio is already open**. To move to another tab, first end any broadcast, close the original tab and click **Try again** in the other one. Keep the sending tab open while streaming. The Windows MCP server and guest rooms require Windows.

#### YouTube on this Mac

1. Click the connection prompt at the top or ask Codex to connect YouTube. Use a Google Desktop OAuth client from a project with YouTube Data API v3 enabled. Select the JSON or enter the client ID and secret directly in the studio. Keep these out of chat. See [Google setup](plugins/evani-live/README.md#connect-google).
2. Select **Approve with Google** and choose your channel. Return to the studio and look for the channel name and **Saved on this Mac**. Reopening the studio and restarting the bridge restore and verify the channel automatically. This never starts a stream or activates devices.
3. If Google withdraws the grant, use **Reconnect YouTube** to approve again. The studio reuses the saved Desktop client. It retries temporary network and Keychain failures automatically. A locked Keychain must be unlocked before it can restore or save. **Session only** means the sign-in has not been saved.

On macOS, the local build uses Swift via `xcrun`. Keep `evani-youtube-keychain` beside `evani-server.cjs` when deploying the build. The helper uses one local Keychain item named **Evani Live · YouTube** under your macOS login. It saves the Desktop client when you continue, then the refresh token and verified channel ID after approval. Access tokens stay in memory. The studio never stores Google credentials in browser defaults. A missing helper permits session-only sign-in. If the saved item is corrupt, the studio offers a confirmed reset.

**Disconnect → Disconnect all windows** removes the local client and grant for this Mac login. You can also revoke access in your Google account. Disconnect and account changes are unavailable during a broadcast. If another window changes accounts, reopen Review and check the channel before going live.

#### Plan streams on this Mac

Open **Schedules** above Settings while the studio is offline. Pick a date or **Plan stream**, add a title and choose a local start time. **Save draft** keeps the plan on this Mac. To put the event on the connected channel, choose an audience and visibility, select **Schedule on YouTube**, then check the time and confirm. New plans start at Public. Existing events and drafts keep their selected visibility. You can include the current studio thumbnail, tags and category when scheduling. Local drafts store text, time, audience and visibility.

Select an upcoming event to copy its link, edit its details or reschedule it. **Review stream** opens a compatible scheduled event in the studio and preserves its YouTube link. No encoder connects until you click **Go live**. For a preassigned encoder, confirm its use in Review. Live checks that the assignment is idle and unique before sending video. Events missing an audience or configured for manual start need setup in YouTube Studio. Changes made in YouTube Studio appear after Refresh.

Codex can use the same calendar. With the Mac studio running, use `node scripts/evani-calendar.mjs list` for upcoming streams, drafts and the local time zone. See `node scripts/evani-calendar.mjs --help` for JSON input. This command uses a private socket for the current macOS user. It can save or remove local drafts and schedule or update YouTube events. It has no broadcast, credential or YouTube deletion commands. Scheduling never starts a stream at the scheduled time.

For **Shorts**, ask Codex to plan a finished portrait MP4 (up to 180 seconds and 256 MiB). Use `planShort` to save a local slot. The first release targets 18:00 local time. Each subsequent slot is drawn once, 18–24 hours after the latest recent or planned upload. The scheduler checks ordinary YouTube uploads too and avoids the two hours either side of upcoming livestreams. A blocked window needs review. Only use `scheduleShort` with the owner's explicit approval for automatic public release and audience. Check the channel, saved time and file first. YouTube handles publication after upload even if this Mac is off. Subscriber notifications are disabled for these uploads. Use `removeShort` for local plans only. Manage uploaded videos in YouTube Studio and check uncertain writes there before proceeding.

#### Widescreen and vertical on YouTube

A fresh setup starts at **Public**. Saved visibility and existing events take precedence. Check the visibility and audience before every show. YouTube controls actual exposure and [notification delivery](https://support.google.com/youtube/answer/7389684?hl=en).

1. Open **Review & go live**. The **Formats** control starts with **Wide + YouTube Fit** to keep the whole game visible. Switch to **Wide + YouTube Crop** for a centered portrait. The 9:16 preview is a local guide. On narrow screens press **Show** to expand it.
2. Open **YouTube Studio** from Review. For an immediate show, choose **Stream**, set up the title, thumbnail, visibility, audience and Auto-start with a dedicated idle encoder assignment. Check **Vertical canvas → Edit layout** and match **Fit to phone width** or **Center crop** before starting. YouTube generates the vertical view from the one widescreen feed, keeping a shared link and chat. See [YouTube’s format guide](https://support.google.com/youtube/answer/2474026?hl=en).
3. Return to Evani Live, select **Find stream** and choose the exact event. Verify the event ID, channel, title, sound, visibility, vertical layout and any assigned encoder before clicking **Go live**. Studio events retain their own listing. If a Studio event is unavailable, check Auto-start, channel, audience and stream assignment in Studio and refresh. Scheduled events allow reminders, but [YouTube excludes them from its vertical live feed](https://support.google.com/youtube/answer/13822251?hl=en).
4. **Widescreen only** skips the vertical check and allows a new broadcast with the local Auto SEO listing. For an existing event, set **Vertical stream off** in YouTube Studio if needed. Review overrides last for this review. To change the default, use **Output quality → Formats** and **Save as defaults**. YouTube’s public API does not expose a switch or a readback for Vertical canvas.

#### Testing vertical video off air

On Mac, choose **Wide + custom 9:16 → Test both formats** in Review. This encodes a short sample from both video canvases in memory. It needs no YouTube event, records no sound and saves no file. On Windows, **Preview 9:16 off air** shows a framing guide when no usable event is listed.

**Find stream** lists existing events on the connected channel. If one is missing, paste its YouTube Studio or watch link, or its video ID. Check the visibility and audience against Review. Never paste a stream key. On Mac, **Prepare private event…** lets you review the channel, listing and local time before **Create private event** schedules a real private event. Select it, set up Vertical canvas in Studio, then **Refresh event** and choose the separate vertical key. The local test cannot verify the assignment or delivery on YouTube.

#### Reconnecting a YouTube stream on Mac

If video delivery stops during a show, the studio displays **Reconnecting** and retries the original event for up to 90 seconds. Leave the studio open. Your watch link, chat, source and audio controls stay with the same event. **End stream** cancels recovery and ends the show. If YouTube finishes the event during the interruption, it cannot receive more video.

New Mac events have **Auto-stop** disabled. For an existing event, turn **Enable Auto-stop** off in **YouTube Studio → Stream settings → Additional settings**, then refresh the event in Evani Live. If recovery times out, check the event in YouTube Studio. End it there if you are done.

#### Custom 9:16 layout on Mac

Use **Activate vertical** beside Scenes and Layout if vertical output is off. Choose **Edit 9:16** beneath the guide. The camera starts below the screen. Drag it to move it and drag its lower-right corner to resize the frame. The dashed placeholder works even with the camera off. Adjust **Screen crop** from 0% (show everything) to 100% (fill the portrait), then drag the picture to choose the visible area. Arrow keys nudge the selected layer. Shift moves it farther. Use ↺ to reset only the portrait layout. You can adjust the layout during a custom stream. Intro, Break, and Camera only take over both pictures.

* **Wide + custom 9:16** sends two independently composed videos with the same audio mix. Budget for twice the selected bitrate and two encoders. In [YouTube Studio](https://support.google.com/youtube/answer/2474026?hl=en), assign a separate, uniquely named stream key to the vertical encoder for the same event. In Review, select that event and key and confirm the assignment. The app can check for known conflicts, but only you can verify the vertical assignment in Studio. If the encoder option is unavailable, use YouTube’s Fit or Crop modes or choose vertical only.
* **Vertical only · Custom** sends the portrait program through the main encoder. Disable Vertical canvas in Studio. Local recording in either custom mode captures just the portrait picture.
* Use **Save layout** beneath the crop slider to keep the framing and selected format for future tabs. You can move between Setup and Review while editing. Key selection and confirmation are never saved.

#### Automatic replay transcripts and Shorts ideas

Open **Replays → Allow captions** once, then approve both Google permissions for the same channel. Google’s [caption download API](https://developers.google.com/youtube/data/reference/rest/v3/captions/download) requires the additional YouTube permission. Cancelling leaves the existing sign-in usable. The Mac stores the verified grant in Keychain.

Every confirmed Evani Live broadcast on this Mac enters the queue, including private and unlisted shows. While the studio server is running and offline it checks for [replay captions](https://support.google.com/youtube/answer/6373554?hl=en), with progressively longer delays while YouTube processes them. It resumes after a restart. This uses the replay and requires no new recording or live latency change. Some replays have no downloadable caption track. Use **Try again** if one appears later, or import an older replay from this channel by link.

Use **Replays → Import all** to add the connected channel’s completed YouTube broadcasts, including streams made elsewhere. This enables **Auto-import channel streams**. While the studio server is running and off air, it checks for additional completed broadcasts every 30 minutes. Turn off the checkbox to stop channel scans. Shows confirmed by Evani Live still enter the local queue. A repeat import skips existing video IDs and preserves saved transcripts. Captions are checked separately in batches to leave room for streaming within YouTube’s daily request limits.

For exclusions, use a private file named \`exclusions.json\` in the channel’s Replays folder (mode 0600). Example content is \`{"v":1,"videoIds":[],"phrases":["Excluded show"]}\`. IDs are exact. Phrases match titles and descriptions regardless of case, punctuation or spacing. The same rules apply to channel scans, live confirmations and single replay imports. Excluding a show does not erase previously saved files.

**Replays** shows searchable, timestamped text, full TXT and SRT exports and up to six candidate **Shorts ideas** with links to their start times. These are local suggestions for review. No clips are published. Transcript files and queue state stay on this Mac under `~/Library/Application Support/Evani Live/Replays/` in a separate folder per channel. Disconnecting Google leaves saved transcripts on disk.

#### Studio setup and controls

- In **Settings → Intro video → + Add video**, choose a playable video such as an H.264 MP4 or WebM. Live saves its own copy in `~/Library/Application Support/Evani Live/Intro` and remembers the switch across restarts. Expand the row to preview with sound, replace the clip or remove the saved copy. Your original stays untouched.
- Select the scene you want viewers to see after the intro. **Review & go live** lets you uncheck **Play intro first** for just that broadcast. The encoder holds the first frame in silence until YouTube reports Live or 15 seconds pass. The clip then plays once, at its full length, with only its own audio. The current scene and enabled mic and desktop inputs take over automatically at the end. **Skip intro** makes the switch early. If the clip fails before launch, the studio stays offline. If playback fails on air, the studio holds back the scene and inputs until you choose **Cut to stream**.
- **Save as defaults** keeps your title, description, thumbnail, tags, category, camera framing, visibility, resolution, microphone selection, levels, EQ, voice compression and ducking in this browser. New tabs use that setup. Reloading this tab preserves its latest draft. **Restore defaults** reverts edits without activating devices or changing a running mic. Source sharing, audience confirmation and Google credentials are separate.
- **Screen** lists computers shared through Evani Link separately from this Mac. The Mac picker must approve each new screen. You can then change between approved sources without another prompt. **Stop sharing** releases that capture.
- **Stream mic** is independent of Codex dictation. **Desktop input** follows the screen. On a Mac, check **Include desktop audio**, then select **Share audio** in the picker if offered. Some sources only provide video. Changing screens switches desktop sound to the selected picture. Choosing a picture without audio silences the desktop input. A desktop mute stays in effect across changes. The microphone remains independent. **Ducking** lowers desktop sound during speech. **Steady voice** compresses loud speech and boosts softer levels. **Equalizer** adjusts bass, mids and treble. Break hides video and leaves audio unchanged.
- The **Mic input** switch and the **Stream mic** button control the same input. Selecting a mic while the switch is off leaves it off. A reload releases active devices. When the input is **Evani.Link Microphone**, Live asks for mono at 48 kHz with the browser's second layer of speech processing off.
- To compare a crackling voice, open **Equalizer** and select **Bypass effects**. This skips EQ and Steady voice while retaining mic gain, desktop audio and protection against loud peaks. **Restore effects** brings back the same settings. The comparison is temporary. With supported browsers, **Missing samples** shows the mic and mixed output counts since each track opened. These counters cover the browser before encoding. A zero cannot rule out noise already in the input or a later playback problem. Use headphones and mute the YouTube return while comparing.
- For PC sound use Evani Link build 0.7.10 or later on both computers. Allow **Computer sound** on the sharing PC. In Live, select that PC under **Sources**, leave **Desktop input** switched on and check for **PC sound** and a moving meter while the PC plays audio. **PC quiet** means Link is connected and sending heartbeats while the PC has no audio packets. The meter resumes automatically with fresh audio. **PC update needed** refers to the sender. **Mac update needed** refers to the receiver. After updating, press **Retry sound** to check audio without restarting the picture.
- Live takes one stereo feed from the selected Link screen and sends it to the desktop mix. It does not play this feed through the Mac speakers or use the Link microphone. Monitor through Link if needed. Mute in Link to silence local playback or switch off **Desktop input** to silence that source in Live. When using speakers, keep the microphone away from them or use headphones to prevent acoustic echo.
- Choose **Scenes → Camera only** to fill the program with a centered camera crop. The desktop stays hidden if the camera stops. The mic and desktop mix stay unchanged. Choose **Screen + camera** to restore your custom camera frame.
- Use **Layout** to crop the camera. Drag the frame, pull an edge, pick a shape or adjust the corner radius. **Reframe video** pans the image inside the crop. Arrow keys move the frame, Alt + arrows resize and Shift speeds these up. The editing handles never appear in the output.
- **Review & go live** offers local recording or YouTube. Check your sound, title, audience and visibility before the final **Go live** click. A warning appears if neither mic nor desktop can send audio. **Start stream with poll** defaults on and requests one poll once the broadcast is live and chat is available. You can untick it. Made-for-kids streams skip it. The exact video link and **Copy link** appear in the header when YouTube confirms the broadcast.
- At startup the browser builds up to 660 ms of video before sending the first batch. The encoder then uses the frame timestamps to pace delivery. Queued fragments drain in order. **Waiting for encoder** shows the age of the oldest unacknowledged data. The session stops at 10 seconds of backlog, a full 8 MiB buffer or a 15-second gap in video. Keep the studio open and visible. Switching panels preserves the preview, but background throttling can interrupt capture. Leaving the page ends capture. The latest local recording is saved in browser storage until replaced or cleared. Download it before recording again.
- **Chat** opens automatically when a broadcast begins. You can switch to **Settings** and back without losing an unsent reply. When the stream ends the studio returns to **Settings**. The chat connection and the opening poll have separate status messages. A poll error does not disable chat. If YouTube chat is disabled temporarily, the server checks again every 30 seconds without reposting the poll. Made-for-kids and ended chats stay off. Custom channel emoji artwork may be unavailable. A dash means YouTube has not supplied a count.
- Open **Output quality** in Settings. The standard H.264 targets at 30 fps are 8,000 kbps for 720p and 14,000 kbps for 1080p, following [YouTube’s encoder recommendations](https://support.google.com/youtube/answer/2853702?hl=en). Economy mode retains 3,500 and 6,000 kbps respectively. Low latency gives the player more room for buffering. Ultra-low prioritizes chat response. These choices are saved with the draft and defaults. DVR is requested with each event and the live panel shows what YouTube confirms. **Output quality** shows recent encoder output over approximately four seconds. This is measured locally and includes audio and container overhead. Compare camera, shared picture and canvas rates with the encoder. Repeated frames at the encoder do not measure motion in the original picture. A quiet desktop may supply few new frames. During a live event the server also checks YouTube stream health every 30 seconds and shows delivery warnings above the preview, including while Chat is open.
- Run the server only on a trusted Mac. Other processes under your account may inspect encoder arguments including the YouTube ingest key. Stop the local server when finished.

#### Automatic YouTube listings

**Review & go live** starts with **Auto SEO** checked. Each review prepares the title, description and YouTube keyword tags from the current stream details. Click the tag count to check or edit all three. If the topic has changed, type one line under **Today’s topic**. That gives the new episode a fresh listing without the previous text, links or keywords. Check the thumbnail and category separately.

- If there is no subject, add a topic or enter a title. Uncheck **Auto SEO** to use the original details. Changes made in the review apply to this broadcast only. **Done** returns to the checks. Only the final **Go live** click sends the listing.
- The writer uses the title, description and tags, or the new topic. It does not read the screen, listen to audio, inspect private project files or pull in chat. Typed edits take priority over a draft that arrives later. Keep hashtags in the description and enter YouTube tags as comma-separated keywords.
- On Apple silicon running macOS 26 or newer, the local build attempts to compile `preview/SearchCopy.swift` with the installed Swift toolchain. Place the resulting `.tmp/evani-seo` beside `evani-server.cjs`. With Apple Intelligence available, the bridge asks the on-device model for a headline, opening and keywords. No API key is needed. The Windows studio, offline demo and Macs without a usable model use the bundled text formatter. The formatter also checks suggested names and versions against the brief.
- In YouTube Studio, open the live event, choose **Edit** in **Stream settings** and scroll to **Tags**. For a saved video, use **Content → Live → Details → Show more → Tags**.

Run `node --test test/live-seo.test.mjs test/broadcast.test.mjs test/home.test.mjs` to check listing generation, the simulated publishing requests and Codex controls without going live.

#### Mac encoder

On macOS with the Xcode command line tools, run `node scripts/build-mac-encoder.mjs` from this checkout. It downloads pinned sources, builds FFmpeg 9.1 with libx264, AAC and the [Secure Transport RTMPS fix](https://github.com/FFmpeg/FFmpeg/commit/d06aa67601044d78b1914b77905c8fd550943670), and verifies encrypted output before creating `.tmp/ffmpeg`. It keeps system tools and existing encoders intact. An optional output path lets you build a replacement alongside an existing binary. This local build uses GPL components and stays outside the application bundle.

To recheck a trusted binary, run `node scripts/check-rtmps.mjs /path/to/ffmpeg`. The test generates five seconds of video and silent audio, sends them over an encrypted connection on this Mac, counts the received frames and discards them. It uses no account, capture device or YouTube event. Listing RTMPS support alone can miss the Mac write stall. If the check times out, rebuild before streaming. Keep the verified executable named `ffmpeg` beside `evani-server.cjs`. The server starts it for each broadcast.

### Offline UI preview on macOS or Windows

From this checkout with Node 22.12 or newer, run `npm ci --ignore-scripts` and `node scripts/preview.mjs`. Open `.tmp/Evani-Live.html` in a browser. This self-contained demo shares the React home, dock bindings and layout presets. It uses sample images and levels. Changes reset on reload. It has no Electron bridge, MCP connection, device access, room connection, sign-in or broadcast capability.

To check the shared controls without devices, run `npm run typecheck` and `node --test test/home.test.mjs`. The latter runs the real control handlers with a temporary project and simulated Electron window. The desktop release and its integration suite still require Windows x64. Build from this checkout before installing to use the new interface.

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

## Update an existing Windows x64 v1.4.1 installation

From a checkout with the dependencies installed, run `node scripts/pack-studio-update.mjs` to build `release/Evani-Live-Studio-Windows-Update.zip`. It includes a verified local model, an updater and **READ ME FIRST.txt** with installation and rollback instructions. Extract into a separate folder. Keep the original permanent installation, runtime and helpers. Close Evani Live and Codex before updating. This package can also update a previous Producer preview.

With Rust and the project dependencies installed on Windows x64, run `npm run typecheck` and `node scripts/check-windows.mjs` to test the Windows helper, panel, encoder layout, planner and updater. These checks use simulated inputs and leave devices closed.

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
