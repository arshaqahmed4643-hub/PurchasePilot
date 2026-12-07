# Develop PurchasePilot

Install Node.js 24 or later. Run these commands from `purchasepilot-ui`.

```powershell
npm ci
npm run check
node --test
npm run desktop
```

To run in a browser during development, use `npm start` and open <http://127.0.0.1:4173/>. The development server uses a separate local database from the installed desktop app.

### Automatic Gmail import

Open **Settings → Gmail & data** in the Windows desktop app. To test with your own Google Cloud project, enable the Gmail API, configure the OAuth consent screen, and create a **Desktop app** OAuth client. If the Google project is in Testing, add your Gmail address as a test user. Download the client JSON, select it under **Automatic Gmail import**, then choose **Connect Gmail** and approve read-only access in your browser. For a configured build or test launch, the app also accepts `PURCHASEPILOT_GMAIL_CLIENT_ID` and `PURCHASEPILOT_GMAIL_CLIENT_SECRET` in its environment. Keep the downloaded client configuration out of source control. [Google Desktop OAuth setup](https://developers.google.com/identity/protocols/oauth2/native-app) · [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)

PurchasePilot checks Gmail's `category:purchases` search while you are signed in. Connecting or turning **Automatic sync** back on starts a new import window for mail received after that moment. Choose **Disconnect** to remove the connection. The Chrome shortcut and Gmail add-on are available separately for manual imports.

## Use your own key for Ask Scout

1. Open [OpenAI API Keys](https://platform.openai.com/api-keys) and select **Create new secret key**.
2. In Windows, search for **Edit environment variables for your account**. Add a
   user variable named `OPENAI_API_KEY` and set its value to the secret key.
3. Quit PurchasePilot completely, then open it again and select **Ask Scout**.

For development, start `npm run desktop` or `npm start` from a shell that has the
environment variable. Use `PURCHASEPILOT_ASSISTANT_MODEL` to override the default
structured-output model (`gpt-4.1-mini`). Keep the key out of source control and
distributed builds.

Open **Ask Scout** using the pilot-cap button in the app. Use **+** to attach
screenshots, PDFs, or other supported files to a message. Sending a message shares
its attachments with OpenAI and bills API usage to the project associated with the
key. Ask Scout to import a specific attachment to save it as a receipt. Purchase
lookups and receipt imports run on the device. The assistant prepares purchase and
budget forms for review and uses the existing verification prompts.

## Host Ask Scout for Windows downloads

Run a single Node.js 24+ web service from this directory. Build with
`npm ci --omit=dev` and start it with `npm run start:scout`. Use
`/health` as the health-check path. Put a dedicated project key in the host's
secret named `OPENAI_API_KEY` and serve the gateway over HTTPS.

Set `PURCHASEPILOT_SCOUT_DAILY_LIMIT` on the host to control the number of
requests accepted each UTC day (100 by default). This counter is per process
and resets on restart. Configure an OpenAI hard spend limit for the gateway
key or project before sharing the installer. The gateway runs three requests
at a time and serves only Scout chat and dictation.

For local testing, set `PURCHASEPILOT_SCOUT_URL` in the desktop app's
environment to point to the gateway, then start PurchasePilot without an
`OPENAI_API_KEY` in that environment. For a release, set `scoutServiceUrl`
in `package.json` to the deployed HTTPS origin before packaging. The Windows
installer includes that URL. Users can start Scout immediately after signing in
to PurchasePilot, and an optional local key takes precedence.

The hosted service forwards only Scout requests, including manually attached
files or dictated audio. Purchases and account records stay on the device.

## Build for Windows

Run `npm run package:win:installer` to build the x64 installer. Find `PurchasePilot-Setup-<version>-x64.exe` in `release/`. The wizard offers a choice of installation folder and an optional desktop shortcut. Uninstalling keeps local account data.

Run `npm run package:win` to build a portable executable. Both Windows builds start their own local Node.js backend and use SQLite for account data.

For the current GitHub download, see the [Windows installation instructions](../README.md#download-for-windows).

## Phone receipt relay development

The relay is retained for development. Receipt Library currently accepts local photo and email uploads, camera capture, and manual entry.

### Deploy the upload service

Run `node receipt-relay.mjs` with Node.js 24 or later on a host with a publicly trusted HTTPS origin. Set the service's `PORT` if required by the host. The HTTPS proxy forwards requests to this Node process and should allow JPEG uploads up to 6 MiB. Use one process because active pairs and photos live in memory. Include `dist/phone-scanner.html`, `dist/phone-scanner.css`, `dist/phone-scanner.js`, and `dist/receipt-autocrop.js` alongside the service. It needs no npm dependencies. Apply a per-client rate limit on `POST /pairs` at the public proxy and exclude authorization headers and request bodies from logs.

Set `receiptRelayUrl` in `package.json` to the deployed HTTPS origin before packaging the desktop app. A developer can override the origin with `PURCHASEPILOT_RECEIPT_RELAY` when testing. End users get the address from the build.

Each QR code authorizes one upload and expires after five minutes. The desktop uses a separate credential to retrieve the JPEG. It deletes the relay copy after saving to the signed-in user's local library. Cancellation, expiration, and service restart clear queued photos. The service holds no PurchasePilot account credentials.

## Back up or restore account data

In **Settings → Gmail & data**, select **Create backup** to download a file with purchases, receipt photos, PDFs and emails, policy PDFs, protection plans, refunds, budgets, categories, preferences, and dismissed reminders. Keep the file private. It contains the original receipt files and purchase details. The backup can be up to 128 MiB.

Sign in to the destination account, then select **Restore backup** and choose the file. Review the contents before restoring. If the destination already has data covered by the backup, **Replace data and restore** replaces that data together. Account credentials, two-step verification, sessions, saved card profiles, and integration connections stay with their original accounts.

**Export receipts as JSON** remains available for purchase records.
