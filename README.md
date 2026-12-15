# DocInsight

See, in seconds, how a student's Google Doc or Slides presentation came to be: a timeline of every revision, the document as it stood at any
point, and the moments when large amounts of text arrived at once. It replaces scrolling through File > Version
history > "Show more detailed revisions" one revision at a time.

DocInsight shows evidence of the writing process. It does not judge whether text "is AI": a large insertion of polished
prose is a fact you can see and discuss with the student; whether it came from a model, a friend or the student's own
notes is for you to find out. Everything runs in your browser: no server of its own, no analytics, no copies kept.

- **The extension** (the main tool): adds a DocInsight button to every Google Doc and Slides presentation you open.
- **The web page**, <https://mi3law.github.io/docinsight/>: opens a record a colleague exported, or checks one Doc or
  presentation by its link after you sign in with your school Google account. Nothing to install.
- [PRD.md](PRD.md): the full specification, with every decision and threshold.

You need **edit access** to a Doc or presentation to see its history: Google refuses it to viewers and commenters. Ask
students to share their files with you as an editor.

## Installing the extension (once, about two minutes)

DocInsight is not in the Chrome Web Store; you load it from a folder.

1. Get the folder: on <https://github.com/mi3law/docinsight> click **Code**, **Download ZIP**, and unzip it somewhere you
   will keep it (for example Documents). Or a colleague gives you the folder.
2. In Chrome, open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `docinsight` folder (the one with `manifest.json` in it).
5. Open any Google Doc or Slides presentation, or reload one that was already open. A blue **DocInsight** button appears
   beside the Share button.

Chrome may show a reminder that a developer-mode extension is installed; that is expected.

DocInsight asks Chrome for three permissions: to run on `docs.google.com`, to store its settings in your browser, and to
talk to its optional update helper (below), which does nothing unless you set it up.

## Updating

Chrome never updates a folder-loaded extension, and it keeps running the version it loaded even after the folder's files
change. So DocInsight checks two things each time you open it:

- **Its folder.** If the folder already holds another version (you pulled a git clone, or copied new files over),
  DocInsight reloads itself and the Doc, then opens again on the new version. Nothing to press.
- **GitHub.** When GitHub has a newer version (DocInsight asks at most every ten minutes), an **Update available**
  button appears in its header. It offers two ways:

  - **By hand:** download the ZIP, unzip it, copy everything inside over the files in your DocInsight folder (keep the
    folder where it is), and press **Reload DocInsight**. DocInsight and the Doc's tab reload with the new version. If
    the folder is a git clone, `git pull` there instead; DocInsight picks it up the next time you open it.
  - **In one click (Mac, optional):** set up the update helper once by pasting this line into Terminal (Applications,
    then Utilities):

    ```bash
    curl -fsSL https://raw.githubusercontent.com/mi3law/docinsight/main/updater/setup-mac.sh | bash
    ```

    After that, **Update now** downloads the new version into your DocInsight folder and reloads it. The setup finds
    every DocInsight folder loaded in Chrome on that Mac. Run the line again after moving the folder; add
    `-s -- --remove` after `bash` to remove the helper. The first update may make macOS ask whether Google Chrome may
    use the folder DocInsight is in (if it is in Documents, Desktop or Downloads): allow it. If the folder is a git
    clone, the helper runs `git pull --ff-only` there instead of downloading. Windows has no helper yet; update by hand.

The helper is a short script ([updater/host-mac.sh](updater/host-mac.sh)) registered with Chrome as a native messaging
host that only DocInsight may start. Nothing runs in the background: Chrome starts it when you press **Update now**, and
it touches only DocInsight's own folder.

## Using it

Open a student's Doc and press **DocInsight**. It reads the history with your own Google session and opens over the
document (Escape closes it; **Pop out** opens it in its own tab for a second screen).

- **Data warnings** come first: text that was already there when the history begins (a copied document starts a new
  history with all its text as "baseline"), history Google has consolidated, other accounts, tabs.
- **The timeline**: one bar per step. Height is how much text the step inserted (deletions hang below the line); colour
  and texture say what kind (typed, chunk, bulk insertion, baseline text, Gemini-like, suggestion, restored version,
  deletion). A ▼ marks a bulk insertion. It opens at the finest zoom that fits about 300 bars: sessions, minutes, bursts
  or single entries. **+** zooms in around the current step and **−** steps back out (or drag across bars to zoom into
  them); **By clock** spaces bars by real time with long gaps collapsed. A dashed line marks a new session; a solid,
  dated line marks a new day (a session counts on the day it starts).
- **The document** at the chosen step, in four views: **1 Before and after** (what the step added, highlighted; what it
  removed, struck through, in place), **2 Age** (older text faint, newer strong, measured in writing time up to the step shown, so days between sessions
  do not flatten it; hover for the time), **3 Origin** (bulk
  insertions, chunks, baseline and Gemini-like text marked), **4 Author**. The strip beside the text always shows origin.
