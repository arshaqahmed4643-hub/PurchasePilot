# Develop PurchasePilot

Install Node.js 24 or later. Run these commands from `purchasepilot-ui`.

```powershell
npm ci
npm run check
node --test
npm run desktop
```

To run in a browser during development, use `npm start` and open <http://127.0.0.1:4173/>. The development server uses a separate local database from the installed desktop app.

## Build for Windows

Run `npm run package:win:installer` to build the x64 installer. Find `PurchasePilot-Setup-<version>-x64.exe` in `release/`. The wizard offers a choice of installation folder and an optional desktop shortcut. Uninstalling keeps local account data.

Run `npm run package:win` to build a portable executable. Both Windows builds start their own local Node.js backend and use SQLite for account data.

For the current GitHub download, see the [Windows installation instructions](../README.md#download-for-windows).
