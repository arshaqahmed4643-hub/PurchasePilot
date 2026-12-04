# PurchasePilot for Gmail

## Connect Gmail once

1. Install the PurchasePilot add-on and authorize it in Gmail.
2. Open the add-on and click **Get pairing code**.
3. Copy the code into **Settings → Gmail** in the Windows app and click **Connect Gmail**.

Open a receipt, card alert, or warranty email in Gmail and click **Add to Receipt Library**. PurchasePilot checks for uploads at sign-in and periodically while the app is open. Card alerts with complete purchase details appear in **Purchases**. Other receipts and alerts with missing details or a possible matching purchase appear under **Pending Receipts** for review.

## Deploy once as the app publisher

1. On an always-on host, install the project dependencies with `npm ci --omit=dev` in `purchasepilot-ui`. Configure two different random base64url secrets of at least 32 bytes as `PURCHASEPILOT_GMAIL_ADDON_TOKEN` and `PURCHASEPILOT_GMAIL_ENCRYPTION_KEY`. Keep the encryption key with the persistent queue so it can be decrypted after restart. Set `PURCHASEPILOT_GMAIL_QUEUE_DB` to a private persistent SQLite file. Run `node gmail-addon/receiver.mjs` and route `/gmail/*` through a stable HTTPS reverse proxy to `127.0.0.1:4180`. Exclude credentials, pairing requests, and email bodies from proxy logs.
2. Deploy `ReceiptWizard.gs` and `appsscript.json` in the publisher's Apps Script project. Replace the example icon URL and set the URL allowlist to the connector's `https://your-host/gmail/` prefix. In Script properties, set `PURCHASEPILOT_RECEIPT_URL` to `https://your-host/gmail/receipts` and `PURCHASEPILOT_GMAIL_ADDON_TOKEN` to the same add-on token as the host. Use **Deploy → Test deployments** for the private pilot. [Google’s test deployment instructions](https://developers.google.com/workspace/add-ons/how-tos/testing-workspace-addons)
3. Set `gmailConnectorUrl` in `../gmail-config.mjs` to the full HTTPS receipt URL before distributing the Windows build. For a private pilot, the developer can supply `PURCHASEPILOT_GMAIL_SERVICE_URL` as a temporary override. Set `gmailInstallUrl` to the official Google Workspace Marketplace listing once the add-on is published.
4. Test by sending a sample email while PurchasePilot is closed. Open PurchasePilot, sign in and check **Receipt Library → Pending Receipts**. Disconnecting Gmail revokes the paired upload token and removes queued emails for that connection. Imported copies stay in the user’s library. Queued emails expire after seven days.

The automatically assigned upload token is separate from the desktop download token. Each pair gets an isolated queue. The desktop protects its token through Windows credential encryption and acknowledges an email after processing it. The connector deletes the delivered email content and retains its fingerprint for seven days so the add-on can report a repeat submission. Updating the add-on notification requires deploying both `receiver.mjs` and `ReceiptWizard.gs`.

Run the sender, queue, isolation, and desktop import checks with `node --test gmail-addon/gmail-addon.test.mjs`.
