# Lumen — Job Tracker & Career Studio

A calm, Apple Liquid Glass web app (PWA) for tracking job applications, networking contacts, and tailoring resumes per role — accessible on both desktop and mobile.

## Features
- **Apple Liquid Glass UI**: Translucent glass surfaces with specular rim highlights, ambient luminous canvas, automatic Light & Dark modes, desktop floating sidebar, and iOS-style floating bottom tab bar on mobile.
- **Jobs Tracker**: Pipeline stages, compensation, role level, work mode (Remote/Hybrid/On-site), job posting link, job description, interview notes, and next-step dates.
- **People CRM**: Track recruiters, hiring managers, referrals, and coffee chats with bidirectional linking to companies and specific job applications.
- **Resume Studio**: Upload a base resume (`.pdf`, `.docx`, `.txt`, `.md`), get live ATS keyword match scoring against any job description, auto-tailor locally or with an optional OpenAI/Gemini API key, save tailored versions per role, and export a clean PDF.
- **Sync & Cloud**: Built-in connectors for **Google Sheets (Apps Script)**, **Supabase**, and **JSON/CSV** local backup.

## Deploying for Web + Mobile Access
1. **Cloudflare Pages** (production, needed for sign-in/sync Functions + D1): connect the repo; no build step. GitHub Pages is intentionally disabled (every push triggered a `pages-build-deployment` Jekyll run that burned Actions minutes). Vercel/Netlify also work for the static app without cloud sync.
2. **Install on iPhone**: Open your deployed URL in Safari → tap **Share** → **Add to Home Screen**.
3. **Enable Cross-Device Sync**: Open **Sync & Cloud** inside Lumen and connect either **Supabase** (recommended for real-time desktop + iPhone sync) or **Google Sheets**.

## Releasing a new version
The app checks `changelog.json` (on the deployed site) to learn the latest version and shows an in-app banner to anyone running an older one. For each release:
1. Add a new entry at the top of `changelog.json` (`version` like `v21`, `date`, `title`, `highlights`).
2. Set `APP_VERSION` and `APP_VERSION_DATE` in `index.html` to match.
3. Set `CACHE_NAME` in `sw.js` to `lumen-<version>`.
4. Run `node scripts/check-version.js`. It fails if the three disagree, which would show a permanent false "update available" notice.
5. Merge to `main`; Cloudflare Pages deploys it. Confirm a "Cloudflare Pages" check appears on the merge commit and passes; if it never appears, push another commit to retrigger the build.

## Calendar sync (Apple Calendar)

Settings has a **Calendar sync** card. It needs no extra setup beyond the cloud sync above.

- **Lumen to Apple Calendar.** `/cal/<user id>.<signature>.ics` is a read-only feed of your Lumen events (60 days back onward). The link is signed with `JWT_SECRET`; "Make a new link" bumps `calRev` in the user's `meta` and stops the old one. Apple refreshes subscribed calendars about hourly.
- **Apple Calendar to Lumen.** Paste a calendar's Public Calendar link (webcal on icloud.com) or pick an `.ics` file. The page is parsed in the browser (next 120 days, simple repeat rules, EXDATE and moved occurrences) and fetched through `/api/ical`, which requires sign-in and only reaches `icloud.com` hosts. Imported events carry `src: 'ical'`, are refreshed on open, and are never put back in the feed.

### Google Calendar (two-way)

Lumen creates its own "Lumen Job Search" calendar in the user's Google account and keeps it in step with their events in both directions. It uses the `calendar.app.created` scope only, so it can touch that calendar and nothing else. One-time setup:

1. **Google Cloud Console.** Create a project, enable the **Google Calendar API**, and set up the Google Auth Platform (External). Under Data Access add the scope `https://www.googleapis.com/auth/calendar.app.created`. Under Audience, switch Publishing status from Testing to **In production**: refresh tokens issued while an app is in Testing expire after 7 days. Under Clients create an **OAuth client ID** of type Web application with the authorized redirect URI `https://<your-site>/api/gcal/callback`.
2. **Cloudflare, Settings, Variables and Secrets.** Add the secrets `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Optionally set `GOOGLE_REDIRECT_URI` if the callback is served from another address.
3. **Database.** In the D1 console run `migrations/0002_google_calendar.sql`.
4. Redeploy. Then Settings, Calendar sync, **Connect Google Calendar** (from the production address, since that is the one registered).

Refresh tokens are stored AES-GCM encrypted with a key derived from `JWT_SECRET`; changing `JWT_SECRET` means reconnecting. Each synced event carries `gId`, `gEtag` and `gHash` so the server can tell which side changed; if both changed, Google wins. Sync runs when the app opens, a few seconds after edits, and every five minutes.

## Cloud sync and sign-in (Cloudflare)

Optional but recommended for a private app: add a plain-text variable `ALLOWED_EMAILS` (comma-separated addresses) so only those people can create an account or request a sign-in link. Leave it unset and anyone with the URL can sign up. Bindings, secrets and variables are set per environment: if you want preview deployments to work with sign-in, add them under Preview as well as Production.

Sign-in and sync run on this site's own backend: Cloudflare Pages Functions (`functions/`, shared code in `lib/cf.js`) with a D1 database. The app talks to it at the same address it is served from. Until the steps below are done, the app works fully offline and sign-in shows "Cloud sync is not set up yet."

One-time setup in the Cloudflare dashboard (Workers & Pages, then this Pages project, then Settings):

1. **Create the database.** Storage & Databases, D1, create one called `lumen`. Open its Console and run the contents of `migrations/0001_init.sql`.
2. **Bind it.** Pages project, Settings, Bindings, add a D1 binding named `DB` pointing at `lumen` (Production, and Preview if you use it).
3. **Add a secret.** Settings, Variables and Secrets, add a secret named `JWT_SECRET` with a long random value (for example the output of `openssl rand -hex 32`).
4. **Optional, for magic links, codes and password reset emails.** Pick one.
   - **Gmail (free, no domain).** At script.google.com create a project and paste in `scripts/gmail-mailer.gs`. In Project Settings, Script Properties, add `KEY` (a long random value) and `ALLOWED` (comma-separated addresses that may receive mail). Deploy as a Web app, execute as **Me**, access **Anyone**. Then add the Pages secrets `GMAIL_SCRIPT_URL` (the web app URL) and `GMAIL_SCRIPT_KEY` (the same value as `KEY`).
   - **Resend.** Add secrets `RESEND_API_KEY` and `MAIL_FROM` (for example `Lumen <no-reply@your-domain>`). Sending to anyone other than yourself needs a verified sending domain.

   Password sign-in works without this step.
5. Redeploy (push any commit, or retry the latest deployment) so the bindings take effect.

Notes: passwords are hashed with PBKDF2; sessions are signed tokens that last an hour and refresh for 60 days; each account's data is one row in `lumen_state` and is limited to about 1.9 MB.
