# Appointments Tracker

A shared appointments tracker for GP practices: how many appointments were available and are left each day, against targets, with a live count, images for Teams, an import for appointment reports and voice control. It runs as a private website on Cloudflare Pages (the free plan is enough) and as a Windows app built from the same files. It holds counts only, never anything about patients.

## Setting it up

Your own details stay out of Git. Copy the two examples and fill them in:

```
copy data\sites.example.js data\sites.js
copy wrangler.example.toml wrangler.toml
```

`data/sites.js` holds your practices, their targets and the site's address. `wrangler.toml` holds your Cloudflare project and database. The speech model has to be downloaded too (see Voice). Then follow "Private copy on Cloudflare Pages" below.

**To use it:** go to the hosted site. Double-clicking `index.html` also works, with figures kept only in that browser.

## Sites

Choose the site from the list at the top left. Each site has its own figures, targets, notes, live counts, backups and Teams images. Each browser tab stays on its own site, and a new tab opens on the site chosen last. To add another site, add it to `data/sites.js`.

Dates and figures aren't stored in the code. Figures are in the database, and every month up to the current one appears by itself from the calendar. Mark bank holidays as Closed on the Months page. New sites start with the targets in `data/sites.js`, so check them on the Targets page.

To load a site's workbook, run this, choose the site, then use **Data → Import backup**. It expects a Targets tab, and a tab per month with "Day" and "Date" headers in row 8 (the columns are listed at the top of the script).

```
python tools/xlsx_to_backup.py "Workbook.xlsx"
```

## Importing the Appointment book report

Choose the site, then **Data → Import appointment book** and pick the report (.xls or .csv), at the start and end of the day.

- **The report's own day:** its first report sets the starting figure. Later reports that day set the Live count to what's left, and the starting figure stays for the targets and Teams images.
- **Past days:** they keep what they have, and only blanks or placeholder figures get filled.
- **Future days:** they always take the newest numbers.
 The report doesn't name a site, so check the site in the confirmation. You see how many days change and which entered figures get replaced, and you can undo straight after.

- "On the day F2F" or "Face to Face GP" goes into Appts on the day. "Triaged Routine F2F" or "Face to Face GP Routine" goes into Routine F2F, the routine appointments available that day. It isn't counted in any total or target. A 0 is normal, and more of them appear as dates get closer and fill up.
- With "Face to Face GP Routine" reports, Next routine date is filled in on the day the report was run: the first later date with routine appointments. "Triaged Routine F2F" counts don't work that way, so with those it's typed by hand.
- SDA, EA, Resp hub and sessions aren't in the report, so they stay as they are. Closed days are left alone. Imported figures replace rota estimates.
- The file is read on your computer and never uploaded. Only figures that changed are saved, about one small row each, so a year for several sites stays well under 1 MB of the free tier's 5 GB.

## Windows app

The app (`src-tauri/`) is a small Rust program showing these same files in Windows' built-in WebView2 browser engine. It signs in with the same password and shares the same figures through Cloudflare. It isn't code-signed, so Windows may warn on first run, and a work computer may block it.

Building it needs Rust and Microsoft's C++ tools (Visual Studio). `npm run app` builds it, along with an installer.

To publish it, copy `src-tauri/target/release/bundle/nsis/*-setup.exe` to `AppointmentsTrackerSetup.exe` in the folder above this one. `npm run deploy` then publishes it for download from the Data page. Rebuild whenever the tracker's files change, as they're built into the app, and raise the version in `src-tauri/tauri.conf.json` and `Cargo.toml`.

To install on another PC, run the installer. It needs no admin rights, adds a Start menu shortcut and an uninstall entry, and fetches Microsoft's WebView2 only if that PC doesn't have it. Copying the file by USB or Teams works too.

After that the app updates itself. It looks for a new version when it opens and every hour, and **Update now** downloads the installer, checks it against the fingerprint in `version.json`, installs it and opens the app again (`fetchInstaller` in `app.js`, `install_update` in `main.rs`). 

