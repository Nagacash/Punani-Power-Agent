# Live browser view in Punani web

Status: approved

## Why

When Punani looks something up with `browser-use`, it happens in a Chrome tab
outside Punani. You want to watch it from inside Punani.

## Approaches

1. **Live view (chosen).** Punani shows pictures of the agent's tab, refreshed
   while you look. Small. You cannot click in it.
2. **Full browser inside Punani.** Pictures plus passing your mouse and keyboard
   through to Chrome. Much bigger, and more ways to break.
3. **Leave it in Chrome.** Nothing to build.

The existing preview frame cannot do this: Google and many other sites refuse to
load in a frame, and the agent cannot drive a frame.

## What you get

- A **Browser** button next to Preview. It opens the side panel with the picture
  of the tab the agent is working in, its address, and an "open in Chrome to
  click" hint.
- The panel opens by itself when the agent runs a `browser-use` command. You can
  close it; it then stays closed for that task. (My call.)
- A new picture about every 1.5 seconds, only while the panel is open and the
  Punani tab is visible.
- If `browser-use` is missing or Chrome is not connected, the panel says so in
  plain words and stops asking.

Chrome still does the browsing and still opens its tab. Bot checks are still
solved in Chrome.

## How

- `GET /api/browser-view`, behind the same sign-in token as the other routes.
  It runs `browser-use` to take one screenshot and read the address, and returns
  both. One capture runs at a time. A capture takes about 0.4 s here (measured).
- The screenshot goes to a temporary file that is deleted straight away. It is
  not saved in the session and not sent to the model.
- No new dependencies. No direct Chrome connection from Punani (Node 20 has no
  built-in WebSocket).

## Privacy

The picture comes from your real, signed-in Chrome, so it can show private
pages. Only someone holding your Punani sign-in token can fetch it.

## Not in this version

Clicking or typing in the view, video-smooth updates, the command-line
interface, and other browser tools than `browser-use`.

## Testing

The route is tested with a stand-in `browser-use` script: picture returned,
no token rejected, missing program reported. The panel is checked on screen.
