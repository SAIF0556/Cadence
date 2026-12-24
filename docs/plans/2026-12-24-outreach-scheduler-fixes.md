# Outreach scheduler fixes

_2026-12-24 · branch `main` · owner: repo owner. Status lines are updated as work lands._

## Goal

The LinkedIn outreach scheduler can send a message at the wrong time, twice, or to the wrong person. It can also leave messages stuck, and the daily cap only applies to some sends. This plan fixes the nine scheduler bugs found in a code review. It does so by making the background service worker the only code that changes the message queue, and by moving the scheduling rules into a small pure module with tests.

## Brief for the implementer

- **Scope:** W-1 to W-11, in order. W-1 and W-2 are foundations; W-3 to W-11 each fix one bug. Leave the job-filter code (`src/jobs/**`) alone: it is out of scope.
- **Hard constraints:**
  - No build step and no npm dependencies. The extension must keep loading unpacked from the repo root. Tests use Node's built-in `node:test`.
  - Functions passed to `chrome.scripting.executeScript` (`automate*InPage` in `src/background/background.js`) must stay self-contained: no references to outer variables or helpers.
  - `minimum_chrome_version` is 110. `chrome.alarms.create` only returns a promise from Chrome 111, so do not `await` it.
  - Storage keys and message fields stay backward compatible: existing queues in `chrome.storage.local.scheduledMessages` must keep working.
- Do not commit unless the owner asks.

## Baseline

| Project | Lint | Typecheck | Tests | Notes |
|---|---|---|---|---|
| Extension (repo root) | none configured | none (plain JS) | none | `node --check` passes on all 13 tracked `.js` files |

No known failures before this work.

## How to verify

From the repo root (`Cadence-Job-Suite/`):

```bash
npm test
```

(equivalent to `node --test "tests/*.test.js"`; Node 22 does not accept a bare folder here). Green means every test passes and the exit code is 0. Also run the syntax check:

```bash
for f in $(git ls-files '*.js') tests/*.js src/outreach/scheduling.js; do node --check "$f" || echo "FAIL $f"; done
```

**Manual check (needs a real LinkedIn account, cannot be automated here):** load the folder at `chrome://extensions` → Load unpacked. Then:
1. Schedule a message to a second account you control, both from the clock button in a full-page conversation and from a chat bubble on the feed. The queue should show the right person, and it should arrive at the shown time.
2. Edit a queued message's time to two minutes from now. It should send at the new time, not the old one.
3. Schedule two bulk batches for the same default time. The queue should show no two messages within the stagger interval.
4. Quit Chrome with two messages due in a few minutes, wait until they are overdue, then reopen. Only one should send at once; the other should move later by the stagger interval.

## Work items

### W-1 · Foundation · tests — Test harness

- **Status:** Done. 42 tests across `tests/scheduling.test.js`, `tests/background.test.js`, `tests/common.test.js`.
- **Where:** new `tests/` folder, new `package.json`.
- **Problem:** there are no tests, so none of the fixes below can be checked automatically.
- **Fix:** add `tests/helpers/fake-chrome.js`, an in-memory stand-in for the parts of the `chrome` API the background worker uses: `storage.local` with `onChanged`, `alarms`, `tabs`, `scripting.executeScript`, `notifications`, `runtime.onMessage`/`onInstalled`/`onStartup`. Add `tests/helpers/load-background.js`, which runs `src/background/background.js` in a `vm` context with `importScripts` resolved relative to `src/background/`, and timers sped up 100×. Add a `package.json` with no dependencies and `"test": "node --test \"tests/*.test.js\""`.
- **Test:** the harness is exercised by the tests in W-2 to W-11.
- **Files:** `tests/helpers/fake-chrome.js`, `tests/helpers/load-background.js`, `package.json`
- **Effort:** medium

### W-2 · Foundation · design — Pure scheduling module

