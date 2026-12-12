<div align="center">

<img src="docs/assets/logo.png" alt="Skyro Biller" width="112" height="112">

# Skyro Biller

**Smart GST billing for Windows. Fast to bill. Remembers your products and customers.**

[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0071e3?style=flat-square)](#install)
[![Electron](https://img.shields.io/badge/Electron-33-47848f?style=flat-square)](https://www.electronjs.org)
[![React](https://img.shields.io/badge/React-18-149eca?style=flat-square)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square)](https://www.typescriptlang.org)
[![Local first](https://img.shields.io/badge/data-local--first-1e7e34?style=flat-square)](#how-your-data-is-kept-safe)

<br>

<img src="docs/screenshots/dashboard.png" alt="Skyro Biller dashboard in light theme" width="860">

</div>

<br>

Skyro Biller is a desktop billing program built for a UAV parts business in India. Pick a customer, search for parts, and the invoice fills itself in: HSN codes, GST rates, CGST/SGST or IGST by place of supply, due dates, and the next consecutive invoice number. Then print it, save a PDF, or take the month's figures to your accountant as an Excel file.

It runs on one computer and keeps everything in a local database. No account, no internet needed.

> **Status:** version 1.0.0, local-only. Login, multi-computer sync and automatic updates are planned for a later online phase. See [Roadmap](#roadmap) and [Before real billing](#before-real-billing).

## Highlights

|  |  |
| --- | --- |
| **Product and customer memory** | Search as you type, in any word order. One pick fills the whole line or the whole bill-to. |
| **Indian GST, done for you** | CGST + SGST within your state, IGST outside it. HSN summary, round-off, amount in words. |
| **Consecutive invoice numbers** | `SKY/2026-27/0001`, restarting each financial year. Issued invoices are locked by the database. |
| **Drafts that never get lost** | Autosave, park a bill for a waiting customer, resume later. Closing the window saves first. |
| **Credit and debit notes** | The only way to change an issued invoice. Each has its own number series; part payments and overdue marking included. |
| **Audit log and backups** | Every create, change and delete is recorded by the database. Daily automatic backup, restore with a preview. |
| **13 invoice templates** | Accent colour, three text sizes, logo, signature, UPI scan-to-pay QR, Original / Duplicate / Triplicate copies. |
| **GST filing** | GSTR-1 sheets (B2B, B2C Large and Small, HSN, notes) plus a GSTR-1 JSON file for the GST offline tool. One click exports every report as an Excel workbook. |
| **Command palette** | Ctrl+K jumps to any screen or action. |
| **First-run tutorial** | A guided tour of every screen and menu starts on first launch. Replay it any time from Help > Start Tutorial. |
| **A proper Windows program** | Menu bar, keyboard shortcuts, light and dark theme, built-in help, installer. |

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/invoices.png" alt="Invoices list"><br><sub><b>Invoices.</b> View, save PDF, record payment, credit note, duplicate, cancel.</sub></td>
    <td width="50%"><img src="docs/screenshots/reports.png" alt="Invoice register report"><br><sub><b>Reports.</b> Spreadsheet-style tables with totals, month picker and Paid / Unpaid filter.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/dashboard-dark.png" alt="Dashboard in dark theme"><br><sub><b>Dark theme.</b> Light, Dark, or follow Windows.</sub></td>
    <td width="50%"><img src="docs/screenshots/settings.png" alt="Settings with invoice template preview"><br><sub><b>Settings.</b> Company profile, bank details and a live invoice preview.</sub></td>
  </tr>
</table>

Thirteen invoice layouts. All carry the same content, including state code, reverse charge, amount in words and E. & O.E.

## Install and update

Download `Skyro-Biller-Setup-<version>.exe` from the [Releases page](https://github.com/Sachin1724/Skyrobiller/releases) and run it. The installed app checks GitHub for a newer version a few seconds after it starts (and under Help > Check for Updates), downloads it, and asks you to restart. The `-portable.exe` does not update itself.

To publish an update: bump `version` in `package.json`, run `npm run build:win`, then create a GitHub release for the tag and upload the installer, its `.blockmap` and `latest.yml`.

## Build it yourself

There is no download page yet. Build the installer yourself:

```bash
git clone https://github.com/Sachin1724/Skyrobiller.git
cd Skyrobiller
npm install
npm run build:win
```

`release/` then holds a setup program (`Skyro Biller Setup 1.0.0.exe`) and a portable version (`Skyro Biller 1.0.0.exe`). The installer is not code-signed, so Windows will warn about an unknown publisher.

## Develop

```bash
npm install
npm run dev     # app with hot reload
npm run check   # GST arithmetic and every database rule
npm run build   # type-check and production build
```

Needs Node.js on Windows (developed with v24).

## How it works

```
Windows app (Electron)
├── React + TypeScript + Tailwind   screens, forms, search, invoice editor
├── Main process                    menu bar, printing, PDF, backup, window state
└── SQLite (sql.js)                 products, customers, drafts, invoices, payments, credit notes
```

- **One database file** in the user's app data folder. Each save is written to a temporary file and swapped in, so a crash cannot leave it half-written.
- **Business rules live in the database**, not only on screen: issued invoices and credit notes cannot be edited or deleted, payments cannot exceed what is owed, credit cannot exceed the invoice, and issuing the same draft twice fails instead of duplicating.
- **PDF and print** use Electron's Chromium: one HTML body, thirteen CSS looks.

### Project layout

| Path | What is there |
| --- | --- |
| `electron/main/` | Window, menu bar, database, schema, printing |
| `src/features/` | One folder per screen: invoices, quotations, payments, products, customers, reports, settings, help |
| `src/lib/` | GST engine, database access, PDF templates, CSV |
| `scripts/` | Automated checks run by `npm run check` |
| `docs/` | Implementation plan, build report, capabilities report |

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| `Ctrl+N` / `Ctrl+Shift+N` | New invoice / new quotation |
| `Ctrl+S` | Save the open draft now |
| `Ctrl+Shift+S` / `Ctrl+P` | Save as PDF / print |
| `Ctrl+F` | Jump to the search box |
| `Ctrl+1` to `Ctrl+8` | Switch screen |
| `Ctrl+Shift+P` | Parked invoices |
| `F1` | Help |

## Before real billing

- **Set your real company profile** in Settings. The app ships with placeholder details, and an issued invoice keeps whatever was saved at that moment.
- **Have an accountant check the GST output.** The GSTR-1 sheets and JSON follow the offline tool's layout but have not been uploaded to the GST portal. Aggregate turnover (`gt`) is written as 0; enter it in the tool.
- **Several computers need the cloud setup above.** Without it each computer starts its own invoice number series, so use one computer only.
- **Check where backups go.** A copy is saved daily in the app data folder; point it at a USB drive or synced folder in Settings > Backup.

## Cloud billing (several computers, one number series)

The app talks only to the Skyrostore backend (`/biller/*`). It holds no database address and no key; nothing is configured at build time.

1. In the Skyrostore admin, open Billing terminals and create a terminal for the counter. It shows a one-time setup code starting `SKY2-`.
2. On that computer open Settings > Cloud Billing and paste the code. The computer is approved at once and the code is spent. The login the backend returns is kept encrypted by Windows, and the app screens never see it.
3. The backend numbers every invoice, so counters cannot clash (`SKY/2026-27/0001`). Changes from other counters arrive within about 10 seconds.
4. If the backend cannot be reached, billing carries on under the counter's own series (`S03/2026-27/0001`: kind letter S, C, D, L or P plus the terminal number). Those bills upload by themselves when it answers; Settings and the sidebar show how many are waiting.
5. If the owner resets or removes a terminal in the admin, its login stops working and the setup-code form comes back. Bills made on the computer stay.
6. The online store link (orders, catalogue, website stock) uses the same login, so there is nothing to enter under Settings > Online Store.

## Roadmap

- [x] Desktop foundation, product and customer memory
- [x] Invoice and quotation editor, GST engine, drafts, PDF and print
- [x] Local invoice numbering, payments, credit notes, reports, Excel export
- [x] Windows menu bar, themes, customisation, help, installer
- [ ] Login, roles and device approval
- [ ] Cloud database, multi-computer sync, atomic cloud numbering
- [ ] Google Sheets reporting
- [ ] Automatic updates and a code-signed installer

Details are in the [implementation plan](docs/plans/2026-11-14-skyro-biller-implementation-plan.md) and the [build report](docs/BUILD_REPORT.md).

## Credits

Invoice layouts, quotation lifecycle and credit notes draw on the ideas of [Invoify](https://github.com/al1abb/invoify), [SolidInvoice](https://github.com/SolidInvoice/SolidInvoice) and [InvoicePlane](https://github.com/InvoicePlane/InvoicePlane), all MIT-licensed.
