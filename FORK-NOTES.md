# TickTickSync (Brainforest) — fork notes

This is a fork of [TickTickSync](https://github.com/thesamim/TickTickSync) by thesamim, made for Brainforest. It fixes the fault that makes tasks appear twice in notes when one vault is used on two devices. Only general features go in.

- **Upstream:** thesamim/TickTickSync, commit `c57647c`, version **2.0.19** (joined on 30 December 2026; the fork began from 2.0.16, `41d2b2f`).
- **Fork branch:** `brainforest`. `master` is upstream, untouched.
- **Licence:** GPL-3.0, as upstream. `LICENSE.md`, the author field and the copyright stay as they were. The fork's own files are under the same licence.
- **Plugin id and name:** `tickticksync-brainforest`, "TickTickSync (Brainforest)". The version stays upstream's (2.0.19), so upstream's data migrations and "what's new" list behave as they would for an update.

## Joining 2.0.19 (30 December 2026)

What changed in the fork's own parts when upstream's 2.0.17 to 2.0.19 were brought in:

- Upstream removed `FileMetadataService` and split `services/index.ts` into smaller services. The map below names the old places; the functions are now in `db/files.ts` (`upsertFile`, `updateFilePathAndTasks`, `deleteFileAndClearTasks`, `getFilepathForProjectId`) and `FileTaskQueries`.
- **Which note a list's tasks go to** (`pickDefaultFile`): the note whose property names the list, then a note the user placed (upstream's `managedByPlugin: false`), then the first.
- **An unticked line with a done date** (`[ ] … ✅`): upstream's parser now reads it as "won't do", because 2.0.16 wrote won't-do tasks that way. The fork (`src/fork/untickedLine.ts`) believes that only when the saved task already is won't do. Otherwise the task is open and the leftover date is dropped, so unticking a done task by typing reopens it, as in 2.0.16, and a new line is never created as won't do. Only `[-]` cancels a task. A whole-note scan never sends such a line; it is rewritten from TickTick.
- **Old won't-do lines are repaired without sending anything** (`TaskModificationDetector.repairWontDoLine`): the line becomes `[-] … ❌`, and its new hash and the date's new key are saved with it. When a device still on 2.0.16 puts the old line back, it is repaired again. An edit such as a new title keeps the task won't do, with its saved completion time.
- **✅ and ❌ are one completion date** when the line and the record are closed with the same status (`DateMan.areDatesChanged`), because TickTick has only one. Tests for these three: `src/test/fork/legacyWontDo.test.ts`.
- **The database check** no longer clears the list of a note that names its list in its property.
- **Held new tasks** also count `[-]` and `[/]` boxes, because the sync now sends those too.
- The deletion box (list and due day for each task) covers the new `DatabaseIntegrityService` and `FileTaskSyncService`.
- The database's version did not change, so going back to the 2.0.16 build is a matter of putting its files back.
- Repairing an old won't-do line keeps the record's time of last change, so a change made in TickTick meanwhile still wins.
- Upstream's test "round-trips [-] with ❌" (`wontDoStatus.test.ts`) assumes a time zone at or behind UTC. It fails on a Mac east of it and passes with `TZ=UTC`.

## The fault

Since 2.0, TickTickSync keeps two things in a database (IndexedDB, through Dexie) on each device:

- which note holds each task (`tasks.file`);
- which note is each TickTick list's default note (`files.defaultProjectId`), the note where the list's new tasks go.

Obsidian Sync carries notes, not that database. So the two Macs drift apart. A device whose record doesn't know that a task already sits in a note, or which note is a list's home, writes the task into the list's own note as well. The task is then in two notes. Notes deleted on one device also leave stale entries in the other device's record.

## Map of the original (what reads and writes the record)

The database is opened in `src/db/dexie.ts` as `<vault name> + "TickTickSync"`. The name doesn't include the plugin id, so the fork, with its own id, opens **the same database** as the original. Nothing about the name was changed.