## Monthly recap

**Monthly recap**, on Daily summary and Months, makes an image for Teams, copied the same way as the end-of-day snapshot. It shows average appts, EA total and total on the day with days on target, Klinik forms, average sessions, days with a late routine date, and averages by weekday. The current month counts finished days only, so today joins at 18:30.

## Working day

The day runs 08:00 to 18:30, set in `data/sites.js`. The Live count shows the time left. Before 18:30, today's snapshot says "so far" rather than "end of day", and end-of-day figures show as due rather than missing.

## End of day: posting to Teams

1. On **Daily summary**, check the "End-of-day figures" line. It shows whether Klinik forms, sessions and the next routine date are in, and links to the right row if any are missing.
2. Click **Snapshot for Teams**.
3. Click **Copy image**, then paste into the Teams channel with Ctrl + V. If the browser won't copy, use **Download PNG** and attach the file. **Copy as text** gives the same figures as plain text.

The snapshot always uses a light background, so it reads well in Teams. It shows:
- the site's name and the day's three target figures, with their status;
- Klinik forms (plus the month to date), sessions, and the next routine date;
- the week at a glance.

## Pages

- **Daily summary** is any weekday's figures against target. Use the arrows or the date box to move between days. It opens in a simple view; the **Details** switch adds Klinik forms, sessions, the month so far and more, and each computer remembers its setting.
- **Live count**, turned on with its own switch at the top of Daily summary and shown above the day's figures, counts down what's left through the day, with GP appts on the day, SDA, EA and Resp hub shown separately. Press **− 1** as each one goes, or click a number and type over it. **+ 1** puts one back. Each count starts from that day's figure on the Months sheet, and the sheet, Daily summary and Teams snapshot keep the starting figures.
  - **Routine appts in 2 weeks** counts down the routine slots on the date exactly 2 weeks after the day shown, starting from that date's Routine F2F figure. It works like the other counts, and goes red with the next free date when none are left. A site that takes no routines on Mondays can have a Monday's count cover that Monday through to the Wednesday, with the 2-week check and total running to that Wednesday too (`mondayRoutineToWednesday` in `data/sites.js`).
  - **All routine in the next 2 weeks** adds up what's left on every date from the next working day to that date. Only the 2-week date has its own buttons, so other dates change by import or on the Months sheet.
  - Importing a report starts routine counts again from its figures. A typed Next routine date wins; if none is typed, the first free slot gives the date.
- **Months** is the sheet you type into. EA total, total on the day, the colours, the month summary, the weekday averages and the charts all work themselves out.
  - **Last appt used** and **Klinik at last appt**, the last two columns on the Months sheet. When GP appts on the day reaches 0 on today's Live count, the time is filled in and a box appears for the Klinik cases in by then. Both can be typed on the sheet too, and both are in the CSV export.
  - Moving around: Enter or ↓ goes to the next row, Shift + Enter or ↑ to the row above. ← and → at the edge of a cell move across. Esc puts back the cell's old value.
  - You can paste a column or block straight from Excel or EMIS. Undo appears straight after.
  - Each row can be marked Open, Estimated (shown in italics, from the rota) or Closed (for bank holidays).
  - A cell that isn't a whole number is outlined in red and not saved.
- **Targets** works like the workbook's Targets tab: change a number and every page updates, past months included.
- **Data** lets you add or remove a future month, export a backup or import one, or export to CSV for Excel, for the chosen site. Import and paste can each be undone straight after.

Colours follow the workbook. Appts on the day are green on target, amber up to 5 below and red beyond that. Total on the day is green or amber. SDA, EA, Resp hub and EA total turn amber when below target. The next routine date turns red when it's more than 2 weeks out. Each colour also comes with an icon.

## Where the figures are kept