- **Status:** Done. `src/outreach/scheduling.js`; 21 tests pass.
- **Where:** new `src/outreach/scheduling.js`; replaces `computeStaggeredTimestamps` and `localDateKey` in `src/popup/popup.js:122-172`.
- **Problem:** the scheduling rules live inside the popup and can only run there.
- **Fix:** create `src/outreach/scheduling.js` exposing `globalThis.CadenceSchedule` (and `module.exports` for Node) with:
  - `localDateKey(date)` — moved from the popup.
  - `allocateSendTimes({ baseEpoch, count, existing, settings, random })` — returns `count` send times, each at or after `baseEpoch`. A time is free when no other message is within `staggerMinutes` of it. Occupied times are pending messages' `scheduledTime`, sending messages' `sendingAt || scheduledTime`, and sent messages' `sentAt`. Consecutive times in one call are `staggerMinutes` + random jitter apart. When `enforceDailyLimit` is on and a local day already has `dailyLimit` non-failed messages, the time rolls to the next day at `defaultTime`. It throws after 10,000 steps rather than loop forever.
  - `planDue(messages, { now, inFlightId, settings, random })` — decides, without side effects, what to do when messages are due (used by W-6 and W-8). Returns `{ messages, changed, claimed }`.
- Load it in the worker (`importScripts`) and in `src/popup/popup.html`.
- **Test:** `tests/scheduling.test.js` covers both functions (cases listed under W-5, W-6, W-8 and W-9).
- **Files:** `src/outreach/scheduling.js`, `src/background/background.js`, `src/popup/popup.html`, `src/popup/popup.js`
- **Effort:** medium

### W-3 · High · correctness — The same message can be sent twice

- **Status:** Done. Before the fix, two alarms firing together delivered "Hello a" twice (3 tabs for 2 messages); the test now passes.
- **Where:** `src/background/background.js:96-121` (`updateMessageState`, the check-then-set in `triggerSend`), `src/background/background.js:90` (overdue `triggerSend(msg.id)` not awaited). Writers outside the worker: `src/popup/popup.js:328-348, 370-375, 670-675, 737-747, 761-764`; `src/outreach/content.js:403-408`.
- **Problem:** the popup, the LinkedIn content script and the worker each read the whole `scheduledMessages` array, change it, and write it back, with nothing serialising them. Overdue messages start in parallel. One write can overwrite another and flip a message from `sending` back to `pending`. The next `syncAlarms` then sees it as overdue and sends it again.
- **Impact:** a recipient can get the same message twice.
- **Fix:** the worker becomes the only writer.
  - In the worker, a promise-chain lock (`withLock`) serialises every read-modify-write of `scheduledMessages`.
  - Add a `chrome.runtime.onMessage` handler for `cadence:schedule`, `cadence:update`, `cadence:retry`, `cadence:delete` and `cadence:clearHistory`. It checks that `sender.id === chrome.runtime.id`, validates its input, and replies `{ ok: true, ... }` or `{ ok: false, error }`.
  - The popup and the content script send these messages instead of writing to storage. They still read storage to render.
  - A message is claimed for sending (`pending` → `sending`) only inside the lock, so only one caller can win.
- **Test:** `tests/background.test.js` — "two alarms firing at once send each message exactly once, one tab at a time".
- **Files:** `src/background/background.js`, `src/popup/popup.js`, `src/outreach/content.js`
- **Effort:** large

### W-4 · High · correctness — Editing a queued message's time is ignored

- **Status:** Done. Test failed before (alarm kept the old time), passes now; also checked in the popup (edit to 09:31 moved to 09:39, alarm moved with it).
- **Where:** `src/background/background.js:82-93`; the edit save is `src/popup/popup.js:655-676`.
- **Problem:** `syncAlarms` only creates an alarm `if (!activeAlarmNames.has(alarmName))`. An edited message already has an alarm, so the old time stays.
- **Impact:** the message sends at the old time.
- **Fix:** `syncAlarms` reads the current queue under the lock and recreates an alarm whenever its `scheduledTime` differs from the message's by more than one second. It runs serialised, so an older storage event can't put an old time back. Edits go through `cadence:update`, which only accepts `pending` messages.
- **Test:** `tests/background.test.js` — "editing a pending message moves its alarm".
- **Files:** `src/background/background.js`, `src/popup/popup.js`
- **Effort:** small

