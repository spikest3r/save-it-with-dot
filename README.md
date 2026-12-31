# Save it with Dot

Save Instagram reels and your notes to a private library, then ask Dot to find them later.

## Plugin setup

If your workspace allows plugin uploads, open the [plugin ZIP](./save-it-with-dot-public.zip) and click **Download raw file**. Upload that file to your workspace. GitHub’s **Code → Download ZIP** includes the entire project and won’t work as a plugin.

Connect your own Instagram library when prompted. Ask Dot to “Set up live delivery of new reels in my private Dot chat.” Wait for confirmation, then send a reel with a note to @saveitwithdot. Choose one delivery method to avoid duplicate replies.

## ChatGPT deployment

[Connect ChatGPT](https://save-it-with-dot.tonghezhang0.workers.dev/chatgpt) in the same browser as your linked library. Use search_reels for memories and recent_reels for a timeline with pagination. Event tasks require one subscription per library. This Worker does not run Gmail delivery.

The active Worker is chatgpt-worker/main.mjs, adapted from the deployed Cloudflare bundle to preserve sessions, search and delivery retries. The older root main.mjs uses a different session model. Keep the existing D1 database, Worker secrets and schema including sessions and deliveries. Run node chatgpt-worker/check.mjs before deployment. The --live option only uses an isolated sample library and the local reviewer credential. See [submission guide](SUBMISSION.md).

## Legacy development and Gmail reference

These instructions apply to the older implementations only.


Run `npm ci` followed by `node --test *.test.mjs auth-test.mjs test.mjs` with a recent Node.js version that supports SQLite. Set `GMAIL_SENDER_ADDRESS` before running the sender authorization helper. The Gmail pilot also requires a sender field in its configuration.

## Cloudflare and Gmail

[Open the site](https://save-it-with-dot.tonghezhang0.workers.dev/). Workers and D1 handle delivery without a running PC. Instagram must deliver DMs for the sharing account, and the recipient needs access to Gmail event tasks in Dot. Test with an unrelated account before claiming universal access.

1. Connect Instagram from a private browser. Send only the code shown in your own browser to @saveitwithdot.
2. Verify the Gmail address you use with Dot, then copy the setup message into a private Dot chat. Connect Gmail to ChatGPT when asked. Wait for confirmation before sharing a reel. The Gmail sender can retain copies of the email. Never share verification codes.
3. To stop, choose Manage email in your library, stop delivery, and pause the matching task in Dot. The existing plugin is independent and can produce duplicates if both are active.

The production Worker requires gmail.sql and GMAIL_SENDER in Worker secrets. Run node authorize-sender.mjs locally to renew a revoked sender grant with the matching Google desktop OAuth client in Downloads. Keep client and token files private. Verification requires a personal Gmail address and one verified address per library. Unverified records expire. New reels start an email job immediately with six seconds for accompanying notes. A five-minute cron retries eligible failures without calling Dot. Avoid retrying uncertain sends without checking the inbox. A sent result means Gmail accepted the email, not that Dot replied.

Daily UTC ceilings are 40 reel send attempts per library, 100 verification emails and 440 total attempts across the service. Google may impose lower or rolling limits. Quota failures do not remove the saved reel. Broader distribution needs monitoring, appropriate provider approvals and sufficient sending capacity.

## Existing plugin connections

1. In your own private browser choose **Connect Instagram**. DM the entire pairing line to @saveitwithdot from your Instagram account within ten minutes. Never use someone else's code. Return to the same tab and check the connection.
2. Share a reel with a note. A separate reply targeting the reel also works if Instagram supplies the reply ID. A plain follow-up matches only one preceding reel in the last minute. Check the library before relying on a match. Standalone text is stored encrypted but hidden if unmatched. Notes are capped at 4,000 characters. No video transcription or booking is performed.
3. In the same browser, connect the plugin that lists **reel.saved** under Events. Approve the library and send the setup message to your private Dot. Check for an active subscription and share a fresh reel. No recurring check is needed. The private pilot uses Save It With Dot Live Events. After public approval set PUBLIC_PLUGIN_URL to the public ChatGPT plugin page, never the workspace draft. Verify delivery with an unrelated Instagram account and a separate ChatGPT account before promising public access.
4. The owner browser cookie and reader sessions last 90 days. Keep the original profile. There is no self-service recovery after loss of the owner cookie. Revoke readers from the library. Deleting the library also ends reader access. Inbox operators can read Instagram DMs and the service administrator controls the Worker keys. This is not end-to-end encryption.

The cloud library starts empty. Historical PC saves remain local. The paired PC skill reads the live cloud feed and local archive. The Windows profile stores the read-only credential encrypted with DPAPI. The Worker handles new deliveries at /webhook. Use `node --test test.mjs cloud.test.mjs` to exercise both implementations. Use `npm ci` and `npx wrangler deploy` to redeploy the existing Worker. Preserve the D1 binding and the DATA_KEY, VERIFY_TOKEN and META_SECRET Worker secrets. Never regenerate the data key for an existing database. The local setup scripts are for the original pilot machine only.

## Optional standalone Gmail version

One Instagram professional inbox, separate libraries, one Gmail authorization per person. This is a self-hosted pilot. No Instagram or Google credentials are bundled.

## Try it on Windows

Run `node server.mjs --demo` with Node 24 and open http://127.0.0.1:8787. Search for ramen. The demo uses fictional data in RAM and sends nothing. Run `node --test test.mjs` for the checks.

## Connect the service once

1. Run the Dockerfile on a single always-on host with HTTPS, a persistent volume writable by the node user at /data, and a stable public domain. Keep the same volume and key across deployments. Use the hosting provider's secret manager for values listed in .env.example. BASE_URL must be the public origin without a trailing slash. Generate DATA_KEY and VERIFY_TOKEN independently with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep secrets outside synced folders and logs.
2. In [Google Cloud](https://console.cloud.google.com/) enable Gmail API, configure the consent screen and create a web OAuth client. Register BASE_URL/callback using the actual origin. Set GOOGLE_ID and GOOGLE_SECRET. Add pilot Google accounts as test users. Scopes are openid, email and https://www.googleapis.com/auth/gmail.send. Testing refresh tokens may expire in a week. Reconnect and retry failed emails if needed. [Google OAuth guide](https://developers.google.com/identity/protocols/oauth2/web-server).
3. Set up a dedicated professional Instagram account. In [Meta for Developers](https://developers.facebook.com/apps/) open the [Save it with Dot app](https://developers.facebook.com/apps/1218887163816377/) and configure Instagram API with Unified Login using a business portfolio, connect the professional account and enable messaging access. Use instagram_basic and instagram_manage_messages for Unified Login. Set IG_HANDLE without @, IG_ID to the professional recipient ID from the integration, and META_SECRET to the app secret. Enable access to messages in Instagram. Start the service with the host environment injected and `node server.mjs`.
4. Configure the Instagram webhook at BASE_URL/webhook with VERIFY_TOKEN and subscribe to messages. Ensure the professional account itself is subscribed to the app's messages field. Use approved test accounts during development. Verify with a real DM. If no pairing occurs check the recipient ID, account subscription, app roles, and webhook status. Never log complete payloads or OAuth query strings.
5. Before a public launch, complete applicable Meta app review, advanced access, business verification and Google sensitive-scope review. Supply accurate privacy, support and deletion information including any required Meta callback. Add rate limits at the host, operational alerts, backup retention controls and abuse review. The pairing code is a bearer secret. Protect against social engineering and add a second confirmation before broad rollout. Review how untrusted reel content could influence Dot. Gmail send permission allows arbitrary sending even though this code targets Dot addresses only.

## Each person connects once

1. Ask your own Dot to “Set up an email address for yourself.” Copy the exact personal or business dotmail.com address. Use a Gmail or Workspace mailbox matching your ChatGPT sign-in address. [Dot email requirements](https://help.openai.com/en/articles/20001732-set-up-and-use-your-dots-email).
2. Visit the deployed site, connect Google, enter your Dot address, and DM the displayed connect message from your own Instagram to the shared inbox. Only send codes from your own signed-in session. Check connection. One Instagram per Google account. Deleting the account removes local records before re-pairing.
3. Tell Dot once “Keep a private index called Saved with Dot. When I ask about something I saved, check that index. Return the best matching source link and what makes it fit. If more than one fits, ask me one short question.” Never use a shared Page across users.
4. Share a public reel with a distinctive caption using Instagram Share. Refresh the library. Check Gmail Sent and Dot's Recent emails, then ask Dot about a detail without naming the venue. Repeat with a second account and verify neither sees the other's find.

## Boundaries

The webhook saves before responding and immediately starts a background email attempt. Gmail acceptance does not confirm Dot processed it. Failed sends retry with backoff. A crash after Gmail accepts a message can cause a duplicate. Sessions and pending OAuth state reset on restart. SQLite stores account identifiers and routing addresses in plaintext, with encrypted refresh tokens and saved payloads. Deleting a local account cannot recall mail or remove Dot's own records. Revoke Google access separately.

Only supported shares and Instagram links are captured. Temporary media URLs are omitted. A numeric reel ID may yield an inferred, unverified link. Captions and same-message notes may be missing. Private or video-only clues may be inaccessible. This pilot does not transcribe or watch video. No public deployment, production approvals, live delivery or Dot recall are implied by the local tests.
