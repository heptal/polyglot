# Handoff

Backend complete. Frontend needs glue in `public/app.js` at the `/* __NEXT__ */` marker.

## Remaining functions (in order)

1. `consumeStream(res, textEl)` — read `res.body`, split on `String.fromCharCode(10)`, parse `data: {...}`, append `j.response`
2. `resetInput()` — clear textarea + `state.attachments`, re-render
3. `refreshUsage()` — `GET /api/usage`, set meter width/text, add `.warn` above 80%
4. `showUsage()` — render `byModel` breakdown as a message
5. `saveConversation()` — `PUT /api/conversations/{id}` with `state.messages`
6. `newChat()` — reset messages, new id, clear DOM
7. `loadConversation(id)` — `GET`, replay through `renderMessage`
8. `renderConvList()` — `GET /api/conversations`, build `.conv` buttons
9. `exportConversation()` — blob download of JSONL
10. `setSystem()` / `showHelp()`
11. Plus-menu wiring — `data-act` to handler map, outside-click close, `esc`
12. Mic — `MediaRecorder` to blob, then `addFiles([file], "audio")`
13. `init()` — `GET /api/models`, restore `localStorage` model, wire `input`/`keydown`/`send`/`mic`/`plus`, `refreshUsage()`, `renderConvList()`

## keydown handler

- `ArrowDown` / `ArrowUp` move `state.comp.sel`, re-render
- `Enter` / `Tab` call `acceptCompletion(state.comp.sel)` when open
- `Escape` closes completions, then plus menu
- `Enter` without shift sends when completions are closed

## Known gaps

- `buildApiMessages` skips non-text messages: only the current turn's images are sent, no multi-turn image context.
- R2 history is read-modify-write on the whole JSONL. Fine for one user, not for concurrent writers.
- `clef-omni` is marked audio-incapable: the documented System One field is `images` only.
- Neuron meter is app-attributed (billing API returns 403). Exact for non-streamed calls, estimated (~4 chars/token) for streamed.

## Deploy

```
npm install
npx wrangler r2 bucket create chat-history
npx wrangler deploy
```
