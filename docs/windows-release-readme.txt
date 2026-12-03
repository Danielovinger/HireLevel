HireLevel for Windows

HireLevel - level up your job search.

This folder is for people who want to use HireLevel without opening the source code.

Included files:

- HireLevel.html
- app.js
- column-order.js, capture-history.js
- styles.css
- statistics.js, statistics-view.js, statistics.css
- extension/
- windows-release-readme.txt

Start the app:

1. Double-click HireLevel.html.
2. Your browser will open the HireLevel app.

Explore your progress:

Choose Statistics in the navigation. Select a board to see application conversions,
compare any two default or custom stages, explore top companies and positions,
and see application activity and response timing. Counts use jobs still on that
board. Expand How these numbers work for the rules and older-history limitations.

Arrange custom columns:

Drag a custom column's move handle to its new position, including between the
standard columns. Or focus its handle and press Alt+Left Arrow or Alt+Right Arrow.
Its jobs move with it, and the order is saved for that board and in JSON backups.
Standard columns keep their relative order.

Please Notice:

The app opens as a local file. For the extension to sync captured jobs into HireLevel, Chrome or Edge must allow the extension to access local files.

After installing the extension, open its details page and enable Allow access to file URLs.

HireLevel does not upload job data, account data, or tracking data to a cloud service. The app files open locally in your browser, and tracker data stays in that browser's local storage.

For stronger protection against accidental browser-storage cleanup, open Settings -> Data Storage and create or open a local HireLevel-data.json file. Once connected, HireLevel autosaves changes to that file. If browser storage is ever cleared, open the same data file again to restore the board.

Install the browser extension:

1. Open Chrome or Edge.
2. Go to chrome://extensions or edge://extensions.
3. Turn on Developer mode.
4. Click Load unpacked.
5. Select the extension folder included with this download.
6. Open the HireLevel Capture extension details page.
7. Enable Allow access to file URLs.

Use the extension:

1. Open HireLevel.html so the extension can learn your boards.
2. Open a job page on LinkedIn, Glassdoor, or another career site.
3. If the capture widget does not appear automatically, open the HireLevel Capture extension and click Show capture widget on this page.
4. Choose the board.
5. Choose whether to add the job as Applied or Saved Jobs.
6. Optionally enter a job-specific note.
7. Click Add to HireLevel.
8. If a matching job is found, review its board, current column, and application
   date, then choose Yes, add another or No, cancel.

Duplicate and repost checks:

The extension checks all synced boards and jobs queued for import. It matches
the same listing or the same position title and company, even if a repost has a
new listing ID. It ignores differences in case, spacing, Unicode presentation,
and modest punctuation, while keeping distinct roles and seniority levels separate.

The confirmation shows each match's board, current column, and first application
date when recorded. Application date not recorded means the date is unknown;
Not applied yet is shown only when the available history supports it. Pending
captures are labeled Queued for import. Reopen the tracker if older synced records
show that their details are unavailable.

Yes, add another creates a separate application on the selected board. No, cancel
or Escape leaves your note intact and adds nothing. Changing the page or target
board cancels an open confirmation.

After an update:

1. Reload HireLevel Capture in chrome://extensions or edge://extensions.
2. Refresh HireLevel.html to sync the latest boards, columns, and application dates.
3. Refresh open job pages to load the updated capture widget.

Notes:

- Saved Jobs do not grant XP.
- Applied jobs grant the normal 5 XP once.
- Later application progress should be changed inside HireLevel.
- All HireLevel data stays local on your computer.
- A connected data file protects your board from accidental browser-storage cleanup.
- Export JSON backups regularly if you want to move your data or keep a separate copy.
