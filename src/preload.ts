import { contextBridge, ipcRenderer } from 'electron'
const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel,...args)
function listen(channel:string, callback:Function) {
  const receive = (_event: unknown, ...args: unknown[]) => callback(...args)
  ipcRenderer.on(channel, receive)
  return () => { ipcRenderer.removeListener(channel, receive) }
}
const buildLineup: import('./shared/lineupProducer').BuildLineup = (input) => invoke('studio:buildLineup', input)
export const bridge = {
  project: () => invoke('studio:project'),
  guide: () => invoke('studio:guide'),
  lineup: (request: import('./shared/windowsLineup').LineupRequest): Promise<import('./shared/windowsLineup').LineupResult> =>
    invoke('studio:lineup', request),
  buildLineup,
  onRequests: (fn:Function) => listen('studio:requests',fn),
  onNavigate: (fn: (page: string) => void) => listen('live:navigate', fn),
  onIntroChanged: (fn: () => void) => listen('live:introChanged', fn),
  openAIKey: (action: 'status' | 'save' | 'remove', value?: string): Promise<{ configured: boolean; saved: boolean; error?: string }> =>
    invoke('studio:openAIKey', action, action === 'save' ? value : undefined),
  speakingProfile: (request: import('./shared/speakingProfile').SpeakingRequest): Promise<import('./shared/speakingProfile').SpeakingResponse> =>
    invoke('studio:speakingProfile', request),
  segmentWindow: (action: 'status' | 'prepare' | 'preview' | 'show' | 'close', url?: string): Promise<{open:boolean;ready:boolean;id?:string;error?:string}> =>
    invoke('studio:segmentWindow', action, action === 'preview' ? url : undefined),
  planVoice: (request: import('./shared/plannerIPC').PlannerRequest): Promise<import('./shared/plannerIPC').PlannerResponse> => invoke('studio:planVoice', request),
  makeThumbnails: (title: string): Promise<string[]> => invoke('studio:makeThumbnails', title),
  chooseThumbnail: (target: import('./shared/producerThumbnails').ThumbnailTarget, image: string): Promise<void> => invoke('studio:chooseThumbnail', target, image),
  onProducerCommand: (fn: (command: import('./shared/windowsProducerIPC').ProducerCommand) => void) => listen('live:producerCommand', fn),
  producerReply: (reply: import('./shared/windowsProducerIPC').ProducerReply): Promise<string | null> => invoke('live:producerReply', reply),

  roomSettings: (): Promise<{ url: string; name: string; hostingHere: boolean }> => invoke('room:settings'),
  roomState: (): Promise<import('./shared/liveRoom').RoomState | null> => invoke('room:state'),
  roomConnect: (settings: { url: string; name: string }) => invoke('room:connect', settings),
  roomConnectHosted: (name: string): Promise<{ url: string }> => invoke('room:connectHosted', name),
  roomLocalService: (): Promise<{ url: string }> => invoke('room:localService'),
  roomDisconnect: () => invoke('room:disconnect'),
  roomCopyLink: (): Promise<void> => invoke('room:copyLink'),
  roomCommand: (command: import('./shared/liveRoom').RoomCommand) => invoke('room:command', command),
  onRoomEvent: (fn: (event: import('./shared/liveRoom').RoomEvent) => void) => listen('room:event', fn),
  roomAllowMedia: (kind: 'camera' | 'microphone') => invoke('room:allowMedia', kind),
  roomScreens: (): Promise<{ id: string; name: string }[]> => invoke('room:screens'),
  roomChooseDisplay: (id: string) => invoke('room:chooseDisplay', id),
  roomGoLive: (id: string, preview?: string): Promise<import('./shared/liveStream').LiveResult> => invoke('room:goLive', id, preview),
  roomProgram: (kind: 'audio' | 'video', data: ArrayBuffer) => ipcRenderer.send('room:program', kind, data),
  roomFileAccept: (peer: string, file: import('./shared/liveRoom').RoomFile): Promise<{ accepted: boolean }> => invoke('room:fileAccept', peer, file),
  roomFileChunk: (id: string, data: ArrayBuffer): Promise<void> => invoke('room:fileChunk', id, data),
  roomFileFinish: (id: string): Promise<{ saved: string }> => invoke('room:fileFinish', id),
  roomFileCancel: (id: string): Promise<void> => invoke('room:fileCancel', id),

  liveView: (projectId: string): Promise<import('./shared/liveStream').LiveView> => invoke('live:view', projectId),
  liveVisible: (projectId: string, on: boolean): Promise<void> => invoke('live:visible', projectId, on),
  liveRefresh: (projectId: string): Promise<import('./shared/liveStream').LiveView> => invoke('live:refresh', projectId),
  liveSetSource: (projectId: string, id: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:setSource', projectId, id),
  // Receive from Evani.Link (src/shared/liveLink.ts): 'retry' (look again)
  liveLink: (projectId: string, action: 'retry'): Promise<import('./shared/liveStream').LiveResult> => invoke('live:link', projectId, action),
  liveSetSettings: (projectId: string, settings: Partial<import('./shared/liveStream').LiveSettings>): Promise<import('./shared/liveStream').LiveResult> =>
    invoke('live:settings', projectId, settings),
  // "Restore my screen": the panels' strip given back now (src/main/liveStripCore.ts)
  liveStripRestore: (projectId: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:stripRestore', projectId),
  // "Reset dynamic display" while live: the side panel kept and opened again, the capture following it (src/main/liveStream.ts resetStripNow)
  liveStripReset: (projectId: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:stripReset', projectId),
  // The last stream's saved chat log, as a marked attachment for the orchestrator's message box (src/main/liveChatLogCore.ts)
  liveChatLog: (projectId: string): Promise<import('./shared/liveStream').LiveChatLogResult> => invoke('live:chatLog', projectId),
  liveSetMeta: (projectId: string, meta: { title?: string; description?: string; tagline?: string }): Promise<import('./shared/liveStream').LiveResult> =>
    invoke('live:meta', projectId, meta),
  liveIntro: (op: Record<string, unknown>): Promise<unknown> => invoke('live:intro', op),
  liveBackgroundVideo: (): Promise<{ id: string } | null> => invoke('live:backgroundVideo'),
  // "Save as default" / "Reset to defaults" (the Live tab's top right; src/main/liveStudioCore.ts LiveDefaults)
  liveDefaults: (projectId: string, op: 'save' | 'reset' | 'restoreSettings'): Promise<{ ok: true; words: string } | { ok: false; error: string }> => invoke('live:defaults', projectId, op),
  // Live Studio's music player (src/shared/liveMusicPlayer.ts): its playlist (op.kind get, pick, remove,
  // move, clear), what it is doing (for the panels and the stream deck), its sound for the stream while
  // viewers hear it down the music pipe (16-bit stereo, 48 kHz), and the panels' play and stop.
  liveMusic: (projectId: string, op: Record<string, unknown>): Promise<import('./shared/liveMusicPlayer').MusicPlayerView | { ok: false; error: string }> => invoke('live:music', projectId, op),
  liveMusicState: (projectId: string, state: import('./shared/liveMusicPlayer').MusicPlayState): Promise<{ ok: true }> => invoke('live:musicState', projectId, state),
  liveMusicPcm: (projectId: string, pcm: ArrayBuffer): void => ipcRenderer.send('live:musicPcm', projectId, pcm),
  onLiveMusicCmd: (cb: (projectId: string, kind: 'play' | 'stop' | 'reset') => void) => listen('live:musicCmd', cb),
  livePickThumbnail: (projectId: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:pickThumbnail', projectId),
  liveGoLive: (projectId: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:goLive', projectId),
  liveStop: (projectId: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:stop', projectId),
  liveVerticalOptions: (projectId: string, confirmId: string): Promise<import('./shared/liveStream').LiveVerticalOptions> =>
    invoke('live:verticalOptions', projectId, confirmId),
  liveVerticalEvents: (projectId: string, confirmId: string, eventId?: string): Promise<import('./shared/liveStream').LiveVerticalEvents> =>
    invoke('live:verticalEvents', projectId, confirmId, eventId),
  liveVerticalPick: (projectId: string, confirmId: string, eventId: string): Promise<import('./shared/liveStream').LiveResult> =>
    invoke('live:verticalPick', projectId, confirmId, eventId),
  liveAnswer: (projectId: string, id: string, yes: boolean, withPoll?: boolean, listing?: import('./shared/liveSeo').StreamListing, vertical?: import('./shared/liveStream').LiveVerticalChoice): Promise<import('./shared/liveStream').LiveResult> =>
    invoke('live:answer', projectId, id, yes, withPoll, listing, vertical),

  liveDownloadTool: (): Promise<import('./shared/liveStream').LiveResult> => invoke('live:downloadTool'),
  liveCheckTool: (): Promise<{ ok: boolean }> => invoke('live:checkTool'),
  onGoogleSetup: (cb: () => void) => listen('live:googleSetup', cb),
  liveCancelGoogle: (): Promise<import('./shared/liveStream').LiveResult> => invoke('live:cancelGoogle'),
  livePickClient: (): Promise<import('./shared/liveStream').LiveResult> => invoke('live:pickClient'),
  liveSignIn: (): Promise<import('./shared/liveStream').LiveResult> => invoke('live:signIn'),
  liveSignOut: (): Promise<import('./shared/liveStream').LiveResult> => invoke('live:signOut'),
  // Quick connect: the key goes to main once (checked there with YouTube, kept encrypted); it never comes back.
  liveApiKeyConnect: (key: string): Promise<import('./shared/liveStream').LiveKeyResult> => invoke('live:apiKeyConnect', key),
  liveApiKeyRemove: (): Promise<import('./shared/liveStream').LiveResult> => invoke('live:apiKeyRemove'),
  liveApiKeyGuide: (projectId: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:apiKeyGuide', projectId),
  liveCheckDelay: (projectId: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:checkDelay', projectId),
  liveOpen: (projectId: string, which: 'watch' | 'studio' | 'setup' | 'youtubeApi' | 'keyPage' | 'enableApi'): Promise<import('./shared/liveStream').LiveResult> => invoke('live:open', projectId, which),
  liveBreak: (projectId: string, on: boolean): Promise<import('./shared/liveStream').LiveResult> => invoke('live:break', projectId, on),
  liveRecover: (projectId: string, what: 'retry' | 'last' | 'card'): Promise<import('./shared/liveStream').LiveResult> => invoke('live:recover', projectId, what),
  liveTestEncode: (projectId: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:testEncode', projectId),
  // Its Camera panel (src/main/phoneCam.ts): a phone over USB or a webcam, hotkeys, the test video.
  // Cameras on a Mac (src/shared/macCamera.ts): the access state, ask for it, open System Settings.
  liveMacCamera: (action: 'status' | 'ask' | 'settings'): Promise<import('./shared/macCamera').MacCameraState> => invoke('live:macCamera', action),
  liveCamPreview: (projectId: string, on: boolean): Promise<import('./shared/liveStream').LiveResult> => invoke('live:camPreview', projectId, on),
  liveStagePreview: (projectId: string, on: boolean, big: boolean): Promise<{ ok: true; url: string | null } | { ok: false; error: string }> => invoke('live:stagePreview', projectId, on, big),
  liveCamRecheck: (serial: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:camRecheck', serial),
  liveCamTest: (projectId: string, seconds: number, sourceId?: string): Promise<import('./shared/liveStream').LiveResult> => invoke('live:camTest', projectId, seconds, sourceId),
  liveCamControl: (projectId: string, patch: { awb?: number; focus?: 'auto' | 'locked' }): Promise<import('./shared/liveStream').LiveResult> => invoke('live:camControl', projectId, patch),
  liveHotkey: (projectId: string, action: string, combo: string | null): Promise<import('./shared/liveStream').LiveResult> => invoke('live:hotkey', projectId, action, combo),
  // A text box has the keyboard: the camera and microphone shortcuts wait (src/shared/liveDevices.ts).
  liveTyping: (on: boolean): Promise<{ ok: true }> => invoke('live:typing', on),
  // The Layout panel (src/main/liveStream.ts): the scene's layout, the scenes, the banner.
  liveSetLayout: (projectId: string, patch: { layout?: unknown; preset?: 'full' | 'cameraLeft' | 'cameraRight' } | Record<string, unknown>): Promise<{ ok: true; words: string } | { ok: false; error: string }> => invoke('live:layout', projectId, patch),
  liveScene: (projectId: string, op: { op: 'pick' | 'pair' | 'add' | 'rename' | 'remove' | 'key' | 'hold' | 'standard'; id?: string; name?: string; key?: string | null; on?: boolean; confirmed?: boolean; revision?: number }): Promise<{ ok: true; words: string } | { ok: false; error: string }> => invoke('live:scene', projectId, op),
  liveBanner: (
    projectId: string,
    patch: {
      optIn?: { subscribers?: boolean; viewers?: boolean }
      templateId?: string
      options?: Record<string, string | number>
      lock?: { templateId: string; part: string; level: 'locked' | 'position' | 'free' }
      slot?: { templateId: string; name: string; key?: string; format?: 'number' | 'compact'; fallback?: string }
      own?: { bump?: 'number' | 'goal'; number?: { value?: number; label?: string }; goal?: { value?: number; target?: number; label?: string } }
      // a banner that plays with chat: its game stopped (the kill switch) or started again; its "Let it post in chat" switch
      game?: { templateId: string; op: 'stop' | 'start' }
      chatPost?: { templateId: string; on: boolean }
    }
  ): Promise<{ ok: true; words: string } | { ok: false; error: string }> => invoke('live:banner', projectId, patch),
  liveBannerImport: (projectId: string): Promise<{ ok: true; words: string } | { ok: false; error: string }> => invoke('live:bannerImport', projectId),
  // "Make a banner with AI": a request in, a draft (preview picture, plain words) out; then approve, change (make again from the draft) or cancel; undo.
  liveBannerAiMake: (projectId: string, req: { request: string; changeOf?: string | null; copyOf?: string | null; fromDraft?: string | null }): Promise<{ ok: true; draft: import('./shared/liveStream').LiveBannerDraft } | { ok: false; error: string }> => invoke('live:bannerAiMake', projectId, req),
  liveBannerAiApprove: (projectId: string, draftId: string): Promise<{ ok: true; words: string; id: string } | { ok: false; error: string }> => invoke('live:bannerAiApprove', projectId, { draftId }),
  liveBannerAiCancel: (projectId: string, draftId?: string | null): Promise<{ ok: true }> => invoke('live:bannerAiCancel', projectId, { draftId: draftId ?? null }),
  liveBannerAiUndo: (projectId: string, templateId: string): Promise<{ ok: true; words: string } | { ok: false; error: string }> => invoke('live:bannerAiUndo', projectId, { templateId }),
  // (onLiveUpdate above is Restart & update's live-update state; this one is the Live Stream tab's view.)
  onLiveStreamUpdate: (cb: (view: import('./shared/liveStream').LiveView) => void) => listen('live:update', cb),
  // The phone stream deck (src/main/streamDeck.ts): its grid and buttons, the size picker, and its changes.
  liveDeckView: (): Promise<{ deck: import('./shared/streamDeck').Deck; state: import('./shared/streamDeck').DeckState; project: string | null; images: Record<string, string> }> => invoke('deck:view'),
  liveDeckGrid: (rows: number, cols: number): Promise<{ ok: true } | { ok: false; error: string }> => invoke('deck:grid', rows, cols),
  // Project Setup › Edit stream deck: add, change, move or remove a button (src/main/streamDeckCore.ts applyDeckEdit).
  liveDeckEdit: (edit: Record<string, unknown>): Promise<{ ok: true } | { ok: false; error: string }> => invoke('deck:edit', edit),
  // Evani Live redesign, step 2 (src/shared/liveShow.ts): polls, branding, the planner, scripts, this stream's extras.
  liveShow: (projectId: string, op: { op: string; [k: string]: unknown }): Promise<any> => invoke('live:show', projectId, op),
  // The live chat from the tab: post as the channel, remove, time out or ban (only when the channel may).
  liveChat: (projectId: string, op: { op: 'post' | 'delete' | 'timeout' | 'ban'; text?: string; id?: string }): Promise<import('./shared/liveStream').LiveResult> => invoke('live:chat', projectId, op),
  onDeckState: (cb: (state: import('./shared/streamDeck').DeckState) => void) => listen('deck:state', cb),
  onDeckConfig: (cb: (revision: number) => void) => listen('deck:config', cb),
}
contextBridge.exposeInMainWorld('studio',bridge)
