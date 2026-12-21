import type { ConnectionView } from './youtubeConnection'

// The loopback redirect is a separate tab. Use fixed strings only, including
// for errors. No script, OAuth query, channel name or chat belongs here.
export function youtubeReturnPage({
  connection,
  remembered,
  upgradingCaptions,
  captionsGranted,
  captionApprovalFailed,
}: Pick<
  ConnectionView,
  'connection' | 'remembered' | 'upgradingCaptions' | 'captionsGranted' | 'captionApprovalFailed'
>) {
  const waiting = connection === 'checking' || connection === 'authorizing' || upgradingCaptions
  let title = 'Google approval didn’t finish'
  let message = 'Return to your studio to check the connection and try again.'
  if (upgradingCaptions) {
    title = 'Checking replay caption access…'
    message = 'Your channel is still connected. This page will update automatically.'
  } else if (waiting) {
    title = 'Checking YouTube…'
    message = 'Evani Live is verifying your channel. This page will update automatically.'
  } else if (connection === 'connected' && captionApprovalFailed) {
    title = 'Replay caption approval didn’t finish'
    message = 'Your YouTube channel is still connected. Check your studio to try again.'
  } else if (connection === 'connected') {
    title = 'YouTube connected'
    if (captionsGranted) title = 'Replay caption access approved'
    message = remembered
      ? 'Saved on this Mac. Evani Live will reconnect automatically in every window under your Mac login.'
      : 'Connected for this session. Check the Keychain status at the top of your studio.'
  } else if (connection === 'retrying' || connection === 'blocked') {
    title = 'Waiting for the connection'
    message = 'Return to your studio to check the connection. Evani Live will keep trying when it can.'
  }
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    (waiting ? '<meta http-equiv="refresh" content="2">' : '') +
    '<title>Evani Live · YouTube</title><style>body{background:#101318;color:white;font:16px/1.6 system-ui;margin:16vh auto;max-width:28rem;padding:24px}h1,a{color:#48f3bc}p{color:#dde3ed}</style>' +
    '<main><strong>Evani Live</strong><h1>' +
    title +
    '</h1><p>' +
    message +
    '</p>' +
    '<p>You can close this tab and return to your original Codex studio.</p>' +
    '<p>If you closed the studio, <a href="/">open it again</a>.</p></main></html>'
  )
}
