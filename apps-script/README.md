# Google Sheet storage

Scans and the monthly Google usage count live in a Google Sheet. `Code.gs` is the Apps Script that reads and writes it. The tracker runs only on this computer (`npm run dev`, then open `localhost:3000`).

## Setup (once)

1. **Make the Sheet.** Go to sheets.new and name it something like "Geomap scans". The script creates the `Scans` and `Usage` tabs on its own the first time it runs.
2. **Add the script.** In the Sheet: Extensions → Apps Script. Delete the sample code, paste in all of `Code.gs`, and click Save.
3. **Set the secret.** Make a long random string, for example:
   ```
   node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
   ```
   In Apps Script: Project Settings (gear icon) → Script Properties → Add script property. Name: `SECRET`. Value: your string.
4. **Deploy it.** Deploy → New deployment → gear icon next to "Select type" → Web app.
   - Execute as: **Me**
   - Who has access: **Anyone** (the secret is what keeps other people out)

   Click Deploy and approve the permissions it asks for. Copy the **Web app URL** (it ends in `/exec`).
5. **Tell the app.** Add these two lines to `.env.local`:
   ```
   SHEET_URL=<the web app URL>
   SHEET_SECRET=<the same string as step 3>
   ```
   The `SUPABASE_*`, `RESEND_*` and `LEADS_*` lines are no longer used and can be deleted.
6. **Bring over old scans** (only if you have a Supabase export in `data/`):
   ```
   node --env-file=.env.local data/import-to-sheet.mjs
   ```
   It's safe to run twice.

## Changing the script later

Paste the new code, Save, then Deploy → Manage deployments → pencil icon → Version: **New version** → Deploy. That keeps the same URL. A brand-new deployment gets a new URL, and you'd have to update `SHEET_URL`.

## Notes

- Each scan is one row. The full scan is stored in the `payload` column, so don't edit that cell by hand. The other columns are there to read and sort. Deleting a row deletes that scan.
- Grids are capped at 7×7 (49 points). A scan is about 13,000 characters, and one cell holds 50,000.
- The usage count is kept in memory while the app runs and saved to the Sheet a couple of seconds after the last search. If the Sheet can't be reached, searches stop rather than running past the monthly cap.
