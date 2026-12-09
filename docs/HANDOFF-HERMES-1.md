# Handoff: Ghost Bot on Hermes 1.0 (test copy and redesign)

This is the running handoff for the Hermes 1.0 test copy and the redesign built on it. Read it first if you pick
the work up from another account or machine. Update it with every change (Linear KHA-73).

Last updated: 9 Dec 2026 (KHA-79 and KHA-81, phone, on local branch `hermes-1.0-phone`; tested in the iPhone
simulator only).

## What this is

- A test copy of Ghost Bot running on Hermes v1.0.0, kept apart from the live setup.
- The redesign khalil asked for on 9 Dec 2026, modelled on how OpenBot (openbot.run) works. OpenBot 0.87.0 is
  installed on the Mac for reference only. **Its license forbids commercial use: never copy its code, strings or
  assets.** Look at how it behaves, then build our own version.
- Linear project "Ghostbot": https://linear.app/khaliltrifi/project/ghostbot-2e47a90fc5eb. Every commit names its
  KHA- issue.

## Where things live

| What | Where |
|---|---|
| Code (git worktree, branch `hermes-1.0`) | `~/GhostBot-hermes1` |
| Hermes 1.0 home for the test bots | `~/GhostHermes-test` (own venv in `hermes-agent/venv`) |
| Test hub state (token, approvals, workflows) | `~/Library/Application Support/GrooveBot-test` |
| Test hub port | 7431 (localhost, and the Mac's Tailscale IP 100.100.154.37 when started with `GROOVE_LAN_HOST`) |
| **Live setup, do not touch** | `~/GhostHermes`, the hub on port 7430, state in `~/Library/Application Support/GrooveBot`, branch `macbook` |

Branch rules: `hermes-1.0` is local only. Nothing is pushed or merged without khalil saying so, and nothing goes
into `main` without the friend Syst4n's approval. No Claude attribution or co-author lines on commits.

## How to run the test copy

```bash
cd ~/GhostBot-hermes1/app && npm run build        # the hub serves app/dist
cd ~/GhostBot-hermes1 && GROOVE_LAN_HOST=100.100.154.37 scripts/start-test-hub.sh
```

- Open http://127.0.0.1:7431/ on the Mac, or `http://100.100.154.37:7431/#pair=<token>` on the iPhone over
  Tailscale. The token is `token` in the test hub's `hub-state.json`.
- After a frontend change, `npm run build` is enough: reload the page, no hub restart.
- First start of Hermes 1.0 runs a "source completion" (about a minute). Until then the gateway says
  `draining: update_paused`.
- Tests: `scripts/test.sh`. Do not set `HERMES_HOME` when running them (test_usage_spend then opens the real
  state.db and fails).
- Node 24 is at `/opt/homebrew/opt/node@24/bin` (Homebrew's plain node can be broken).

## Done so far (newest first)

| Issue | Change | Main files |
|---|---|---|
| KHA-81 | **Native Paste on the phone.** The "Paste copied file" chip is gone. One tap on the empty message box shows iOS's own menu (Paste next to AutoFill) at the cursor (`Composer.tsx offerPaste`, `ghost-paste showPasteMenu`, a `UIEditMenuInteraction`). Paste attaches any copied file: PDF, audio, Office, CSV, Markdown and other text files, archives (`GhostPasteHook.isFileType`: Apple's own declared types such as `com.apple.m4a-audio` count; its private clipboard markers don't). Copied text still pastes as text. Native: needs a new build. | `mobile/modules/ghost-paste/ios/GhostPasteModule.swift`, `mobile/src/components/Composer.tsx` |
| KHA-79 | **Phone Threads page.** The app opens on Threads (Needs you / Working / Waiting / Archived, like the PC) with a start box and bot picker at the bottom. The dock is Threads, Bots, Canvas; the main bot's chat opens from Bots. A thread (`profile~id`) opens over the pages with its title in the header, sends on its own Hermes session and is renamed after the first message. Long-press a thread: Archive, Delete. The left-to-right swipe to bot search is gone. | `mobile/src/lib/threads.ts`, `components/ThreadsPage.tsx`, `lib/store.ts`, `app/index.tsx`, `components/TabBar.tsx`, `app/chat/[profile].tsx` |
| KHA-78 | **Tasks is called Threads.** The side column, sidebar and page say Threads; an empty thread is named "New thread" (was "New task") until its first message renames it (`threads.clean_title`, `store.send`). | `components/PageRail.tsx`, `Sidebar.tsx`, `TasksPage.tsx`, `ThreadParts.tsx`, `lib/store.ts`, `hub/groove_hub/threads.py`, `app.py` |
| KHA-77 | **Thread fixes from khalil's review.** A question's choices show their descriptions (`lib/choiceText.ts`, Cards, NeedsYouCard, Island). A thread's messages and replies no longer become the bot's preview in the bot list (hub `in_thread`, used by `_watch_replies` and `chat_send`). Threads now notify: the hub watches every finished turn (`_watch_notify`); a thread's new replies go out under "Bot · thread title" (`Notifier.nudge_thread`, `notify.thread_news`), the app's banner and web notification open the thread (`openWhenListed("profile~id")`, `?bot=&thread=`). Replying to a message inside a thread quotes it in the thread, not in the bot's chat. | `lib/choiceText.ts`, `lib/store.ts`, `components/ChatView.tsx`, `TaskThread.tsx`, `lib/island.ts`, `hub/groove_hub/app.py`, `notify.py`, tests `app/tests/kha77.test.mjs`, `hub/tests/test_kha77.py` |
| KHA-75 | **Teammates from threads.** Hermes gives `message_agent` only in a bot's "Bot Chat" session, so a bot in a thread (session "Task: …") said it couldn't reach teammates. The hub now installs the `ghost-threads` Hermes plugin into every bot (`hub/hermes_plugins/ghost-threads`, `hub/groove_hub/thread_plugin.py`, at hub start; the gateway must restart to load a changed plugin). It wraps `tools.message_agent_tool._session_title` so a "Task: " session passes that one gate; delivery, attribution and chain rules are Hermes' own, and the teammate's answer wakes the thread it was asked from. A thread has no Hermes roster in its prompt, so `abilities.team_note` adds the exact `message_agent` target of each teammate the request names. **App:** one call to several bots (`a,b`) shows each bot's picture and name in the "Messaged" line (`targetsOf`, `finishFanOut` in `lib/chat.ts`); the "I've asked them" reply becomes a step once the answer follows (`lib/handOffs.ts`); a hand-off error the bot recovered from no longer fails the thread (`lib/tasks.ts`). **Thread bar:** back arrow, then "bot / title" left-aligned, then ⋯ (✕ removed: back and Esc close). The old back label overlapped the title because a global `.back` rule made it absolute. **Short titles:** after a thread's first message (from + on the Tasks page, or the first message of a "New task" thread, sent with `auto: true`), the hub asks Hermes' small title model (`complete(..., task="title_generation")`, `threads.SHORT_TITLE_SYSTEM`, `short_title`) for a 2-6 word name and renames the thread, unless Owner renamed it first. Older threads keep their names. Tested: "can you suggest three good podcasts…" became "Three startup podcasts for tomorrow's commute". | `hub/hermes_plugins/ghost-threads/`, `hub/groove_hub/thread_plugin.py`, `abilities.py`, `lib/chat.ts`, `lib/handOffs.ts`, `lib/tasks.ts`, `components/ThreadParts.tsx`, `styles/tasks.css`, tests `app/tests/kha75.test.mjs`, `hub/tests/test_kha75.py` |
| KHA-76 | **Only the asked bot answers in a thread.** khalil asked Dana in a thread to ask Connor and Charles and got a mess: teammate tasks ("Khalil wants to know…") in the Tasks list, the teammates' raw answers as bubbles in the task panel, one Dana answer per teammate, and Failed after a misspelt hand-off. Now: a teammate's request is never a task (`lib/tasks.ts`: Owner's task in a bot's chat ends at the next teammate request, and the bot working for a teammate doesn't make Owner's task "working"; a permission it waits on still shows). The task panel folds relays like the chat (`foldRelays` in `TaskThread.tsx`), so teammates show only as "Messaged …" / "Message from …" lines, and the "Messaged" line there opens the bot-to-bot conversation in the bot's chat (`MetaLine from`). One call to several bots reports every reply in one `replies` list, now read (`addRelayCompletion`); those bots get no extra "Message from" line. While teammates are still out the task shows Working ("Waiting for teammates", at most 10 min), not Answered. Bots reply [SILENT] until the last teammate answers, then once for all (notes v66 + `team_note`). A hand-off to a name that isn't a teammate (Hermes `reason: unknown`) adds no error line. Tested in the Ghost Bot Test app: fan-out and two separate hand-offs each ended in one Dana answer, no teammate tasks, no Failed (`docs/openbot-ref/41-ours-thread-teammates-one-answer.jpg`). | `lib/tasks.ts`, `lib/chat.ts`, `components/TaskThread.tsx`, `components/Cards.tsx`, hub `app.py` (notes v66), `abilities.py`, tests `app/tests/kha76.test.mjs` |
| KHA-74 | khalil's 9 Dec review. **Answers:** the managed SOUL notes (v64, `hub/groove_hub/app.py`) tell bots that plans, itineraries, how-tos and research must be the full answer in the reply (bold one-line summary, bullets that start with a bold time or name and give real places, prices and hours, [n] references and a **Sources** list); a page is an extra copy. Model citation tokens (`\ue200cite\ue202turn…\ue201`, shown as boxes and "citeturn…") are dropped in the app (`lib/citations.ts`, used by bubbles and previews). **Pages in Tasks:** the Tasks panel now shows page and file cards (`LatestPages` is null outside a chat). **Threads as sub-chats:** the tab row that floated over the chat is gone; the bot's chat shows a card where each thread began (state, title, latest answer, message count); clicking opens the thread in the chat under a solid bar (back to the bot, title, double-click to rename, ⋯, ✕; Esc closes); ⋯ and right-click offer Rename, Archive, Delete (`/api/threads/delete`, also deletes the Hermes session when Hermes allows). New thread: right-click a bot, or the chat's ⋯ menu. **Old messages:** Mac and PC load the whole chat; "Load old messages" stays on the phone only. **Right-click:** one menu for the app (`lib/contextMenu.ts`, `components/ContextMenu.tsx`): messages (Reply, Copy message, Forward, React ▸, Mark as unread, Delete), bots (New thread, View profile, Mark read/unread, Pin, Move to ▸, Abilities, Copy ID, Hide, Clear chat, Delete bot), threads and task rows (Open, Open in chat, Archive). Text boxes, links and selected text keep the system menu; anywhere else nothing opens (no more "Reload"). Also: the hub sets SO_REUSEADDR so a restart with phones connected doesn't fail with "Address already in use". **Follow-up (9 Dec, review 2):** a thread's step lines no longer leak into the bot's own chat (the hub tags each step line with the stored session id, `HermesLink.stored_id`, and `/api/interim` leaves out the bot's threads unless asked for one with `session=`). The Mac's right-click word selection no longer switches to the system menu (selection is read at mousedown). **Steps like OpenBot:** the bot's in-between lines are no longer bubbles; they sit in italics inside the one steps row with every tool step (`groupSteps` turns them into `__note` lines), each line has an icon (`stepIcon` in `components/Cards.tsx`) and says what it did ("Writing riga.page.tsx", "Running python3", "Using the maps skill"); the row is open while the bot works. **Answers:** notes v65 plus a per-message `ANSWER_NOTE` (`abilities.py`): bold first line, sources as a link written as the site's name after the fact (shown as a small pill, `a.link.source`), no file paths, no failed self-checks. The model's own cite/turn codes have no links behind them (no tool made those ids), so they are dropped, not converted. Previews drop file lines (`plain()`). | `lib/citations.ts`, `lib/threadRows.ts`, `components/ThreadParts.tsx`, `components/ContextMenu.tsx`, `lib/contextMenu.ts`, `styles/contextMenu.css`, `hub/groove_hub/threads.py`, tests `app/tests/kha74.test.mjs`, `hub/tests/test_threads.py` |
| KHA-72 | The owner's letter avatar (initials of the name in Settings > You, "K" for Khalil) sits at the bottom of the side column and opens Settings. The gear, the sidebar's "You" row and the Settings item in the apps menu are gone. The phone keeps its own profile badge at the top of Home. | `components/PageRail.tsx`, `components/Sidebar.tsx`, `lib/initials.ts` |
| KHA-71 | Tasks page (second icon in the side column, with a count of what waits for you). Each bot's latest work is a task in Needs you / Working / Done. The panel beside it shows what was asked, live steps, the answer, the approvals and questions with their buttons (Allow once, Deny, Allow in this chat, Always allow, or the question's answers), Stop, a reply box and Open in chat. + starts a new task with a chosen bot. Floating approval cards stay hidden on this page, since the panel shows them. | `lib/tasks.ts` (pure logic, tested in `app/tests/tasks.test.mjs`), `components/TasksPage.tsx`, `styles/tasks.css`, `components/ApprovalTray.tsx` |
| KHA-66 to KHA-70 | Workflows page: builder, triggers, schedules, agents, conditions, approvals, attachments, image and video steps, results in the bot's chat, version and output history; Dana can create and run workflows from chat. | `components/workflows/`, `hub/groove_hub/workflow_*.py` |
| KHA-65 | Side column with Bots, Workflows, Canvas, Skills and Plugins. | `components/PageRail.tsx` |
| KHA-64 | Usage circle in two halves (5-hour on top, weekly below). | `components/UsageMeter.tsx` |
| KHA-17 | Start script for the test hub on port 7431. | `scripts/start-test-hub.sh` |

## Decisions

- **Tasks are read from the bots' chats.** Each bot has one chat (Hermes session "Bot Chat"), so a task is that
  chat's latest request and everything after it. Nothing new is stored and the hub did not change. OpenBot runs
  several threads per agent at once; doing that here needs a session per task in the hub and a store keyed by
  session instead of by bot. That is the main follow-up if khalil wants parallel tasks per bot.
- Approvals: a hub "Needs your OK" card whose request the chat already draws (`inChat`) shows once, as the chat's
  card, exactly as in the chat view.
- The letter avatar uses the owner name the hub keeps (`/api/user`). The test hub's name was set to "Khalil" on
  9 Dec 2026 to match the live one.

## Checked

- 9 Dec 2026, test hub on 7431: the Tasks page lists the three test bots; a task started from + reached Dana; her
  `rm` of a throwaway file showed "Waiting for your OK", Allow once ran it and the task moved to Done with her
  answer; a second one was denied and she reported she did not remove the file. Full `scripts/test.sh` passes.

- 9 Dec 2026, **iPhone 18 Pro simulator** (iOS 27.2, Debug build `ai.groove.bot.test`) paired with the test hub
  7431. Not on a real iPhone. Worked: the app opens on Threads and lists the hub's threads; a thread opens with its
  title and bot; the start box made a thread, Dana answered and the hub renamed it; Archive moved it out of the list;
  the right swipe on Threads opens nothing; Bots > Dana opens her main chat; one tap on the empty box shows
  Paste | AutoFill; Paste attached a CSV, a PDF and an M4A copied in the Files app; copied text pasted as text; the
  mic recorded and the hub's transcript landed in a thread's box. Not checked: an approval card in a thread (the
  test Dana's terminal auto-approved `rm -rf` of a scratch folder, and changing her approval setting needs
  khalil's OK), sending a pasted file to a bot, Delete, the Canvas page.

## How to run the phone app in the simulator

- `mobile/app.local.json` (gitignored) holds `{"ios":{"bundleIdentifier":"ai.groove.bot.test"}}` so the test build
  sits beside the real app. Then `npx expo prebuild -p ios`, and `pod install` in `mobile/ios` with
  `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8` (CocoaPods fails on the default locale).
- `xcodebuild -workspace GhostBot.xcworkspace -scheme GhostBot -configuration Debug -sdk iphonesimulator
  -derivedDataPath build build`, install `build/Build/Products/Debug-iphonesimulator/GhostBot.app`, and run Metro
  with `npx expo start --dev-client --port 8081` (Expo rewrites `mobile/tsconfig.json` when it starts: don't commit
  that). Pair with `http://127.0.0.1:7431/#pair=<token>` (Settings > Paste link, or paste it in the field).
- Files to paste: put them in the simulator's "On My iPhone" folder
  (`…/data/Containers/Shared/AppGroup/<group.com.apple.FileProvider.LocalStorage>/File Provider Storage`), then
  Files app > hold the file > Copy.

## Open items

- **Tasks page rebuilt like OpenBot's Threads page (KHA-71, 9 Dec 2026), waiting on khalil's review.** Start box
  with a bot picker ("Describe the task"), a "Dana took …  Undo  Open" strip (the task is held 4 s before it is sent,
  so Undo works), thin rows grouped Needs you / Working / Waiting / Archived, and a panel on the right with the
  thread (your bubbles in the bot's colour, "N steps · N failed · time"), Archive, Open in chat, a "Dana needs you"
  card and a reply box. Permissions get Allow once / Deny / Allow in this chat / Always allow; questions get lettered
  answers, Something else, Skip and Done; hub actions get wording for their kind (Send it / Don't send, Pay, Delete
  it / Keep it). Number keys pick, Enter sends, Esc closes. Failed tasks get Retry; a denied step shows a red ✕.
  On the phone, a Tasks button sits in the bot list's top bar. Files: `lib/tasks.ts`, `lib/taskHold.ts`,
  `lib/taskArchive.ts` (archived keys in localStorage), `components/TasksPage.tsx`, `TaskThread.tsx`,
  `NeedsYouCard.tsx`, `TaskIcon.tsx`, `styles/tasks.css`. Our screenshots: `docs/openbot-ref/20-…24-ours-*.jpg`.
  Not like OpenBot yet: no mic in the start box, short titles done in KHA-75,
  and one task per bot.
- **Parallel task threads (KHA-71, 9 Dec 2026).** Each task started on the Tasks page (or with + in a bot's tab row) is
  its own hidden Hermes session titled "Task: …", so one bot runs several tasks at once. The hub lists them in
  `threads.json` in the state folder (`hub/groove_hub/threads.py`, `/api/threads`, `/api/threads/new`,
  `/api/threads/update` for rename and archive; a `threads` socket message tells every app to reload). In the app a
  chat is found by its chat key: the profile for the bot's own chat, `profile~threadId` for a thread
  (`lib/threads.ts`); `lib/store.ts` sends Hermes calls to `profileOf(key)` and routes events by session id. A bot
  with threads shows them as thread cards in its chat (KHA-74; the tab row is gone). Bot-to-bot messages, memory,
  reactions and unread marks still use "Bot Chat" only. Tested on 7431: two Charles tasks ran at once, a follow-up in
  a thread tab, + made a thread named from its first message, the bot's own chat stayed clean.
  The gaps listed here before (thread replies set the bot list preview, no notifications from threads, replies
  quoted into the bot's chat) were fixed in KHA-77. The phone's Threads page is KHA-79 (branch `hermes-1.0-phone`).
- **The island (KHA-71, 9 Dec 2026, Mac).** A black pill at the top of the screen around the notch, like OpenBot's
  (looked at, not copied; its pictures are `docs/openbot-ref/30-31-island-*.jpg`). It shows when a bot waits for
  khalil: a question, a permission for a command, or a hub-held action (an email to send). Closed it shows the bot
  and a chip (Question, Approval, or "N waiting"); hover or click opens the ask, answered with a pick, a typed answer,
  or Allow/Deny ("Send it" for an email). "Later" hides it until a new ask comes; "Open in Ghost Bot" opens the chat
  or thread. The main window works out the list (`lib/island.ts`, sent from `lib/macShell.ts`), the shell owns the
  window (`src-tauri/src/island.rs`, a non-activating panel above the menu bar, `quick_ask_mac.rs::style_island`),
  and the page is `components/Island.tsx` + `styles/island.css`. Tests: `app/tests/island.test.mjs`.
  To run a separate test Mac app against the test hub (never the live one): the shell now reads `GROOVE_HUB_PORT`
  like the hub does; build `npx tauri build --debug --bundles app -c '{"identifier":"ai.groove.bot.test",
  "productName":"Ghost Bot Test"}'` and start its binary with `GROOVE_HUB_PORT=7431`,
  `GROOVE_STATE_DIR=~/Library/Application Support/GrooveBot-test`, `HERMES_HOME=~/GhostHermes-test` (its Ask
  shortcut is off in `~/Library/Application Support/ai.groove.bot.test/quick-ask.json` so it doesn't fight the live
  app's Alt+Space).
  The island window sits above the menu bar (level 101, `island_front`) and macOS may not push it down
  (`constrainFrameRect` is overridden in `GhostBotIslandPanel`). A window in the background gets no mouse-over
  events, so the shell polls the pointer every 120 ms and sends `island-hover` to the page. Tested on the test app:
  hover opens and closes it, a typed answer and Deny went through, "Open in Ghost Bot" opened the thread's tab.
  Screenshots: `docs/openbot-ref/32-37-ours-*.jpg`.
- **Bots ask with their question tool (KHA-71, 9 Dec 2026).** A per-turn note (`abilities.ASK_NOTE`, messages of 4+
  words) tells bots to ask with Hermes' clarify tool (choices, multi_select) instead of writing questions in the reply,
  so they show as the lettered card. Tested: Dana asked "Where would you fly from?" and the Lisbon questions with
  choices. Questions a bot still writes in plain text are found in its last answer (`lib/tasks.ts questionsIn`: a
  list like "where …, how many …, and what's …?" splits into one question each, "X or Y?" gives two choices) and the
  task waits for khalil with a card of answer boxes (`QuestionsCard.tsx`); the island shows them too.
- **Mic in the task box (KHA-71).** The "Describe the task" box has a mic: it records, the hub transcribes, and the
  text lands in the box to send with the arrow (Esc throws a recording away).
- **Before KHA-79/81 reach a phone (ask khalil first):** they change native code, so `runtimeVersion` (0.1.4) needs a
  bump and a new build; an OTA alone would leave old builds without the paste menu. Then check on a real iPhone.
- Settings "Opens first" still picks the main bot (top of Bots, first choice in the start box), but the phone now
  always opens on Threads, so the label reads wrong: maybe rename it "Main bot" (ask khalil).
- Phone: a thread's approval card and voice on a real device still need a test with khalil.
- Approvals and the iPhone on Hermes 1.0 have not had a full test yet.