**`files` table (a note's default list).** Written by: `db/files.ts` (`upsertFile`, `deleteFile`, `updateFilePath`); `FileMetadataService.updateFileMetadata` and `deleteFileMetadata`; the "Set default ticktick project for current file" modal (`modals/DefaultProjectModal.ts`); `fileOperation.getOrCreateDefaultFile` and `synchronizeToFile`; `services/index.ts` (`registerNewVaultFile`, which matches a note to a list by file name; `cleanupGhostProjectFileRecords`; the database check); `ProjectSyncService` (list renamed or new); `FolderSyncService` and `FolderMigrationService` (list notes moved between folders); `ListLifecycleService` (archived or deleted lists). Read by: `FileMetadataService.getFilepathForProjectId` (where a list's new tasks go), `FileTaskQueries`, `VaultSyncCoordinator` (`determineTargetFile`, `ensureProjectFilesExist`, which re-creates a missing list note), the sync's file checks (`syncFiles`, which asks "clean up the database?" for missing notes), the status bar and the settings screens.

**`tasks.file` (a task's note).** Written by: the pull from TickTick (`sync/pull.ts`, which keeps the old value, or `""` for a new task); `VaultSyncCoordinator.syncVaultWithDatabase` (after it writes a task into a note); `fileOperation.persistToFile` and `recordVaultSync`; `TaskModificationDetector` (a task line found in another note is treated as a move); `FileMetadataService` (`addTaskToFile`, `removeTaskFromFile`, `deleteFileMetadata`, `updateFilePath`); the duplicate window; the database check. Read by: `VaultSyncCoordinator` (a task whose recorded note exists stays there; otherwise it goes to its list's default note), `TaskModificationDetector.checkForTaskMove` (recorded note ≠ note where the line is ⇒ a move, which can move the task to another list in TickTick), `TaskDeletionHandler` and the deletion checks.

The key points: a task with no usable record goes to its list's default note, even if the task is already in another note; and a record that points at the wrong note makes the plugin either add the task again or treat it as moved.

## The changes

Each was committed on its own, with its tests.

### 0. Fork identity (`src/fork/identity.ts`, `main.ts`)

- Own id and name in `manifest.json`, so Obsidian's updater never swaps it back.
- **Settings copied on first load.** When the fork has no saved settings, it reads the original's `data.json` (`<config folder>/plugins/tickticksync/data.json`) through the vault adapter and saves it as its own. **The TickTick sign-in token is left out**, and so are a legacy `password` and `username` (versions before 1.0.10). They are never copied, logged or written anywhere by the fork. Each write of the copy (`FirstLoadCopy`) first reads the fork's `data.json` again: if settings arrived meanwhile (vault sync from the other Mac, even `{}`), the copy is dropped and those settings are used. The user signs in once in the fork's settings; that sign-in is upstream's code and stores the token where the plugin always keeps it, in the plugin's own `data.json`. Everything else is copied as saved, including `version`, so upstream's migrations don't run twice. The content is never logged.
- **Stands down while the original is on.** Both open the same database, so running both would sync twice. If the original `tickticksync` is enabled, the fork shows a Notice and does nothing else (no sync, no events, no settings tab). This is checked again before every sync and every editor or file event the fork acts on (`StandDown`, through `checkModuleClass` and the file events), so switching the original on later also stops the fork.

### 1. A list's default note is kept in a property on that note

**Why:** the property travels with the note through Obsidian Sync, so every device agrees where a list's tasks go.

- The property is `tickticksync-project: <TickTick list id>` (the name suggested in the drafted upstream issue). A note's database entry now has a marker, `defaultFromProperty`, when its default list came from the property. No database version change was needed.
- **The database follows the property:** at start-up, and while the plugin runs whenever a note's property changes, whether set on this device or brought in by Obsidian Sync.
  - One note names a list → it is that list's default note on this device.
  - The list's other default notes on this device stop being default notes when no task is recorded in them (typically the empty copy TickTickSync made in its tasks folder). If one still holds tasks, it stays, and the named note is preferred.
  - A note whose property is removed stops being a default note (only if its default came from the property).
  - A note without the property keeps what the device's database says, exactly as before.
  - **New tasks wait for the user.** A note that becomes a list's note this way while it holds task lines not yet in TickTick (tagged `#ticktick` with no id, or any open task with full-vault sync) is marked `heldNewTasks`. The sync then doesn't send those lines, on any path: the whole-note check (`TaskModificationDetector.checkFileForNewTasks`) and the editor's line check both stop in `addNewTask`. A Notice with a button, **"Send them to TickTick"**, asks once per session, and again (at most every five minutes) when a held line is typed or edited. The lines are counted the way the sync reads them, every raw line, code blocks and properties included, so a fenced example also holds the note. Only the button (or setting the note's list with "Set default…") lets them go. This matters most when sync is limited to one list: the property can bring a note into that list's scope.
  - **On a fresh device**, the lists aren't known at start-up, so the property can't be used then. Right after the lists are fetched, before the plugin makes a note for a list that has none, the fork adopts the notes that name them (`adoptFetchedLists`), so no second list note is made.