### W-5 · High · correctness — Bulk batches send at the same moments

- **Status:** Done. Checked in the popup: a batch for 09:30 next to a queued 09:30 message went to 09:33 and 09:36.
- **Where:** `src/popup/popup.js:136-162`.
- **Problem:** each batch starts at `baseEpoch` and only spaces messages within itself. Two batches scheduled for the default "tomorrow at 09:30" both send at 09:30, 09:33 and 09:36 (confirmed by running the function).
- **Impact:** pairs of messages go out at once, which defeats the stagger setting.
- **Fix:** `cadence:schedule` allocates times in the worker, under the lock, with `allocateSendTimes`, which avoids slots already taken by queued messages (W-2).
- **Test:** `tests/scheduling.test.js` — "a second batch for the same time does not overlap the first".
- **Files:** `src/outreach/scheduling.js`, `src/background/background.js`, `src/popup/popup.js`
- **Effort:** small (once W-2 and W-3 exist)

### W-6 · High · correctness — Overdue messages all send at once

- **Status:** Done. Test passes (one sent, four at +3/+6/+9/+12 min). Measured on the old code with five overdue messages at browser start: 13 tabs opened at once and 13 messages were delivered to 5 people, the first person 4 times (this burst also shows the W-3 race).
- **Where:** `src/background/background.js:86-91` and the `onAlarm` handler at `:61-66`.
- **Problem:** when Chrome was closed at the scheduled time, every overdue message is sent immediately and in parallel, and missed alarms that Chrome fires at startup do the same. Each opens its own tab.
- **Impact:** a burst of messages, ignoring the stagger and the daily cap.
- **Fix:** one function, `processDue()`, handles everything that is due, whether from an alarm or from `syncAlarms`. Under the lock it calls `planDue`, which:
  1. marks orphaned `sending` messages as failed (W-8);
  2. if a send is already in flight, changes nothing (the in-flight send calls `processDue()` again when it finishes);
  3. otherwise allocates new times for all due messages, starting now. If the first one gets "now", it is claimed (`status: 'sending'`, `sendingAt` and `scheduledTime` set to now). The rest get later times, which become alarms.

  Only one send runs at a time, and each finished send triggers `processDue()` again.
- **Test:** `tests/scheduling.test.js` — "several due messages: one is claimed, the rest move later, spaced by the stagger"; `tests/background.test.js` — "five overdue messages at startup send one now and reschedule the rest".
- **Files:** `src/outreach/scheduling.js`, `src/background/background.js`
- **Effort:** medium

### W-7 · High · correctness — Alarms are not rebuilt after an extension update or reload

- **Status:** Done. Test failed before (no alarm), passes now.
- **Where:** `src/background/background.js:10-37`.
- **Problem:** only `onStartup` calls `syncAlarms`. Chrome's alarm docs say alarms generally persist only until the extension is updated. `onInstalled` (which fires on update) also reads and rewrites `scheduledMessages` without any coordination.
- **Impact:** after an update or a reload, pending messages don't send until the browser restarts or the queue changes.
- **Fix:** add `reconcile()` (`syncAlarms`, then `processDue` for anything due). Run it when the worker script starts, which covers browser start, install, update and wake, and after the `onInstalled` defaults are written. The `onInstalled` defaults run under the lock and only fill in missing keys.
- **Test:** `tests/background.test.js` — "a pending message with no alarm gets one when the worker starts".
- **Files:** `src/background/background.js`
- **Effort:** small

