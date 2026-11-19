# PurchasePilot UI

This is a local prototype for manually saving receipts and viewing purchases, spending, return deadlines, and warranties. Receipts are stored in this browser's localStorage on this device.

## Start on Windows

In PowerShell, from this folder, run:

```powershell
.\start.cmd
```

Then open <http://127.0.0.1:4173/>. Keep the PowerShell window open while using the app. Press `Ctrl+C` to stop it.

The launcher uses the Node.js runtime bundled with Codex when available. If it is unavailable, the launcher uses a Node.js installation on your PATH. It will tell you if neither is available.

If port 4173 is already in use, start on another port:

```powershell
$env:PORT=4174
.\start.cmd
```

Then open <http://127.0.0.1:4174/>.

