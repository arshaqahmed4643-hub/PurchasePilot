# PurchasePilot UI

Create a local account or sign in when PurchasePilot starts. Each account has its own purchase history, receipt photos, and policy documents on this device. Use **Settings → Sign out** to switch accounts.

If you already have saved PurchasePilot data, confirm that the first account should keep it when signing up. The first account will have access to the existing purchases, receipt photos, and policy documents.

## Build the Windows desktop app

With Node.js 24 or later, run these commands from this folder:

```powershell
npm ci
npm run package:win
```

Open the PurchasePilot executable in `release/`. The Windows x64 build launches from the executable and starts its own backend. Purchases and receipt photos are stored in a SQLite database in the app's Windows user-data directory.

To build the Windows setup wizard, run `npm run package:win:installer` and open
`PurchasePilot Setup 0.1.0.exe` in `release/`. The wizard lets you choose an
install folder and opt into a desktop shortcut. You can also launch the installed
app from the Start menu and uninstall it from Windows Settings. The installer
uses the same Windows user-data directory as the portable build and keeps that
data when uninstalling.

To open the desktop app from source during development, run `npm run desktop` after installing dependencies.

## Scan a receipt

1. Select **Add Receipt** and choose **Use Camera** or upload a JPEG, PNG, or WebP image up to 12 MiB.
2. Take a photo if you chose the camera. PurchasePilot saves the image to the library and uses Tesseract.js to suggest the merchant, purchase date, and total.
3. Review the suggestions, enter any missing fields, and save. Open the purchase details to see its original receipt photo.

If the scan fails, select the saved photo in the library to retry or enter the details manually. Text recognition runs on the device.

## Run the development server on Windows

After installing dependencies with `npm ci`, run the following from this folder in PowerShell:

```powershell
.\start.cmd
```

Then open <http://127.0.0.1:4173/>. Keep the PowerShell window open while using the app. Press `Ctrl+C` to stop it.

The launcher uses the Node.js runtime bundled with Codex when available. If it is unavailable, the launcher uses a Node.js installation on your PATH. It will tell you if neither is available.

The development server uses a separate database from the desktop app. If you used the earlier browser prototype, open the development server at the same address and port in the same browser profile to import existing purchases into that database.

If port 4173 is already in use, start on another port:

```powershell
$env:PORT=4174
.\start.cmd
```

Then open <http://127.0.0.1:4174/>.