- **When a list has two default notes**, the one named by its property wins (`pickDefaultFile` in `db/files.ts`). Before, the first one in the database won, which depended on the alphabet. With project folders on, the note named by the property also wins over the computed folder path (`VaultSyncCoordinator.determineTargetFile`).
- **The user's notes are never renamed or moved by themselves.** A note that is a list's note through its property and isn't named after the list (`src/fork/listNotes.ts`) is the user's note. When the list is renamed in TickTick, the fork doesn't rename it; a Notice offers **"Rename it to …"** (which also updates links). Project-folder layout treats it as user-managed and never moves it. A note named after its list (the plugin's own list note) is renamed and moved as before, unless it became the list's note on this device only through its property (`adoptedFromProperty`): a name match alone doesn't show that the plugin made it, so such a note also waits for the button.
- **Where the property is written** (only on purpose, never by the rebuild):
  - when the user sets or clears a note's default list with "Set default ticktick project for current file";
  - in the list notes the plugin itself creates (three places: `fileOperation`, `ProjectSyncService`, `VaultSyncCoordinator.ensureProjectFilesExist`);
  - by a new command, **"Write list properties from this device's default notes"**, which asks first and lists the notes. It writes the property only where a list has exactly one default note on this device; lists with two are skipped and listed in the console, so you choose by hand. This carries an existing set-up over. It writes only to the notes the dialog showed, each checked again just before it is written; one whose default changed while the dialog was open is skipped.

### 2. The task-to-note record is rebuilt from the id marks at start-up

**Why:** the notes already say where each task is (`%%[ticktick_id:: …]%%` after each task line), and Obsidian Sync keeps them the same on every device.

