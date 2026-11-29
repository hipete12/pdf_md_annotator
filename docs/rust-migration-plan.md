# Rust Migration Plan

Branch: `dev-rust` (cut from `dev` at `896507f`). Tracking issue: #19. This document is the plan
of record for the migration; update it as decisions are made and phases complete.

## 1. Summary

PDF Annotator is an Electron 28 app: a Node.js main process (`src/main/`, ~1.9k lines) and a
Vue 3 + Vuex renderer (`src/renderer/`, ~11.8k lines of components plus stores and utilities)
with Node integration turned on. The main process does file I/O, settings, API key storage,
LLM streaming, the web tool agent loop, Quarto rendering, menus and windows. The renderer does
everything visual, including PDF rendering with PDF.js and Markdown/KaTeX rendering.

**Recommendation: migrate to [Tauri 2](https://v2.tauri.app/).** Rewrite the main process in
Rust and keep the Vue frontend, running it in the system webview. This replaces every line of
Node/Electron code with Rust, drops Chromium and Node from the shipped app, and keeps the parts
that have no good Rust equivalent today: PDF.js text layers and selection, KaTeX, DOMPurify and
the Vue UI. A Rust-native UI is treated as a separate, optional later phase with its own
go/no-go gate (section 9), not as part of this migration.

The migration follows a strangler pattern:

1. Put a thin **platform adapter** between the Vue code and Electron, while still on Electron.
2. Build a Tauri shell and a set of Rust crates that implement the same adapter contract.
3. Run both shells from one frontend until the Tauri build reaches feature parity.
4. Remove Electron.

Rough size for one developer: **10–16 weeks**, most of the risk front-loaded in a 1–2 week
spike (Phase 0).

### Why Tauri rather than a full rewrite

| Option | What gets rewritten | Main risks | Verdict |
|---|---|---|---|
| **Tauri 2 + existing Vue frontend** | Main process (~1.9k lines JS → Rust), frontend glue | Webview differences between OSes (especially WebKitGTK performance for PDF.js on Linux); losing Playwright's Electron driver | **Recommended** |
| Tauri 2 + Rust/WASM frontend (Leptos, Dioxus web) | Everything, including ~12k lines of Vue | PDF.js, KaTeX, DOMPurify still needed through JS interop; very large effort for little user-visible gain | Possible later (section 9) |
| Native Rust UI (egui, iced, Slint, Dioxus native, GPUI) | Everything, plus PDF rendering, text selection, Markdown + LaTeX rendering, rich text editing | No mature native LaTeX renderer at KaTeX level; PDF text selection and search built from scratch; the Quarto viewer still needs a webview; MuPDF bindings are AGPL (the app is MIT) | Not recommended for now |

### What we gain

- No Node.js in the UI process. Today the renderer runs with `nodeIntegration: true` and
  `contextIsolation: false` (`src/main/main.js:147`). Tauri's capability system only allows the
  commands we expose, and Rust validates their arguments.
- A much smaller installer and lower memory use (no bundled Chromium on Windows/macOS; on Linux
  the deb/rpm packages use the system WebKitGTK).
- A typed, tested backend: streaming, the agent loop, file formats and Quarto in Rust with
  `cargo test`.

### What we give up or must handle

- **Three webview engines instead of one Chromium**: WebView2 (Chromium) on Windows, WKWebView
  on macOS, WebKitGTK on Linux. PDF.js performance and CSS/JS compatibility have to be checked
  on each, and Linux is the main platform today.
- **The chat pop-out** relies on `window.open` sharing one renderer process with the main window
  (`src/renderer/components/chat/ChatPopout.vue:139` with `<Teleport>`). Tauri windows are
  separate JavaScript contexts, so this has to be redesigned (section 6.5).
- **E2E tests** use Playwright's `_electron` launcher, which does not work with Tauri. They need
  a new harness (section 7).
- **Saved API keys** are encrypted with Electron's `safeStorage`. They can't practically be
  decrypted from Rust, so users re-enter them once (section 8.2).

## 2. Current architecture (what has to move)

### 2.1 Main process modules

| File | Lines | Responsibility | Electron-specific? |
|---|---|---|---|
| `src/main/main.js` | 1109 | Windows, menus, single instance, argv/file associations, 33 `ipcMain.handle` + 12 `ipcMain.on` channels, file I/O, recent files, Save As, chat files, document backups, Quarto orchestration | Yes, throughout |
| `src/main/llm.js` | 245 | OpenAI-compatible client: model lists, local-server enrichment (Ollama, LM Studio), SSE streaming, tool calls | No (uses `fetch`) |
| `src/main/agent.js` | 109 | Tool loop that always ends in a final answer | No |
| `src/main/webTools.js` | 217 | Tavily `web_search` / `web_fetch`, untrusted-content wrapping | No |
| `src/main/quarto.js` | 330 | Find Quarto, render with a content-hash cache, viewer bridge script injection | No (uses `child_process`) |
| `src/main/secrets.js` | ~60 | API keys via `safeStorage` in electron-store | Yes |
| `src/common/*.js` | ~1.3k | Shared by both processes: provider table, SSE parser, error messages, default settings, chat file naming, `/generate` helpers, menu model | No |

### 2.2 Renderer dependencies on Electron/Node

The Vue code reaches Electron or Node directly in these places, and each one has to go through
the adapter:

- `require('electron').ipcRenderer` in `App.vue`, `store/index.js`, `AiChatSettings.vue`,
  `ChatToolsSettings.vue`, `DocumentViewer.vue`, `TitleBar.vue`, `WelcomeScreen.vue`,
  `ChatPopout.vue` (through `window.require`)
- `require('electron').clipboard` in `ChatMessage.vue`
- `require('path')` in `App.vue` (building the target path for a dropped PDF)
- `File.path` on dropped files in `App.vue:730` (Electron-only; browsers and Tauri don't expose
  it)
- `window.open('', 'chat-popout')` + `<Teleport>` into the child window (same-process only)

### 2.3 IPC contract (complete)

**Renderer → main (invoke):** `get-settings`, `set-settings`, `get-setting`, `set-setting`,
`save-pdfmark`, `commit-pdfmark`, `save-pdf-as`, `open-file-dialog`, `read-pdf-file`,
`show-pdf-concat-dialog`, `copy-pdf-file`, `open-pdf-at-path`, `chat:load`, `chat:save`,
`llm:key-status`, `llm:set-key`, `llm:list-models`, `llm:chat-start`, `llm:chat-abort`,
`chatfile:new`, `chatfile:save`, `chatfile:save-as`, `doc:read`, `doc:write`, `quarto:status`,
`doc:render`, `doc:render-cancel`, `open-path`, `get-recent-files`, `get-chats-folder`,
`window:reset-title`, `window:get-state`, `menu:get`

**Renderer → main (fire-and-forget):** `window:minimize`, `window:toggle-maximize`,
`window:close`, `window:focus`, `chat-popout:minimize`, `chat-popout:toggle-maximize`,
`chat-popout:drag-start`, `chat-popout:drag-move`, `chat-popout:drag-end`, `chat-popout:focus`,
`menu:click`, `theme:changed`

**Main → renderer (events):** `open-pdf`, `open-chat`, `open-settings`, `save-file`,
`save-file-as`, `find`, `find-next`, `find-previous`, `highlight-selection`, `toggle-sidebar`,
`toggle-chat`, `chat-attach-selection`, `zoom-in`, `zoom-out`, `zoom-reset`, `window:title`,
`window:state`, `menu:changed`, `chat-popout:bounds`, `llm:chat-delta`, `llm:chat-activity`,
`llm:chat-done`, `llm:chat-error`

This list is the parity target. Every entry must have a Tauri equivalent, or be removed on
purpose, before Electron is dropped.

### 2.4 Persistent data that must stay compatible

| Data | Location | Written by | Migration requirement |
|---|---|---|---|
| `.pdfmark` / `.pdfmark.tmp` | next to the PDF | renderer builds the JSON, main writes it pretty-printed (2 spaces) | Same bytes; backend treats content as opaque JSON |
| `.pdfchat` | next to the PDF | same, atomic write via `.tmp` + rename | Same |
| `.chat` | chats folder (default `Documents/PDF Annotator/Chats`) | same | Same, including `untitledN` naming |
| `.qmd` + `.versions/<name>/*.qmd` | chats folder | main | Same naming, keep the last 10 versions |
| Settings + recent files | electron-store JSON (`pdf-annotator-settings.json` in Electron's `userData`) | main | One-time import on first Tauri launch |
| API keys | `llmKeys` in the same JSON, `safeStorage`-encrypted | main | Re-entered by the user, with a clear notice |
| Quarto render cache | `userData/quarto-renders` | main | Not migrated (it is a cache) |

The backend never interprets annotation or chat contents. The renderer owns those schemas
(`sanitizeSessions`, `validatePdfmarkData`). The Rust side can therefore hold them as
`serde_json::Value` and only has to get the paths, atomicity and formatting right. That removes
most of the data-loss risk.

## 3. Target architecture

```
pdf_md_annotator/
├── src/renderer/                 Vue 3 frontend (kept)
│   └── platform/                 NEW: the only code that knows which shell it runs in
│       ├── index.js              exports invoke/on/send/clipboard/dragDrop/windows API
│       ├── electron.js           adapter over ipcRenderer (removed in Phase 7)
│       └── tauri.js              adapter over @tauri-apps/api
├── shared/                       NEW: JSON data read by both JS and Rust
│   ├── providers.json            (from LLM_PROVIDERS)
│   ├── default-settings.json     (from DEFAULT_SETTINGS)
│   └── prompts/*.md              default system/user/tools/generate templates
├── src-tauri/                    NEW: Tauri app crate (thin: commands, windows, menus, plugins)
│   ├── tauri.conf.json
│   ├── capabilities/*.json
│   └── src/{main.rs, commands/*.rs, windows.rs, menu.rs, state.rs}
└── crates/                       NEW: Tauri-free libraries, unit tested with cargo test
    ├── annotator-core/           paths, file formats I/O, atomic writes, backups, untitled naming,
    │                             settings schema/merge/import, recent files
    ├── annotator-llm/            providers, model list normalization, local enrichment,
    │                             SSE parser, streaming client, error descriptions, effort mapping
    ├── annotator-agent/          tool loop + Tavily tools + untrusted-content wrapping
    └── annotator-quarto/         discovery, render with hash cache, cancellation, viewer prep
```

The library crates must not import Tauri. This mirrors the current rule that `llm.js`, `agent.js`
and `quarto.js` "are kept free of Electron imports so they can be unit tested".

### 3.1 Crate choices

| Need | Crate / plugin |
|---|---|
| App shell, windows, IPC, events | `tauri` 2 |
| File dialogs, message boxes | `tauri-plugin-dialog` |
| Open URLs / files in the OS | `tauri-plugin-opener` |
| Single instance + forwarding argv | `tauri-plugin-single-instance` |
| File associations / open-file events | Tauri bundle `fileAssociations` + `RunEvent::Opened` (macOS) + argv |
| Logging | `tauri-plugin-log` (replaces electron-log) |
| Clipboard | `tauri-plugin-clipboard-manager` (or `navigator.clipboard`) |
| Window position memory (pop-out) | `tauri-plugin-window-state` or our own settings key |
| HTTP + streaming | `reqwest` (rustls, `stream` feature) + `tokio` |
| SSE parsing | port of `createSseParser` (small and already tested), or `eventsource-stream` |
| Cancellation | `tokio_util::sync::CancellationToken`, keyed by `requestId` |
| Child processes (Quarto) | `tokio::process` with `kill_on_drop` |
| Hashing (render cache, code approval) | `sha2` |
| Secrets | `keyring` (macOS Keychain, Windows Credential Manager, Secret Service on Linux) |
| Paths (documents, config, cache) | Tauri `path` API, `dirs` in the library crates |
| Settings store | own JSON file via `annotator-core` (keeps the import logic and schema in one place) or `tauri-plugin-store` |
| Errors | `thiserror` in libraries, serialized as `{ code, message }` to keep the current frontend error handling |
| Tests | `cargo test`, `wiremock` or a local `hyper`/`axum` server (the JS tests already use a local HTTP server), `tempfile`, `insta` for snapshots |

### 3.2 Command and event design

- **One command per invoke channel**, snake_case (`save_pdfmark`, `llm_list_models`, …). The
  adapter maps the old channel names, so Vue code changes stay small.
- **Return shapes stay the same** (`{ success, error, ... }`) during the migration, so the
  stores don't change. They can become `Result` errors after parity.
- **Streaming uses `tauri::ipc::Channel<ChatEvent>`** passed to `llm_chat_start`, rather than
  global events. Each request gets its own channel, which fits the current `requestId`
  filtering. `ChatEvent` is an enum: `Delta { content, reasoning }`, `Activity(...)`,
  `Done(result)`, `Error { code, message }`. The adapter turns it back into the four
  `llm:chat-*` callbacks the chat plugin expects (`store/chat.js:975`).
- **Binary PDF loading**: `read_pdf_file` returns `tauri::ipc::Response` (raw bytes) instead of
  JSON, so a 50 MB PDF isn't encoded as a number array. The alternative is the asset protocol
  (`convertFileSrc`) with a narrow scope, letting PDF.js fetch by URL. The spike picks one.
- **Menu commands and window events** become Tauri events with the same names (`open-pdf`,
  `zoom-in`, `window:state`, …).

### 3.3 Security model (stronger than today)

- No Node in the webview, and Tauri capabilities allow only our commands and the needed plugin
  permissions.
- **Path validation in Rust**: today `read-pdf-file`, `copy-pdf-file`, `save-pdfmark` and
  `chat:save` accept any path from the renderer, and `save-pdfmark` derives the `.pdfmark` path
  with a regex that leaves non-`.pdf` paths unchanged. In Rust, each command checks the
  extension, derives sibling paths with `Path::with_extension`, and refuses anything else.
- Keep today's behaviour: links open only for `http`, `https` and `mailto`; navigation of the
  main window is blocked; the Quarto document stays in a sandboxed iframe; code cells run only
  after the confirmation dialog.
- A strict CSP in `tauri.conf.json` (today `webSecurity` is turned off in dev).

## 4. Phases

Each phase ends with something mergeable and a checklist. Branch per phase off `dev-rust`
(`rust/phase-1-platform-adapter`, …) and merge back into `dev-rust` through PRs.

### Phase 0: Decisions and technical spike (1–2 weeks), go/no-go gate

Goal: settle the risky unknowns before committing to the rest.

1. A minimal Tauri 2 app that loads the existing renderer bundle (webpack output) through a
   stub adapter.
2. **PDF.js on WebKitGTK (Linux), WebView2 (Windows) and WKWebView (macOS, if supported):**
   open 1-page, 300-page and 1000-page PDFs and a scanned-image PDF. Measure first paint,
   scroll smoothness, zoom re-render time, memory, text-layer selection, Ctrl+F search and
   highlights. Compare with the Electron build on the same machine.
3. Check the `pdfjs-dist` version against each webview's JS feature support. PDF.js 4.x expects
   recent engines, so find the minimum WebKitGTK version needed and which Linux distributions
   ship it.
4. KaTeX, Prism, DOMPurify, the custom title bar CSS and dark mode in WebKitGTK.
5. Binary transfer of a large PDF (`ipc::Response` vs asset protocol).
6. Streaming 10k small deltas through a `Channel` while scrolling the PDF, checking for UI jank.
7. Pop-out prototype: a second window with state kept in sync (section 6.5).
8. Packaging: build an AppImage and a .deb, record their sizes, test on Ubuntu 22.04/24.04 and
   Fedora.

**Gate.** Continue if PDF.js performance on WebKitGTK is within an acceptable margin of
Electron (proposed: no more than 1.5× first-paint time and no visible scroll jank on the
300-page file). If not:

- **Fallback A:** render page bitmaps in Rust with `pdfium-render` (Apache/BSD-licensed PDFium,
  shipped as a binary) and keep the PDF.js text layer for selection and search only.
- **Fallback B:** stay on Electron for now. Still do Phases 1 and 3 (Rust backend as a
  sidecar or N-API module via `napi-rs`) to get most of the Rust benefit.

**Decisions to record at the end of Phase 0:**

- Supported platforms: Windows + Linux as today; is macOS in scope?
- Minimum Linux distributions (this follows from the WebKitGTK version).
- Linux package formats: AppImage only as today, or also deb/rpm?
- Bundler: keep webpack (enough for Tauri: `devUrl` + `frontendDist`) or move to Vite. Proposal:
  keep webpack during the migration.
- Settings store: own JSON file vs `tauri-plugin-store`.

### Phase 1: Decouple the frontend from Electron, still on Electron (1–2 weeks)

Goal: the Vue code no longer knows it runs in Electron. Nothing changes for users.

1. Add `src/renderer/platform/` with an API covering everything in section 2.3:
   `invoke(channel, payload)`, `on(event, handler) → unsubscribe`, `send(channel, payload)`,
   `clipboard.writeText/readImage`, `onFileDrop(handler)` (gives real paths), `windows.*`
   (minimize, maximize, close, startDragging, popout), `paths.join/dirname/basename` (pure JS,
   replaces `require('path')`).
2. Implement `platform/electron.js` and replace every `require('electron')` and
   `require('path')` in the renderer with the adapter.
3. Replace `File.path` in drag-and-drop with `platform.onFileDrop` (Electron: keep `File.path`
   inside `platform/electron.js`, or `webUtils.getPathForFile` after an upgrade to Electron 29+;
   Tauri: `onDragDropEvent`).
4. Optional but recommended: turn on `contextIsolation`, turn off `nodeIntegration`, and expose
   the adapter through a preload with `contextBridge`. This proves the renderer is browser-pure
   and is an immediate security win for the Electron app.
5. Extract `providers.json`, `default-settings.json` and the prompt templates into `shared/`.
   `src/common/*.js` imports them, so behaviour doesn't change.
6. Add a mock adapter (`platform/mock.js`) for unit tests and for running the frontend in a
   plain browser.

**Exit:** `npm test` and `npm run test:e2e` pass unchanged; `grep -r "require('electron')"
src/renderer` finds only `platform/electron.js`.

**Merge Phase 1 into `dev` as well as `dev-rust`.** It is useful on its own, and new features
landed on `dev` will then use the adapter. That keeps the two branches from drifting apart
during the migration.

### Phase 2: Tauri shell and core backend (2–3 weeks)

Goal: open, view, annotate and save PDFs and chat files in the Tauri build.

1. Cargo workspace: `src-tauri/` + `crates/annotator-core`. Add `tauri.conf.json` with
   `devUrl` pointing at the webpack dev server and `frontendDist` at `app-build/renderer`.
   Add npm scripts: `tauri:dev`, `tauri:build`.
2. `annotator-core`:
   - `pdfmark`: `save_temp(pdf, json)`, `commit(pdf)`, sibling path helpers, pretty-printed
     2-space JSON
   - `pdfchat` / `chatfile`: atomic write (`.tmp` + rename, fsync on rename), load,
     `next_untitled_name` (port of `nextUntitledName`, with the same tests), chats folder
     resolution
   - `documents`: read/write `.qmd` with `.versions/` backups (keep 10, ISO-timestamp names
     with `:` and `.` replaced)
   - `settings`: defaults from `shared/default-settings.json`, deep merge (port of
     `mergeSettings`), get/set by dotted key, persisted as JSON in the Tauri config dir
   - `recent_files`: same cap and order as today
   - `electron_import`: find the electron-store JSON in Electron's `userData` per OS, import
     settings and recent files, never `llmKeys`, run once and record a marker
3. Commands for the file and settings channels: `get_settings`, `set_settings`, `get_setting`,
   `set_setting`, `save_pdfmark`, `commit_pdfmark`, `save_pdf_as`, `open_file_dialog`,
   `read_pdf_file`, `show_pdf_concat_dialog`, `copy_pdf_file`, `open_pdf_at_path`, `chat_load`,
   `chat_save`, `chatfile_new`, `chatfile_save`, `chatfile_save_as`, `open_path`,
   `get_recent_files`, `get_chats_folder`.
4. App lifecycle: single instance with argv forwarding (`second-instance` → focus and open),
   file argument on startup (port `resolvePdfPath` / `findPdfArgument`, including `file://`
   URLs and the dev-mode argv offset), macOS `Opened` event, window title updates
   (`window:title`).
5. `platform/tauri.js` covering the commands above; `window.__TAURI_INTERNALS__` decides which
   adapter is used.

**Exit:** a manual smoke test in the Tauri build (open a PDF, add a note, highlight, reorder
pages, Ctrl+S, reopen, annotations present; same for a `.chat` file), and `cargo test` covers
every `annotator-core` function. The `.pdfmark` written by Tauri is byte-identical to the
Electron one for the same state (golden-file test).

### Phase 3: LLM, agent and web tools in Rust (2–3 weeks)

Goal: the AI chat works in the Tauri build with every provider.

1. `annotator-llm`, ported module by module with its existing tests (`test/unit/llm.spec.js`,
   515 lines, is the specification):
   - provider table from `shared/providers.json`; header building (User-Agent, OpenRouter
     referer/title, `x-opencode-session`)
   - `list_models` + `normalize_model_list` + vision and reasoning-effort detection
     (`guessVisionSupport`, `guessReasoningEfforts`, `readReportedEfforts`); Ollama `/api/show`
     and LM Studio `/api/v1/models` enrichment
   - `reasoning_request_fields` per provider
   - streaming chat: SSE parser (ported from `createSseParser`, including `[DONE]`, comments,
     multi-line data, chunk splits mid-line), content/reasoning deltas, tool-call assembly by
     index, finish reasons, `tools_unsupported` detection
   - `describe_http_error` / `describe_network_error` with the same wording, since the
     frontend and e2e tests show these messages
2. `annotator-agent`: port `runAgent` exactly (tool rounds, `maxSteps` capped to 1..20, final
   round with `tool_choice: "none"`, the two nudge messages, the empty-answer retry, the
   "tools unsupported" fallback notice, "Not run: the tool call limit was reached." for extra
   calls). Port `webTools.js`: Tavily `/search` and `/extract`, clipping limits (20000 / 1200
   chars), 30 s timeout, untrusted-content note, `describeCall`. Use `test/unit/agent.spec.js`
   as the specification.
3. Secrets: `keyring` entries per provider (service `pdf-annotator`, account = provider id),
   plus `storage_status` reporting whether a real keychain is available (replaces the
   `basic_text` warning). Keys never cross IPC: commands `llm_key_status` and `llm_set_key`
   only.
4. Commands: `llm_list_models`, `llm_chat_start(requestId, ..., channel)`,
   `llm_chat_abort(requestId)`; a `HashMap<RequestId, CancellationToken>` in app state; the
   `PDF_ANNOTATOR_TAVILY_URL` override kept for tests.
5. Adapter: map `Channel<ChatEvent>` messages to the existing `llm:chat-*` handlers so
   `store/chat.js` doesn't change.

**Exit:** Rust tests cover everything `llm.spec.js`, `agent.spec.js` and `vision.spec.js` cover
on the backend side; manual checks against OpenRouter, Ollama and LM Studio (streaming,
reasoning effort, images, web search, abort mid-stream, abort during a tool call).

### Phase 4: Documents and Quarto (1 week)

1. `annotator-quarto`: candidate paths (configured path, `PATH`, `~/.local/bin`,
   `/usr/local/bin`, `/opt/quarto/bin`, `~/opt/quarto-*/bin`, Windows locations), version
   probe with a 15 s timeout and cache, render into `cache/<sha256-24>` with the same arguments
   (`--to html`, `--execute`/`--no-execute`, `embed-resources:true`, `html-math-method:mathml`),
   2 min / 5 min timeouts, cancel, log tail and hints, prune to 20 renders,
   `prepare_for_viewer` (inject the viewer bridge script; keep the script as a static asset
   shared with the JS tests).
2. Commands: `doc_read`, `doc_write`, `quarto_status`, `doc_render` (with the run-code
   confirmation through `tauri-plugin-dialog`, three buttons, and the approved-hash set kept in
   memory), `doc_render_cancel`.
3. Viewer links: the bridge script calls `window.open` for external links. Inside a sandboxed
   `srcdoc` iframe in Tauri, change it to `postMessage` to the parent, which calls the opener
   plugin after the protocol check. Keep a navigation guard (`on_navigation`) for the main
   webview.

**Exit:** `quarto.spec.js` behaviour covered by Rust tests (using a fake `quarto` script on
`PATH`); `/generate`, `/open`, `/open run` and `/close` work in the Tauri build.

### Phase 5: Windows and desktop integration (1–2 weeks)

1. **Title bar and menus.** Windows/Linux: `decorations: false`; the existing `TitleBar.vue`
   draws the menu. Feed it from a menu model owned by the frontend (based on
   `src/common/menuModel.js`) instead of serializing Electron's menu through `menu:get`.
   Window drag via `data-tauri-drag-region` / `startDragging()`. macOS (if in scope): native
   menu built in Rust from the same model, emitting the same events.
2. **Keyboard shortcuts.** Electron accelerators currently come from the native menu. With a
   renderer-drawn menu, handle them in the renderer (one keymap, respecting the user's
   customised shortcuts in settings) and keep native accelerators only on macOS. Check that
   WebKitGTK delivers `Ctrl+Plus`, `Ctrl+\`, `F3` and `Ctrl+Shift+L` to the page.
3. **Theme.** `theme:changed` → set the window theme and background colour from Rust
   (`#f8fafc` / `#0f172a`).
4. **Drag and drop** of PDFs through `onDragDropEvent` (gives paths, including the
   concatenation flow).
5. **External links and navigation**: replace `setWindowOpenHandler`, `will-navigate` and
   `will-frame-navigate` with Tauri navigation handlers and the opener plugin.
6. **Chat pop-out**: section 6.5.
7. **Clipboard**: copy reply, paste images (`chatImages.js` reads `ClipboardEvent` data, which
   works in webviews; verify on WebKitGTK).
8. Zoom: the app's own zoom (PDF scale, chat zoom) is unaffected; make sure the webview's
   built-in zoom shortcuts don't fight it.

**Exit:** every feature in the README works in the Tauri build on Linux and Windows (checklist
in section 10).

### Phase 6: Test parity and CI (2 weeks, can overlap Phases 3–5)

See section 7.

### Phase 7: Packaging, data migration, release, removing Electron (1–2 weeks)

1. Tauri bundler targets: Linux AppImage (+ deb/rpm if decided), Windows NSIS (keep
   per-user/per-machine choice, desktop and start menu shortcuts), `.pdf` file association,
   icons from `static/icons`, desktop entry (Name, Comment, Keywords, `StartupWMClass`, category
   Office).
2. Remove `scripts/afterPack.js` and the `--sandbox-auto` wrapper. They exist only for
   Chromium's sandbox on Ubuntu, which Tauri doesn't use. Update the README's Linux section
   (FUSE notes stay for AppImage; the libraries list changes to WebKitGTK 4.1).
3. First-run migration UI: "Settings imported from the previous version. Please re-enter your
   API keys in Settings → AI Chat," shown only when an Electron settings file with `llmKeys`
   was found.
4. Release as **2.0.0** (new runtime, keys need re-entering). Ship one or more beta builds from
   `dev-rust` first.
5. After a stable release: delete `src/main/`, `platform/electron.js`, Electron dependencies,
   the Electron webpack main config and the Playwright `_electron` helpers. Fold duplicated
   JS/Rust logic (section 6.3).

## 5. Timeline and ordering

| Phase | Issue | Estimate (1 developer) | Depends on |
|---|---|---|---|
| 0 Spike + decisions | #20 | 1–2 weeks | — |
| 1 Platform adapter (Electron) | #21 (with #15, #16) | 1–2 weeks | 0 (can start in parallel with the spike) |
| 2 Tauri shell + core | #22 | 2–3 weeks | 0, 1 |
| 3 LLM + agent + secrets | #23 | 2–3 weeks | 2 |
| 4 Documents + Quarto | #24 | 1 week | 2 |
| 5 Desktop integration | #25 | 1–2 weeks | 2 |
| 5b Chat pop-out redesign | #26 | (in 5) | 2 |
| 6 Tests + CI | #27 (with #18) | 2 weeks (overlapping) | 2–5 |
| 7 Packaging + release | #28 | 1–2 weeks | all |
| **Total** | | **~10–16 weeks** | |

Issues that also help the Electron app, and should land on `dev`: #15 platform adapter, #16
`contextIsolation`, #17 IPC path validation, #18 CI.

Phases 3, 4 and 5 are independent once Phase 2 is done and can run in parallel with more than
one developer.

## 6. Detailed design notes

### 6.1 The platform adapter

```js
// src/renderer/platform/index.js
const impl = window.__TAURI_INTERNALS__ ? require('./tauri') : require('./electron')
export const { invoke, on, send, clipboard, onFileDrop, windows, paths } = impl
```

- `invoke(channel, payload)` keeps the Electron channel names. `tauri.js` maps them to command
  names and argument shapes in one table, so a channel that isn't ported yet fails loudly.
- `on(event, handler)` returns an unsubscribe function. Tauri's `listen` is async, so the
  adapter hides that.
- The chat stream: `invoke('llm:chat-start', payload)` in `tauri.js` creates a `Channel`,
  passes it to `llm_chat_start`, and re-dispatches its messages to the handlers registered for
  `llm:chat-delta` / `-activity` / `-done` / `-error`.

### 6.2 Settings

- Defaults live in `shared/default-settings.json`, read by `constants.js` (JS) and
  `include_str!` (Rust).
- Rust stores one JSON file in the app config directory with the same top-level keys
  (`SETTINGS_KEYS`), plus `recentFiles`.
- Import from Electron on first run: read `pdf-annotator-settings.json` from Electron's
  `userData` (Linux `~/.config/<app name>/`, Windows `%APPDATA%\<app name>\`, macOS
  `~/Library/Application Support/<app name>/`; confirm the exact folder name in Phase 0, since
  it depends on `productName` vs `name`). Keep `recentFiles` entries that still exist on disk.

### 6.3 Avoiding duplicated logic between JS and Rust

Some of `src/common/` is used on both sides today. Ownership after the migration:

| Function(s) | Owner after migration | Notes |
|---|---|---|
| `LLM_PROVIDERS`, default settings, default prompt templates | `shared/*.json` / `*.md` | Read by both, so there is one source of truth |
| `normalizeModelList`, `createSseParser`, `describeHttpError`, `describeNetworkError`, `reasoningRequestFields`, local model parsing, `getModelsUrl`, `joinUrl` | Rust (`annotator-llm`) | Delete the JS copies once Electron is gone |
| `formatModelLabel`, `resolveVisionSupport`, `sortEfforts`, `EFFORT_ORDER` | JS (UI) | Rust returns raw model info |
| `guessVisionSupport`, `guessReasoningEfforts` | Rust | Applied when listing models; UI reads the result |
| `nextUntitledName`, `docPathFor`, `isPdfFile`, `isChatFile`, `withChatExtension` | Rust | JS keeps only `chatBaseName` for display |
| `codeCellLanguages` | Rust | Used by the run-code confirmation |
| `parseCommand`, `listCommands`, `buildGenerateMessages`, `formatTranscript`, `extractQmd` | JS | Part of the chat UI flow |
| `menuModel` | JS (+ Rust for a macOS native menu) | |

During the migration both copies exist. Shared JSON test fixtures (`test/fixtures/llm/*.json`:
model lists, SSE streams, error bodies) run against both the JS and Rust implementations so
they can't drift.

### 6.4 LLM streaming and cancellation

- `llm_chat_start` spawns a tokio task, stores its `CancellationToken` under `requestId`, and
  returns `{ started: true }` immediately, just like today.
- Deltas are sent through the channel as they arrive. The frontend already batches them every
  30 ms (`flushDelayMs`), so the backend doesn't need to buffer.
- Abort cancels the token. `reqwest` streams and Tavily calls run inside `tokio::select!` with
  the token, and the task sends `Error { code: "aborted" }`, as `err.code === 'aborted'` does
  today.
- Late events after an abort are already ignored by `requestId` checks in the plugin.

### 6.5 Chat pop-out

Today the pop-out is a second `BrowserWindow` created by `window.open` in the same renderer;
Vue teleports the chat panel into it, so both windows share one store. Tauri can't do that.

Options:

1. **Primary-owned state with mutation replication (recommended for parity).** The pop-out is a
   second `WebviewWindow` loading the same bundle with `?view=chat-popout`. It runs a small
   app: `ChatPanel` + a Vuex store whose `chat` module is a replica. The main window stays the
   owner: it broadcasts committed `chat/*` mutations through Tauri events (a Vuex plugin with
   `store.subscribe`), and the pop-out sends user actions (send, stop, select session,
   regenerate, attach chip) back as events that the main store dispatches. On open, the
   pop-out asks for a full snapshot. Streaming, saving and document text stay in the main
   window, so behaviour doesn't change.
2. **Move chat state into Rust.** Rust owns sessions, persistence and streaming; both windows
   are views. This is cleaner long term but a much bigger change to `store/chat.js` (1054
   lines). Consider it after parity.

Window behaviour to keep: remember bounds (`chat-popout:bounds` → settings), keep on screen
(port `keepOnScreen`), frameless with the chat header as drag region, Ctrl+drag anywhere
(`startDragging()` on mousedown with Ctrl held, replacing the drag-start/move/end IPC), dock
button and closing the window both dock it, and closing the main window closes the pop-out.

### 6.6 PDF loading

- Default: `read_pdf_file(path)` → `ipc::Response` with the bytes → `pdfjsLib.getDocument({ data })`.
- Alternative (decided in Phase 0): asset protocol scoped to the opened file's directory, with
  `getDocument({ url })` so PDF.js can use range requests for very large files.
- The PDF.js worker (`pdf.worker.min.mjs`) is served from the app bundle. The Electron build
  needs it `asarUnpack`ed; Tauri has no such requirement.

## 7. Testing strategy

| Today | After migration |
|---|---|
| `npm test`: Mocha + jsdom unit tests for renderer and `src/common` (~3.9k lines) | Unchanged for frontend code; backend-only tests move to Rust |
| Unit tests for main-process modules (`llm.spec.js`, `agent.spec.js`, `quarto.spec.js`, `vision.spec.js`, `chatFiles.spec.js`, parts of `docGen.spec.js`) | Ported to `cargo test` in the matching crate, using shared fixtures where possible |
| Playwright `_electron` e2e (~1.8k lines, fake LLM and Tavily servers) | Two layers, below |

**E2E layer 1: frontend in Chromium with mocked IPC.** Run the renderer bundle in Playwright's
Chromium with `platform/mock.js`, or `@tauri-apps/api/mocks` `mockIPC`, backed by an in-process
fake. This covers UI behaviour (search, highlights, zoom, chat UI, branches, theme) quickly and
on every OS. Most of the current e2e specs can move here with small changes to
`test/e2e/helpers.js`.

**E2E layer 2: the real Tauri app through WebDriver.** Use `tauri-driver` + WebdriverIO on Linux
(WebKitWebDriver) and Windows (msedgedriver). This has no macOS support. Keep the existing fake
LLM/Tavily HTTP servers and point the app at them with environment variables, as today. Cover a
smaller set of end-to-end flows: open a PDF and annotate, save and reload, chat streaming with a
tool call, abort, standalone chat + `/generate` + `/open` with a fake Quarto, Save As, pop-out.

**Golden files.** For each file format, check that Tauri and Electron write the same bytes for
the same input. These tests run in Rust against fixtures captured from the Electron build.

**CI** (the repo has no CI yet; add GitHub Actions on `dev-rust`):

- `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test --workspace`
- `npm run lint`, `npm test`
- E2E layer 1 on ubuntu-latest
- E2E layer 2 on ubuntu-latest (xvfb, webkit2gtk-4.1) and windows-latest
- Bundle builds on Linux and Windows as artifacts for manual testing

## 8. Risks and mitigations

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| 1 | PDF.js is noticeably slower in WebKitGTK (Linux) | Medium | High | Phase 0 gate; Fallback A (PDFium bitmaps from Rust); Fallback B (keep Electron, Rust backend via napi-rs/sidecar) |
| 2 | Missing JS features in older WebKitGTK break pdfjs-dist 4.x | Medium | High | Set a minimum distro version in Phase 0; pin a compatible pdfjs-dist; add polyfills |
| 3 | Pop-out state sync bugs (lost or duplicated messages) | Medium | Medium | Mutation replication with a snapshot-on-open; e2e test streaming while popped out |
| 4 | Shortcuts behave differently without native menu accelerators | Medium | Medium | Single renderer keymap; e2e tests for each shortcut in the README |
| 5 | Branches diverge: features keep landing on `dev` | High | Medium | Merge Phase 1 adapter into `dev` early; merge `dev` → `dev-rust` weekly; new features must use the adapter |
| 6 | Users lose API keys on upgrade | Certain | Low | Clear first-run notice; keys never existed in plaintext anyway |
| 7 | Error message wording changes break e2e tests and user expectations | Medium | Low | Port message strings verbatim; shared fixtures |
| 8 | Linux keyring not available (no Secret Service) | Medium | Medium | Same as today: report weak storage in Settings; offer an encrypted-file fallback only with explicit consent |
| 9 | AppImage + bundled WebKitGTK is large or has graphics driver issues | Medium | Medium | Offer deb/rpm too; document `WEBKIT_DISABLE_DMABUF_RENDERER=1`-style workarounds if they prove necessary in testing |
| 10 | Quarto `srcdoc` iframe and link handling behave differently in webviews | Low | Medium | postMessage bridge (Phase 4); e2e test with a fake Quarto |

### 8.1 Out of scope for this migration

- New features. Feature work continues on `dev` and is merged in.
- A Rust UI (section 9).
- Changing file formats. Any later format change gets its own version bump in
  `PDFMARK_VERSION` / `PDFCHAT_VERSION`.
- Auto-update (Tauri has an updater plugin; consider after 2.0).

### 8.2 API key migration detail

Electron `safeStorage` uses Chromium's OS-crypt: a key in the OS keychain or libsecret, or a
hard-coded fallback on Linux without a keyring. Decrypting this from Rust would mean
re-implementing Chromium's per-OS scheme. That is brittle and not worth it for a handful of keys,
so users re-enter them.

## 9. Optional later phase: more Rust on the frontend (separate decision)

After 2.0 ships on Tauri, if moving the UI to Rust is still a goal, evaluate in this order:

1. **Move pure logic into a Rust core compiled to WASM** (prompt building in `chatPrompt.js`,
   `chatTree.js`, `pdfSearch.js` matching, `highlights.js` planning), called from Vue. This is
   low risk, gives one implementation for both sides, and is easy to roll back.
2. **Move chat state ownership into Rust** (section 6.5 option 2).
3. **Rewrite the UI in Leptos or Dioxus (web target)** component by component. Only worth it if
   the team wants to drop JavaScript entirely. PDF.js, KaTeX and DOMPurify would still be used
   through `wasm-bindgen`.
4. **A native Rust UI.** Prerequisites before even prototyping: a LaTeX math renderer at KaTeX
   quality, PDF text selection/search on top of PDFium, and a rich Markdown editor. Re-evaluate
   when those exist.

Gate for any of these: a written cost/benefit note and a prototype of the hardest component
(the PDF viewer with text layer, highlights and annotation boxes).

## 10. Parity checklist (from the README)

Each item must work in the Tauri build on Linux and Windows before Electron is removed.

**PDF**
- [ ] Open PDF (dialog, recent files, argv, file association, drag and drop, second instance)
- [ ] Zoom (buttons, Ctrl +/−/0), page thumbnails, multi-select, drag to reorder, delete pages, toggle sidebar
- [ ] Concatenate a dropped PDF
- [ ] Markdown annotations: create (double-click), edit, resize, style panel, collapse with title (Ctrl+H), Ctrl+B/I/U
- [ ] LaTeX (inline, display, `\newcommand` macros, error display), code highlighting
- [ ] Text highlights: six colours + custom, Ctrl+Shift+H, change and remove, extend, undo/redo
- [ ] Find (Ctrl+F, Enter/Shift+Enter, F3/Shift+F3, wraps, seeds from selection)
- [ ] Auto-save to `.pdfmark.tmp` after 2 s, Ctrl+S commit, Save As copies PDF + annotations + `.pdfchat`

**Chat**
- [ ] All providers: list models, API keys, keychain status warning
- [ ] Streaming, reasoning display, thinking effort picker and labels, abort
- [ ] Document text budget, context chips (PDF text, notes, replies), Ctrl+L
- [ ] Page images and pasted images for vision models
- [ ] Web search and fetch with step display, tool limit, untrusted wrapping, tools-unsupported fallback
- [ ] Sessions: multiple per PDF, model per session, regenerate/edit branches, branch map, delete
- [ ] Panel resize, full screen, chat zoom, pop-out (move, Ctrl+drag, remember position, dock)
- [ ] `.pdfchat` persistence

**Standalone chats and documents**
- [ ] Ctrl+N, `untitledN.chat` naming, nothing written until the first message, Save As with overwrite prompt
- [ ] `/generate [steer]`, versions in `.versions/`, `/open`, `/open run` with confirmation, `/close`
- [ ] Quarto discovery and settings path, render errors with log, cancel, links open in browser, selections from the document into chat

**App**
- [ ] Welcome screen with recent PDFs and chats
- [ ] Custom title bar and menus (Windows/Linux), window controls, maximize state
- [ ] Light/dark theme incl. title bar, invert PDF colours option
- [ ] Settings modal (all sections), customised shortcuts
- [ ] Settings imported from the Electron version

## 11. Immediate next steps

1. Review this plan and record the decisions listed under Phase 0 (#20).
2. Start Phase 0 (spike) on `rust/phase-0-spike`, and the platform adapter (#15) on `dev` in
   parallel.
3. Set up CI (#18) so every later PR is checked.