### W-8 · Medium · correctness — Messages can stay in "sending" forever

- **Status:** Done. Test failed before (stayed `sending`), passes now.
- **Where:** `src/background/background.js:121` sets `sending`; nothing ever resets it.
- **Problem:** if the worker stops or Chrome closes mid-send, the message stays `sending`. It never gets an alarm and can't be edited or retried.
- **Fix:** the worker keeps the id of its in-flight send in memory (`inFlightId`). Any `sending` message whose id isn't `inFlightId` belongs to a send that no longer runs: `planDue` marks it `failed` with the error "Interrupted while sending (browser closed or extension restarted). It may have been delivered. Check LinkedIn before retrying." It is not retried automatically (see D-2).
- **Test:** `tests/scheduling.test.js` — "an orphaned sending message is marked failed"; `tests/background.test.js` — "a message left in sending at startup becomes failed and is not resent".
- **Files:** `src/outreach/scheduling.js`, `src/background/background.js`
- **Effort:** small

### W-9 · Medium · correctness — The daily cap only applies to bulk sends

- **Status:** Done. Inline, edit and retry all allocate through the worker; tests pass.
- **Where:** inline scheduling `src/outreach/content.js:392-407`; edit `src/popup/popup.js:670-675`; retry `src/popup/popup.js:737-747`.
- **Problem:** messages scheduled from the clock button on LinkedIn, edited messages and retries keep whatever time they were given.
- **Fix:** `cadence:schedule`, `cadence:update` and `cadence:retry` all allocate times with `allocateSendTimes`, so the stagger and the cap apply everywhere (see D-3). Replies include the final time; the toast in the content script and a new queue banner in the popup say when a time moved. The settings checkbox label changes from "Auto-rollover excess bulk messages to the next day" to "Roll messages over the daily cap to the next day", since it now applies to every message.
- **Test:** `tests/scheduling.test.js` — "a full day rolls to the next day at the default time"; `tests/background.test.js` — "an inline message on a full day moves to the next day".
- **Files:** `src/background/background.js`, `src/outreach/content.js`, `src/popup/popup.js`, `src/popup/popup.html`
- **Effort:** small

### W-10 · High · correctness — A message can be scheduled for the wrong person

- **Status:** Done in code and tests; checked against mock LinkedIn pages, not live LinkedIn. Manual check still needed.
- **Where:** `src/outreach/content.js:89-132` (`openSchedulingModal`, `getThreadId`).
- **Problem:** the conversation id comes first from the page URL, then from any thread link in the whole document. The name comes from the chat bubble, falling back to the whole document. In a chat bubble on top of `/messaging/thread/A/`, or on the feed with another conversation in the page, the name and the id can belong to different people.
- **Impact:** the message is delivered to someone else.
- **Fix:** add a pure `resolveConversationTarget({ inOverlay, overlayThreadHref, overlayProfileHref, pageUrl })` to `src/outreach/common.js`:
  - In a chat bubble, use only links inside that bubble: a thread link gives `threadId`, otherwise the header's profile link gives `profileUrl` (delivered through the profile page, as bulk sends are). If neither is found, return `null`.
  - On a full conversation page, use the thread id from the URL.
  - Never fall back to the rest of the document.

  The recipient name is read only from the same container. When the target is `null`, show "Could not tell which conversation this is…" and schedule nothing. Thread ids stop at `?` and `#`.
  - Added while implementing: the draft is read from the Send button's own composer form, one line per `<p>` (reading `innerText` added a blank line between paragraphs).
  - Added while implementing: when delivering through a profile page, the worker uses the chat window that the Message click opened. If none is new, it only proceeds when exactly one chat window is open. LinkedIn can restore earlier chat windows on page load, so the first open window might belong to someone else.