On the hosted site, figures are shared: everyone signed in sees the same numbers, and a change reaches other open pages in a couple of seconds, and pop-outs too while the browser is hidden behind another program. Each page in use keeps one request to `functions/api/sync.js` waiting for up to 28 seconds until something changes, so it makes about as many requests as asking every 30 seconds would. If that can't get through, it asks every 30 seconds instead, and the pop-out says when it's signed out or not connected. They're stored in a Cloudflare D1 database, behind the same password. Each browser also keeps a copy, so changes made while the connection is down are kept and sent when it's back.

- Live count presses add together, so two people pressing − 1 at once both count. On any other figure, if two people change the same cell, the later change wins.
- A computer with its own unshared figures switches to the shared ones and keeps its old copy on its Data page.
- **Import backup** changes the chosen site's figures for everyone.

Opening `index.html` directly from the folder doesn't share anything. Figures stay in that browser, and **Data → Export backup** and **Import backup** move them.

## Private copy on Cloudflare Pages

The site can be hosted on Cloudflare Pages behind one shared password, entered on the site's own sign-in page (no browser pop-up). The check lives in `functions/_middleware.js`. The password is kept in Cloudflare as the `SITE_PASSWORD` secret, never in the code. Until that secret is set, the site turns everyone away. A sign-in lasts 7 days on that browser, or until Data → Sign out. Changing the password signs everyone out.

The first time only, run these from this folder:

```
npm install
npx wrangler login
npx wrangler d1 create your-database
npx wrangler d1 execute your-database --remote --file schema.sql
npx wrangler pages project create your-project --production-branch main
npx wrangler pages secret put SITE_PASSWORD --project-name your-project
```

To publish, or to publish changes:

```
npm run deploy
```

The build tags each script and stylesheet link with a fingerprint of the file (`app.js?v=…`). Browsers keep those files for a year and only fetch the page itself on each visit, so it opens faster and makes fewer requests. When a file changes, its fingerprint changes and everyone gets the new copy on their next refresh. There's nothing to bump by hand.

To try it locally with a test password, put `SITE_PASSWORD=...` in `.dev.vars`, then set up a local test database and run the preview. `.dev.vars` and the local database are never uploaded.

```
npx wrangler d1 execute your-database --local --file schema.sql
npm run preview
```

The database table definitions are in `schema.sql`.

## Live count pop-outs

Two buttons on Daily summary open a small Live count window that stays on top of other programs:

- **Pop out**, for the triage doctor: just the numbers.
- **Admin pop out**, for the admin team: the same numbers with −1 and +1 buttons, which count exactly like the ones on the page.

Both follow the counts as they change. In the app they are separate windows and close with the main one; presses in the admin one are made by the main window, so only one window talks to the shared figures. On the website they use the browser's picture-in-picture window (Edge and Chrome), which allows one at a time.

## Voice

Ask for a count, or change one, while EMIS or any other program is in front. Turn it on with the **Voice** button on Daily summary. Each computer keeps its own setting.

- **To talk to it:** press Ctrl + Shift + Space (or the shortcut chosen in the Voice settings), or click **Speak** on Daily summary or a pop-out. Wait for the beep, then talk. It stops when you do, or when you press again.
- **Hands-free** (off to start with): questions about a count need no button, such as "How many EA are left?". Changes have to start with "Tracker", so talk in the room can't alter anything. The microphone stays open while this is on.
- **What to say:** whatever comes naturally. Short is fine too: "Appointment count", "EA number", "EA minus one", "On the day set to 50". It looks for which count, how many, and whether that's more or fewer. "Appointments" on its own means the urgent on-the-day GP appointments; the others have to be named.
  - "How many EA appointments do we have left?", "What's left on the day?", "When's the next routine?"
  - "Take away two appointments", "Take two EA appointments away", "We've used one resp hub", "Add one back to SDA"
  - "Take one off EA and two off SDA", "Set EA to five"
  - "Undo that" takes back the last thing changed by voice.