- **The side panel**: a plain-language summary, the statistics, each bulk insertion (click one to jump there), the
  indicators, the authors and charts. Every number has a **?** with its definition.
- **Find in every version** (⌘F or Ctrl+F, or the box above the document): finds words in the text as it stood at
  every step, including text that was later deleted or rewritten. Docs' own Find sees only today's text, and Google's
  version history has no search. Each place the words stood is one passage, listed beside the document: when it
  appeared, how it arrived (typed, bulk insertion, baseline text and so on), who wrote it, and whether it is still there
  or when it was removed. Enter goes to the next passage (Shift+Enter, the previous) and opens the document at the step
  where it appeared, highlighted; the timeline marks those steps. Useful for "when did this sentence get here, and how?"
  and for a phrase the student pasted and then deleted, such as a chatbot's "As an AI language model" or a placeholder.
  Capitals, curly quotes and line breaks are matched loosely.
- **Collapsing**: the chevron by **Document** or **Summary** folds that section into a slim strip (click the strip to
  bring it back), and the other takes the full width. Only one folds at a time; the choice is remembered per browser.

Keys: ← → one step · Shift+← → one burst · [ ] one session · Home / End · Space play or pause · + − zoom · 1 to 4 views · T hide the timeline · ⌘F or Ctrl+F find in every version (Enter next, Shift+Enter previous, ⌘G or Ctrl+G next) · Escape close.
Shift-click a second bar to see the net change over a range of steps.

**Your own edits** are left out of the student's statistics. If DocInsight doesn't recognise your account, press
**This is my account** beside your name under Authors once; it remembers.

### What the flags mean

A **bulk insertion** is one save that inserted at least 150 characters and 20 words. Google's log does not record the
clipboard, so DocInsight says "bulk insertion"; a paste is the usual cause, but every flag lists the legitimate ones: the
student's own draft pasted in, voice typing, Gemini in Docs, a template or a copied document, a restored version.
Smaller insertions (40 to 149 characters) are listed as **chunks**, never flagged. Text cut and pasted within the
document keeps its identity and is not counted. Sizes are what a save left in the document, not everything it wrote.

**Dictated passages** come from streaming voice typing (Docs' Tools > Voice typing, or the dictation built into
computers and phones): the recogniser writes each phrase and rewrites it, longer or corrected, until the speaker pauses,
which other tools count as dozens of pastes. DocInsight recognises the rewrites, counts each phrase once as dictated
text, quotes it in its last version, and leaves the earlier versions out of the bulk insertions, typing and deletions.
Dictation is worth a look when it makes up a fifth or more of the final text: it shows the words were spoken, not where
they came from, so a student reading a prepared text aloud looks the same as one composing aloud.

**Placeholders and Markdown marks** are also listed: fill-in fields such as `[Your Name]` or `**Your Name**`, and
formatting written out as characters, such as `**bold**` or `## Heading`. Both are common in text copied from a template
or a chat assistant. DocInsight finds them even if the student deleted them later, and outlines them in the document
view. They are a fact about the text, not about who wrote it: your own template, or a student's `[add a quote here]`
reminder, shows up too, and is labelled as such.

The **indicators** (linearity, delayed revision, typing speed, session structure, formatting order, and the
experimental typing-rhythm ones) each show their data, their rule, their strength and their known false positives.
They are never combined into one score, and there is no "AI probability". Rhythm indicators need Google to have stored
the typing close to keystroke by keystroke; DocInsight measures that on every document and says when it can't.

Thresholds (150 characters and 20 words, a 5-minute session break, a 2-second burst pause, and the rest) are under
**Settings**. A record names any you changed.

### Exporting a record

**Export record** saves one HTML file for a conversation with the student or a referral: the summary, the timeline
(with its dashed session lines and dated day lines), each bulk insertion quoted with the text around it, the
statistics, the indicators with their definitions, the whole final text coloured by origin, your notes, and a closing
statement of what the record does and does not show. Open it in any browser and print it to make a PDF. With "Include the history itself" ticked (the default), a colleague can
open the file on the web page and get the full interactive view. The record contains the student's text: where you
keep it is your and the school's call.

Students can revoke your access or delete their Doc after grading, so the record is the durable evidence.

### Google Slides

DocInsight works the same way on a presentation: open it and press **DocInsight**. What differs:

- **The document view** shows the presentation slide by slide, in the order the slides had at the chosen step: each
  slide's text (the title first, then the other boxes in the slide's own order, as Google's text export lists them),
  then its speaker notes. Slide numbers are left out. The menu above the
  text shows all slides or one; jumping to a bulk insertion switches to its slide. Slides deleted later are listed
  after the others.
- **Copies within the presentation**: a duplicated slide or text box, or text copied into a new box from another one,
  keeps the identity of the text it copies. It is not counted as new writing and never flagged as a bulk insertion. A
  copy of part of a box counts from 20 characters. Undoing a slide deletion brings its text back as an internal move.
- **Only text is read.** Images, shapes, charts and videos, and changes to them, are not shown. Text on the theme's
  layouts and masters is left out. Tables are read cell by cell.