- **Test:** `tests/common.test.js` — "a chat bubble without its own links does not borrow the page thread" and four more. Also checked in a browser against mock pages: a bubble with a header profile link schedules to that profile even on a thread page; a bubble with no links refuses; a full conversation page uses its thread id and keeps both draft lines.
- **Note:** LinkedIn's live markup was not checked for this plan; the bubble selectors are the existing ones in `src/outreach/selectors.js`. Needs the manual check above.
- **Files:** `src/outreach/common.js`, `src/outreach/content.js`, `src/background/background.js` (message validation)
- **Effort:** medium

### W-11 · Medium · correctness — "Sent" is recorded without checking

- **Status:** Done in code and tests; injected script checked against mock pages, not live LinkedIn. Manual check still needed.
- **Where:** `src/background/background.js:210-222` and `:304-316` (resolve right after `sendBtn.click()`); `src/outreach/selectors.js:6-16`; `src/outreach/content.js:106-109`.
- **Problem:**
  - A message is marked `sent` as soon as Send is clicked.
  - The first input selector is `.msg-form__contenteditable p`, so the schedule dialog only picks up the first paragraph of a draft, and the worker writes a `<p>` inside a `<p>`.
  - The fallbacks `[contenteditable="true"]` and `button[type="submit"]` search the whole page, so they can hit an unrelated control.
  - The injected functions reject with plain strings; how `executeScript` reports a rejected promise is not something the code relies on safely, so specific errors are lost.
- **Fix:**
  - Selectors: `.msg-form__contenteditable` first and the `p` variant removed. Find the input, then require it to be inside a `form` or `.msg-form`, then look for the send button only inside that form.
  - Write one `<p>` per line.
  - After clicking Send, wait up to 8 s for the composer to empty. If it doesn't, report "Clicked Send but LinkedIn did not confirm the message was sent. Check the conversation before retrying." (see D-4).
  - Injected functions always resolve with `{ ok: true }` or `{ ok: false, error }`, and the worker records that error.
  - The "More" button fallback on profile pages matches only `aria-label` containing "more actions" or the exact text "more".
- **Test:** `tests/background.test.js` — "a page script reporting failure marks the message failed with its error"; "a page script reporting success marks it sent". The injected function itself was run against mock pages: success when the box clears (one escaped `<p>` per line), "did not confirm" when it doesn't, and in profile mode it sent from the newly opened chat window, leaving another person's open draft untouched.
- **Note:** the "composer empties after sending" check is unverified against live LinkedIn. Needs the manual check above.
- **Files:** `src/background/background.js`, `src/outreach/selectors.js`, `src/outreach/content.js`
- **Effort:** medium

## Open decisions

None left. Decided by the owner on 2026-12-24:

| ID | Question | Options | Decision |
|---|---|---|---|
| D-1 | What happens to messages that became due while Chrome was closed? | (a) Send them one at a time from now, spaced by the stagger and within the cap. (b) Mark them "missed" for the user to reschedule. | **(a)** |
| D-3 | What happens when a chosen time (clock button, edit, retry) clashes with the stagger or the cap? | (a) Move to the next free slot and tell the user the new time. (b) Refuse and ask for another time. | **(a)** |
| D-4 | Send was clicked but LinkedIn didn't confirm within 8 s. What status? | (a) `failed`, with "check before retrying". (b) `sent` anyway. | **(a)** |

Decided without needing input:

- **D-2:** interrupted sends (W-8) are marked failed, not retried automatically. An automatic retry could deliver the message twice, which is the bug W-3 removes.

## Out of scope / rejected

- **Closing tabs left open by an interrupted send.** That would mean storing the tab id on each message; a stray background tab is harmless and visible.
- **Splitting sent history from the queue in storage.** It would reduce write size, but it changes the storage format, and the lock already removes the race.
- **Job-filter bugs from the same review** (LinkedIn in-app navigation, tracker import duplicates, "Report" with no receiver, Indeed page check, UTC "today"). Separate plan.
- **"Clear History" confirmation, the `tabs` permission, README disclaimer.** Separate polish work.