- At start-up, right after the database opens and **before** the first sync or anything else reads the record, the fork reads every note once (`RecordRebuildService.scanVault`) and indexes the ids on task lines. Marks outside task lines, in the properties at the top (also in a block scalar) and inside code blocks (also quoted ones; a fence closes only with the same character, at least as long, with nothing but spaces after it) don't count; neither do notes in TickTickSync's backup folder.
- Notes changed or renamed while the scan runs are read again before it ends. A note that can't be read (after a second try) leaves the index incomplete: the record is then left exactly as it was, a Notice says so, the fork behaves as the original for that session, and it tries again at the next sync. It never acts on a partial index.
- For each task in the record:
  - its id is in **one** note → the record points at that note, unless the task's list is unknown to the sync (see the third review, finding 3);
  - its id is in **two or more** notes → see "Clashes" below;
  - its id is in **no** note → the record is kept, unless the note it names is gone (change 3).
  - A task deleted in TickTick keeps its record (the plugin's own deletion handling uses it to remove the line), unless its note is gone. If its note is gone but its line is still in a note (renamed while the plugin was off), the record is kept, and so is the gone note's entry unless it was a list's note: a deleted task recorded in no note has its line removed without a question, so the removal is left to the plugin's own "clean up the database?" question.
- **Only the record changes.** No note is edited. `updatedAt` is not touched, so no task line is rewritten and nothing is sent to TickTick. Each change is applied only if the entry hasn't changed since it was read, under the same lock the sync uses.
- The index then follows notes as they change, are renamed or deleted.
- **A guard in the sync** (`VaultSyncCoordinator`): a task with no usable record (none, or a note that is gone) that is already in **one** note stays in that note, instead of being written into its list's note. This is the case of a task made on the other Mac, which this device's record has never seen. Without it, the rebuild alone would not stop that duplicate. If such a task is in **two** notes, it is not written again at all. A record that points at an existing note is never overridden here, so upstream's handling of moves and restored lists is unchanged.

### 3. Entries for notes that no longer exist are cleared

**Why:** stale entries make the plugin re-create deleted notes, ask "clean up the database?" on every sync, or send tasks to the wrong place.

- At start-up, every note entry whose note is gone is removed. A task recorded in a gone note is pointed at the one note that holds it now, or else recorded as in no note (the same as answering yes to the plugin's own clean-up question).
- A path the vault doesn't list is checked on disk before it counts as gone. So a lagging file list, or a path that differs only in letter case on the Mac's disk, never clears a live entry.
- While the plugin runs, after a note is deleted or renamed, its old entry is removed when nothing needs it (no list, no task recorded in it). This is what Brainforest's "Tidy TickTickSync entries" did. Entries with tasks or a list are left to the plugin's own handling, as before, and the next start-up clears what is left.

### 4. The "tasks deleted from TickTick" box asks once (1 January 2027)

**Why:** a task deleted in TickTick keeps its record, and the record names its note until its line is removed. Every sync asked about every such record. Cancel was written down nowhere, so the next sync asked again; it also asked about lines that had already left the note, for example removed on the other Mac.

- Cancel is kept with the record (`deletionKept`, the time of that deletion). The line stays, and that deletion is never asked about again. A task restored and deleted once more has a new time, so it asks.
- A line that has already left its note is not asked about (`VaultSyncCoordinator.lineHasLeftNote`). A note that is gone or can't be read still asks, and its record stays as it was.
- The other box, "The tasks were removed from the file", leaves out tasks that are already deleted in TickTick (`TaskDeletionHandler.findMissingTaskIds`).
- Each device keeps its own answer, as each keeps its own record: the other Mac may ask once too.

Tests: `VaultSyncCoordinator.test.ts`, `taskDeletionHandler.deleted.test.ts`, `pull_field_mapping.test.ts`.

### 5. Closing the "Latest changes" notice lets the plugin start (2 January 2027)

**Why:** loading waits for this notice, and only its "Got it" button answered. Closed with the cross, Escape or a click outside, the plugin stayed loaded but never synced, with nothing on screen to say so.

- Every way of closing it lets loading go on (`LatestChangesModal.onClose`).
- Switching the plugin off closes the notice, and the switched-off copy stays asleep.

Tests: `modals/latestChangesModal.test.ts`.

## Clashes: how the rebuild handles them

It never guesses and never moves or deletes text.

- **One task id in two or more notes.** The record keeps what it had. A Notice says how many tasks are in more than one note and that nothing was moved or deleted. The console has a warning line per task with the note paths and what the record keeps. During a sync, such a task with no usable record is not written into a third note. Each clash is announced once per session.
- **One list named by two or more notes' property.** Nothing changes for that list. A Notice and a console line name the notes and the list's current default note.
- **A property that can't be used** (it names several lists, is not an id, or the properties can't be read), or that names a list this device doesn't know: that note is left as it is, with a console line.

You fix a clash by keeping one copy (or one property) in the notes. The next start-up, or the next note change, picks that up.

## What changed in upstream's files

For merging upstream's releases, these upstream files have small, marked edits ("Brainforest fork"): `manifest.json`, `eslint.config.mjs` (the brand "Brainforest" for the sentence-case rule), `src/main.ts`, `src/db/schema.ts`, `src/db/files.ts`, `src/repositories/FileMetadataService.ts`, `src/repositories/FileTaskQueries.ts`, `src/services/VaultSyncCoordinator.ts`, `src/services/ProjectSyncService.ts`, `src/services/FolderSyncService.ts`, `src/services/TaskModificationDetector.ts`, `src/services/EventHandlerService.ts`, `src/fileOperation.ts`, `src/modals/DefaultProjectModal.ts`, `src/static/styles.css` (the notice button), and `dist/manifest.json` and `dist/styles.css` (the build copies them). Everything else is new, under `src/fork/` and `src/test/fork/`.

## Checks

No check talks to TickTick. The tests ran with networking switched off (`unshare -rn`), and upstream's API is mocked in every test that touches it.

| Check | Result | Time |
| --- | --- | --- |
| Tests (`vitest`) | 50 files, 536 tests pass (upstream had 40 files, 411 tests; the fork adds 125) | about 20 s |
| Type check (`tsc --noEmit`) | passes | about 3 s |
| Lint (`eslint src/`) | 10 errors and 12 warnings, all in upstream's code and the same as at `41d2b2f`; none in the fork's code | about 10 s |
| Build (`vite build`) | passes | about 1 s |

The fork's tests use made-up notes and ids. The record tests run on the plugin's real database code through `fake-indexeddb`. A rough timing on made-up data: reading and indexing 6,000 notes with 24,000 tasks took about 0.3 s, and planning about 25 ms (not counting Obsidian's own file reads).

**Not verified here:** nothing ran inside Obsidian or against TickTick. Not checked: the first-load settings copy against a real `data.json` (the guard is tested on its own, not through `loadSettings`); the sign-in; the Notices, their buttons and the new command's dialog on screen; the "Set default" modal writing the property; the start-up time on the real vault; Obsidian Sync carrying the property to the other Mac; the phone.

## Trade-offs to know

- **A cross-list move made while the plugin was not running on this device.** Upstream notices that a task line moved from one list's note to another's by comparing the record with the note, and then moves the task in TickTick. The rebuild repoints the record first, so that one move isn't sent to TickTick (the task stays in its old TickTick list, in the new note, and nothing is duplicated or lost). Moves made while the plugin runs, and moves made on the other device, work as before.
- **The property only appears where it is written** (see change 1). Until "Write list properties…" is run once, notes set as default before the fork keep relying on each device's database.
- Start-up reads every note once. On a large vault this adds a moment before the first sync.
- **Held new tasks are held on both kinds of sync.** When sync isn't limited to one list, the original would have sent such a note's new lines at the next sync (to whatever list the note had before). The fork holds them until the button instead, for notes it just made list notes.

## Second review (29 November, Codex): what was fixed

The review of `56d11bf` (`docs/reviews/codex-plugin-forks-2026-11-29.md` in brainforest-plugin). Each finding was checked against the code; the fixes are described in the sections above and tested in `src/test/fork/review.*.test.ts`.

1. **Start-up could create tasks in TickTick** (real, when sync is limited to one list, and the list a note's new tasks go to could change without asking). Fixed: such a note's new tasks are held until "Send them to TickTick". Upstream's own behaviour, sending every unsynced `#ticktick` line in every note it registers on the next sync, is unchanged for notes the fork didn't touch.
2. **Start-up could remove a task line or rename a note** (real, both). Fixed: the deleted-task case keeps its record; a property note isn't renamed (or moved by folder layout) without the button. The archive and delete paths (`ListLifecycleService`) only act after their own dialog: not a new path.
3. **Placement could ignore the property** (real, both: project folders, fresh device). Fixed.
4. **The index could be wrong** (real, partly: quoted fences and block scalars; read failures and edits during the scan). Fixed.
5. **Bulk confirmation could write to another note** (real). Fixed.
- **Defaults and credentials:** a legacy `password` (and `username`) was copied (real, fixed); the copy could overwrite settings that arrived between check and save (real, fixed); switching the original on later left both running (real, fixed for the fork's side; the original can't be stopped from here). Rebuild, property following and list-note properties being automatic after sign-in is the design; with the fixes, none of them writes to TickTick, renames a note or removes a line by itself.

## Third review (Codex round 2, 29 November): what was fixed

The review of `dd40e95`. Each claim was checked against the code; the fixes are tested in `src/test/fork/review3.*.test.ts` (and one case in `review.projectSync.test.ts`).

1. **New-task consent had two bypasses.** Real, both.
   - *Fenced examples and properties:* the hold count skipped them (`scanTaskLines`), but the sync reads every raw line (`checkFileForNewTasks` → `fileMap.getFileLines()`, and `NewFileMap.init` keeps the properties). Fixed: the count now uses the plugin's own tests on every raw line (the id index still ignores code blocks and properties).
   - *Editor line check:* `editor-change` → `lineNewContentTaskCheck` → `checkLineForNewTask` → `addNewTask` never asked about the hold. Fixed: the hold is checked in `addNewTask`, which every sending path goes through; the note's button is shown again so the user can still let them go.
2. **Adoption still allowed automatic renames and moves.** Partly real. The guards treated "named after the list" as "made by the plugin". For notes upstream itself matched by name (`registerNewVaultFile`), that is upstream's own rule and is unchanged. But a note that became the list's note **only through its property** could be renamed or moved without a button. Fixed: such notes carry `adoptedFromProperty` and are never renamed or moved by themselves, whatever their name (`isUsersListNote`, used by `ProjectSyncService` and `FolderSyncService.shouldManageFile`). On a fresh device this also covers list notes the other Mac made, which then ask before a rename: the safe side. The user setting the list ("Set default…") clears the mark.
   - *Incoming tasks written into the property note:* not a fault. Change 1 makes the note named by the property the list's default note, "the note where the list's new tasks go"; giving a note the property is the user's own choice of that note. Left as it is.
3. **Repointing could expose a renamed note to silent removal.** Real. The sync marks a task whose list it doesn't know as deleted and removes its lines from the note its record names without asking (`VaultSyncCoordinator`, orphaned lists). A stale record used to point at a gone note, so nothing was removed; the rebuild would point it at the renamed note. Fixed: a task whose list is not among the lists the sync counts as existing (list cache, inbox, default list, lists named by a note entry) is never repointed; its record is left as it was. A diff check of `03d22b0` found that the note entries were counted before the plan dropped the gone ones: a list whose only entry was a gone note still counted, so its task could be pointed at the renamed note and then lose its line. Fixed: the plan (`planRecordRebuild`) counts only the entries that survive it, with its own default changes applied, and holds such a repoint back. Not changed: a list that is known at start-up and deleted in TickTick later in the session; that is upstream's handling of a deleted list, as it would be had the plugin been running during the rename.
4. **First-load race.** Real, narrowed further, not eliminated. Obsidian has no compare-and-write for `data.json`, so read and write are two steps. The copy now waits while Obsidian Sync reports it is syncing (up to a minute), reads and writes only once it is idle, and reads again if Sync started during the read. The remaining gap is one write call while Sync says it is idle.
- **Parser gap (earlier findings):** real. A line of three backticks followed by `js` closed a backtick block. Fixed: a closing fence has nothing but spaces after it, and a backtick fence whose info string holds a backtick doesn't open a block (CommonMark).
- **Late stand-down for the rebuild's own jobs:** real. The rebuild's listeners and deferred jobs (property following, clearing gone entries, the start-up rebuild, adopting fetched lists) didn't check the original. Fixed: each checks it, also inside the lock, and writes nothing while the original is on. The in-memory index still follows the notes, which writes nothing.

## Switching over (Brainforest)

1. Build a release for BRAT (the release workflow runs on a tag; `main.js` isn't in the repo).
2. Switch the original TickTickSync **off** on every device that runs it. Don't uninstall it yet: its `data.json` is where the settings are copied from, and switching back is the undo.
3. Switch the fork on, on the Air. Its settings are copied; sign in to TickTick once in its settings.
4. Run "Write list properties from this device's default notes" on the Air (its record is in step today, thanks to Brainforest's record fix). Check the list in the dialog first. This adds `tickticksync-project` to the project notes, which Obsidian Sync carries to the Pro.
5. Then the Pro: switch the original off, the fork on, sign in. At its start-up the fork brings the Pro's record in line with the notes.
6. Any test that writes to TickTick still needs his typed go.

**Undo:** switch the fork off and the original back on. The database is the same one, so the original carries on with the record as the fork left it. The `tickticksync-project` properties are harmless to the original, and can be removed with Obsidian's property tools.

## Brainforest code that can go once the fork runs

Paths are in `brainforest-plugin` at commit `ce14aef`.

- **The record check (ISSUE 101, option A):**
  - `src/core/outside/tickticksync.ts` (whole file, 133 lines: `TTS_TESTED`, `TTS_ID`, `idsIn`, `planTtsRecord`, `ttsLine`) and its export in `src/core/outside/index.ts` (line 10);
  - `src/main.js` lines 6766–6775 (the command "Check TickTickSync's record (changes nothing)" and the `ttsKeep` start-up run) and lines 7021–7087 (`ttsRecord` with its comment);
  - the setting `ttsKeep` in `src/core/settings/index.ts` (lines 32–34 and 66);
  - `ttsPart`, `putTts` and `TTS_PART` in `src/speed.js` (lines 46–53, and the export), with "TickTickSync" taken out of `KEPT_PARTS` (line 45) once no device's sync-check note has that part;
  - tests: `tests/core/tickticksync.test.mjs`, `tests/x101-tickticksync-record.test.mjs`, the line for that command in `tests/x10-load.test.mjs` (line 199), and the command count in `tests/harness.test.mjs` (line 28: 41 becomes 39 with the Tidy command gone too).
  - Before deleting `ttsRecord`, its job of undefaulting TickTickSync's empty list copies is done by the fork only for notes with the `tickticksync-project` property, so run step 4 above first.
- **The Tidy command and its watcher:**
  - `src/main.js` lines 6777–6780 (command "Tidy TickTickSync entries"), line 6825 (the watcher's start), lines 7008–7019 (`tidyTickTickEntries`) and lines 7089–7107 (`watchTickTickEntries`);
  - tests: the line in `tests/x10-load.test.mjs` (line 200), and in `tests/x1a-commands-hooks.test.mjs` the id in the command list (lines 14–15) and the "TickTickSync's entries" section (lines 129–188).
- **ISSUE 109's stand-down:** the planned stand-down line in Sync check and Needs you is not built as of `ce14aef`, and is no longer needed: the fork has no version list to fall out of. Close ISSUE 109 (and ISSUE 101) once the fork runs on both Macs.
- **Keep:** the `#ticktick` and `[ticktick_id::` rules in `src/core/index/queue.ts` (the fork writes the same marks), and the TickTick writer in `src/core/outside/ticktick.ts`.
- **Re-point if anything still looks up the plugin by id:** the fork's id is `tickticksync-brainforest`. After the removals above, nothing in Brainforest's `src` looks it up.

## Proposals (not built)

His comment: "You can also consider if there are other improvements (considering also what we want to do with tasks) that we could add to the fork." The plan is one task list in Brainforest, from TickTick and from tick boxes in notes (typefold-approved.md, "Tasks: one list, from TickTick and from your tick boxes"). Ideas, most useful first:

1. **A small public API for Brainforest.** For example `noteForTask(id)`, `taskIdsInNote(path)`, `listNoteFor(listId)` and an event when a sync finishes. Reason: the one task list must treat a synced line and its TickTick task as one task, matched by id. The fork's index already knows this, so Brainforest wouldn't need to reach into the plugin's insides again, which is what caused ISSUE 109.
2. **Accept a list name in the property, or read a second property.** For example `tickticksync-project: Garden`, or a setting that names a property holding list names, such as Brainforest's `ticktick:`. Reason: one property per project note instead of two, and a readable value. Ids stay the default because names can change and repeat.
3. **Check the record before each sync, not only at start-up**, using the live index. Reason: catches drift when the other Mac changes notes mid-session. Needs care, because upstream uses a record that differs from the notes to spot moves.
4. **A "keep this copy" window for clashes**, listing both notes side by side, with nothing done automatically. Reason: today a clash is only reported; fixing it means finding the notes by hand.
5. **Make the duplicate check real.** Upstream's `checkForDuplicates` works on the record, where a task can only have one note, so it never finds anything (and `fileOperation.checkForDuplicates` is empty). The fork's index could feed it. Reason: duplicates already in the vault would be shown at sync time.
6. **Fix a settings-save window in upstream's update path.** `migrateData` saves the settings before they are loaded into memory, so for a moment `data.json` holds the defaults (the fork avoids this for its first-load copy). Worth reporting upstream.
7. **Let "Set default project" offer a list whose only default note here is an empty copy.** Reason: today the modal hides any list that already has a default note on this device, so a project note can't be chosen while TickTickSync's own empty copy exists.
8. **A tick from Brainforest's task list through the Tasks plugin, kept in step.** Before Brainforest ticks synced lines from its pages, test that TickTickSync accepts the Tasks plugin's done date on a synced line (the typefold plan says to test this first). If it doesn't, the fork is the place to fix it.
9. **Offer the three changes upstream** as a pull request (his rule of 28 November: contribute upstream). Posting is his call.

- **Settings tab while the original is on** (30 November): the fork still stops while the original TickTickSync is switched on, but it now keeps a small settings tab that says it is paused and how to switch over, instead of showing no settings at all. `src/fork/pausedTab.ts`, text in `src/fork/identity.ts`, test `src/test/fork/pausedTab.test.ts`.
- **TickTick's "done" wins over an old unticked line** (30 November, after the first live sign-in reopened ten done tasks). A note can hold a line that still shows a task as open after it was ticked in TickTick (the note missed the completion). Upstream's whole-note scan read such a line as the user unticking it and reopened the task in TickTick. Now, during a whole-note scan (`checkFileForModifications`), a line that shows a task open while TickTick has it done sends nothing (no status, dates or text), and the line is marked for rewrite from TickTick when the task is recorded in that note. Unticking still reopens a task when it is done by clicking the box or editing the line. Trade-off: a line unticked while the plugin was off (for example on a device without it) no longer reopens the task; the box is ticked again instead. `src/services/TaskModificationDetector.ts`, test `src/test/fork/staleUntickedLine.test.ts`.