- **If it isn't sure:** it changes nothing, and shows the words it heard. A sentence with any word it doesn't expect isn't treated as a command.
- **Replies:** each reply is read out and shown in a small bar in the bottom-right corner. The bar stays on top but never takes the focus, so typing in EMIS isn't interrupted. **Speak replies** off shows the bar only, with no beep. **Voice for replies** and **Speed** choose who reads them and how fast; changing either plays a sample. **Natural voice** is a set of recordings built into the app. The others are the computer's own Windows voices, which also step in for anything that wasn't recorded, such as a count of over 160 GP appointments.
- **Privacy:** speech is turned into words on the computer itself by Whisper, a speech model. Nothing said is recorded, saved or sent anywhere.
- **Requirements:** a processor from about 2013 or later. The first time Voice is turned on, the app downloads the model (57 MB) from this site, so it has to be signed in.

How it fits together: `src-tauri/src/ears.rs` is the microphone and Whisper, `voice.rs` runs the listening and talking, and `voice.js` works out what was meant. To teach it another way of saying something, change `voice.js`; there's no fixed list of phrases. A figure it isn't sure it heard right ("nine EA" can come out as "90 EA") is read back for a yes or no before anything changes. Sentences it has to get right are in `tools/voice/phrases.json`, checked by `node tools/check.mjs`. `cargo run --release --example hear -- ../voice-model/ggml-base.en-q5_1.bin file.wav` (in `src-tauri`) shows what a recording is heard as.

To build the app on a new computer, two things aren't in the source and need adding first:

- `voice-model/ggml-base.en-q5_1.bin`, from https://huggingface.co/ggerganov/whisper.cpp (MIT licence). `tools/build.mjs` splits it up for the site, as Cloudflare's limit is 25 MB a file.
- `.build-tools`: `py -3.11 -m venv .build-tools`, then `.build-tools\Scripts\python -m pip install cmake libclang`. Visual Studio's C++ tools are needed too.

"Appointments" on its own could mean the urgent ones or everything, so it asks back "On the day, or all?" and listens for the answer. All means on the day, EA, SDA and resp hub together. Changing "appointments" always means the on-the-day ones. "Take two off" asks which count, and a number that might be its sound-alike (15 and 50) is checked first if the other is nearer the current count.

`node tools/check.mjs` checks that every phrase in `tools/voice/phrases.json` still works and that the live site is up and private. Add to that file when adding phrases to `voice.js`.

### Voice on the website

The website has voice too, for PCs that can't have the app. It works the same way, but only from a **Speak** button (on Daily summary or a pop-out): there's no shortcut or hands-free. Use Edge or Chrome. Speech is still worked out on the PC, inside the browser, and never sent anywhere. The first time, each browser downloads about 65 MB, then keeps it. It takes 1 to 2 seconds to answer and uses about 190 MB of memory, which it lets go of after five quiet minutes.

`voice-web.js` does what the Rust code does for the app, `voice-worker.js` runs the engine off to one side, and `voice-engine/` holds whisper.cpp built for browsers. `tools/voice/build-engine.sh` rebuilds that. It needs the two `Cross-Origin-` headers in `functions/_middleware.js`: without them the Voice button doesn't appear, and any picture or script added from another site has to allow it.

The natural voice was made up by an AI voice model (Qwen3-TTS) and isn't a real person's. Its recordings are in `src-tauri/src/replies.bin`. After changing what a reply says in `app.js`, make the same change in `tools/voice/replies.py` and run `tools/voice/record.py` (its first lines say how; it needs an NVIDIA graphics card). `cargo run --example say -- folder 1.18 "11 GP appointments left."` saves a reply as a WAV to check it.

## Third-party parts

`voice-engine/whisper.js` and `whisper.wasm` are built from [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT licence, in `voice-engine/LICENSE-whisper.cpp`).