- **Partly checked against a live presentation.** Google's Slides format is undocumented. DocInsight reads it as a 2017
  recording showed it (the kumodocs forensics project). A current presentation (December 2026) still uses the same
  operations, and its text rebuilt this way equals Google's own text export. A live edit history has not been read yet,
  so how Slides records edits such as duplicating a slide is still the 2017 picture. If the rebuilt text looks wrong,
  the **Diagnostics** page compares it with Google's export and saves a report to send. Checking a presentation by link
  on the web page is also untested.

## The one-link web page

<https://mi3law.github.io/docinsight/>

- **Check a Google Doc or presentation**: paste its link and press **Check**. The first check opens Google's sign-in: use your
  school account. The page asks Google for permission to see your Drive files (read-only) and reads the same full
  history the extension reads, with your own access. The sign-in lasts about an hour and is kept only in the open tab;
  **Switch account** under the bar changes it.
- **Download the extension**: a direct download of this folder as a zip, with the four install steps beside it.
- **Open a record** (folded under the extension): choose or drop a record file, or drop it anywhere on the page. No
  sign-in.

Sign-in uses the school's Internal Google sign-in client, the one CensorSearch uses (so Google's sign-in window says
"CensorSearch"); only school accounts can sign in. Since 20 October 2026 the Google Cloud console requires two-step
verification, which the school's Google admin must first allow for the organisation; until then no new client can be
made. To give DocInsight a client of its own (in a new Cloud project named DocInsight, so the window says so), follow CensorSearch's
"Signing in" steps (an Internal client, with `https://mi3law.github.io` as an Authorized JavaScript origin; no API needs
enabling), then put its client ID in [web/config.js](web/config.js) (the sign-in test page reads it from there too). If Google refuses the permission for the school's
project, add the `…/auth/drive.readonly` scope under **Data Access** in the project's Google Auth Platform settings.

## Privacy

Everything happens in your browser. The extension reads a Doc's history from docs.google.com with your own session, only
when you press its button, and only that Doc's history; it keeps nothing but your thresholds and, if you set it, which
author is you. The web page reads only the Doc you name, with a token that stays in the tab. Nothing is sent anywhere
else, there are no analytics, and no copy of any document is kept. Exported records are files you save yourself.

To check for updates, the extension reads the version number in this repository's `manifest.json` on GitHub, at most
every ten minutes. For the beta notice (the version and how long ago the latest change landed), the web page and the extension
ask GitHub's API for this repository's latest commit, at most every ten minutes. Neither request carries anything about
you, your students or any document.

## How it's built

No dependencies and no build step: vanilla JavaScript modules shared by the extension and the web page.

| Path | What it does |
| --- | --- |
| [manifest.json](manifest.json) | The extension (Manifest V3). The whole folder loads as an unpacked extension. |
| [extension/content.js](extension/content.js) | Adds the button, opens the overlay, and fetches this Doc's history for it (same-origin, allow-listed URLs only). |
| [extension/main-world.js](extension/main-world.js) | Reads the request token Docs keeps in the page and hands it over. |
| [extension/overlay.html](extension/overlay.html), [overlay.js](extension/overlay.js) | The overlay and its pop-out. |
| [extension/diagnostics.html](extension/diagnostics.html) | Checks DocInsight against a Doc: rebuilt text against Google's export, how Google batched the typing. Saves reports and anonymised recordings for the tests. |
| [extension/update.js](extension/update.js) | The update checks (the folder's version, then GitHub's) and the **Update available** dialog. |
| [updater/](updater/) | The optional Mac update helper: `setup-mac.sh` installs `host-mac.sh` as a Chrome native messaging host. |
| [src/engine/](src/engine/) | Fetch layer (the only code that knows Google's endpoints), parser and character-identity text model, analysis, indicators, definitions, record export, anonymisation. `slides.js` turns a Slides history into the same shape, one text sequence per text box. Pure modules, run in a Web Worker. |
| [src/ui/](src/ui/) | The interface: timeline, document view, panels, the app shell, and the beta notice (`version.js`). |
| [index.html](index.html), [web/](web/) | The web page: records and the one-link mode. |
| [test/](test/) | `node:test` suites: the fetch layer against a mocked docs.google.com, the replay against synthetic changelogs, every indicator's rule and listed false positives, the record, performance, and recordings of the teacher's own test documents. |
| [spike/](spike/) | Milestone 0: the sign-in test page and the spike's results. |

## Developing

```bash
npm test
```

```bash
python3 -m http.server 8766
```

Then open <http://localhost:8766> for the web page. `node test/helpers/sample-record.js sample.html` writes a synthetic
record to look at. After changing extension files, press reload on DocInsight's card in `chrome://extensions` and reload
the Doc.

**Releasing:** raise `version` in [manifest.json](manifest.json) with every change pushed to `main` that colleagues should
get. The update notice compares that number with each copy's own, so a push without a new version shows no notice.
