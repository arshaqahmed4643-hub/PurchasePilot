# PurchasePilot

PurchasePilot is a Windows desktop app for saving receipts, tracking spending, and keeping up with returns and warranties.

## Download for Windows

1. Sign in to GitHub with an account that has access to this repository.
2. Open the [PurchasePilot presentation release](https://github.com/arshaqahmed4643-hub/PurchasePilot/releases/tag/v0.1.6-presentation).
3. Under **Assets**, download [PurchasePilot-Setup-0.1.6-x64.exe](https://github.com/arshaqahmed4643-hub/PurchasePilot/releases/download/untagged-378663f1bc0144dc3d6f/PurchasePilot-Setup-0.1.6-x64.exe). Run it to choose an installation folder and an optional desktop shortcut. Then open **PurchasePilot** from the Start menu and create a local account or sign in.

The installer is for 64-bit Windows PCs with an Intel or AMD processor. To update an existing installation, close PurchasePilot and run the new installer. Your local account and saved data stay on the device.

## What it does

- **Capture receipts.** Scan with your camera and optional auto-crop, upload a receipt image, or import a saved confirmation email (.eml). Review the suggested purchase details before saving.
- **Manage purchases.** Browse the Receipt Library, edit purchase history, and search or filter your records.
- **Track spending.** See spending by category and over time. Set an overall budget or category limits with a calculated total, and get alerts on Overview when spending exceeds a budget.
- **Explore the dashboard.** Open the summary cards to see the purchases, return deadlines, and protection plans behind their totals.
- **Track returns and coverage.** View upcoming return and warranty dates, record refund status, and import separate warranty or protection-plan files. Save policy PDFs for reference.
- **Ask Scout.** Get help with purchases or analyze an attachment after signing in to PurchasePilot. The Windows installer connects to the hosted service automatically.
- **Protect account access.** Accounts and records are stored locally. Optional authenticator-based two-step verification protects sign-in and access to saved receipts.

## Development

See the [app development guide](purchasepilot-ui/README.md) for source setup and Windows build commands. PurchasePilot uses Electron, Node.js, and SQLite.

Built by Arshaq Ahmed and Nate Masse for EGR 404, Building Tools with Generative AI.
