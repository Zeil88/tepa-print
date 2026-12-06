# TePa-Print System — Storefront, Separate QR Portal & Shop PC Operator Console

**TePa-Print** is a contactless First-In, First-Out (FIFO) campus print queue and direct file staging web application built for **Alkim Printing Services** (Lapasan, Cagayan de Oro — near USTP).

---

## Architecture (3 Separate Connected Pages)

1. **`index.html` — Public Storefront Only (Homepage)**
   - Shows only the public Digital Silk storefront: Hero section (`tepa-hero-3d.jpg`), 4-column feature overview, interactive 5-step process stepper, Partner Print Shops (`Alkim Printing Services` + `+ Add Your Print Shop`), Rates/Calculator/Order modal (with Rush `+₱10` toggle and Gmail/Messenger/Upload selector), and Live Google Maps & Campus Telemetry.
   - Clean navigation linking to the separate **QR Ticket Portal** (`qr.html`) and **Shop Owner Login** (`shop.html`). No public Shop PC queue or TV view is exposed on the storefront.

2. **`qr.html` — Separate Customer QR Scan & Ticket Portal**
   - Mobile-first page students land on when scanning the counter QR standee.
   - Includes all 3 file delivery options:
     - **Sent through Gmail** (with 1-click copy for `alkimprinting.ustp@gmail.com` + sender email/subject field)
     - **Messenger / FB** (Facebook/Messenger account name matching)
     - **Upload File Here** (real file picker + drag-and-drop that syncs directly to the Shop PC Dashboard)
   - Issues an official digital perforated FIFO ticket (`#001`, `#002`, ...) with live turn updates when the Shop PC calls the ticket.

3. **`shop.html` — Login-Protected Shop PC Operator Dashboard (TV Removed + PC Pop-Out Alerts)**
   - **Owner Login Gate**: Protected by username & password (`admin` / `alkim2026` by default; editable inside ⚙️ Settings).
   - **3-Layer Incoming Order PC Pop-Out Alert System** (works even with many browser tabs or desktop apps open):
     1. **Native PC Desktop Pop-Out Notifications** (`Notification` API with `requireInteraction: true` — pops out on Windows desktop over any tab/app and focuses Shop PC on click).
     2. **Always-on-Top Floating Mini Pop-Out Monitor** (`📌 Float Mini Monitor` using Chrome/Edge Document Picture-in-Picture API with popup fallback).
     3. **Audible Chime + Flashing Tab Title + Animated In-Page Incoming Order Pop-Out Cards**.
   - **Synced File Viewer / Downloader / Direct Printer**: Preview PDFs & images directly inside Shop PC, download Office docs, or trigger print in 1 click.
   - **Printable Counter QR Standee Modal**: Auto-generates a printable QR standee pointing to `qr.html` (using the PC's Wi-Fi LAN IP when running the local server).
   - **Automated Microsoft Excel (`.xlsx`) Audit Log**: Multi-sheet SheetJS export (*Transactions Log* + *Revenue Breakdown*).

---

## How to Run

### Option 1: Multi-Device LAN Server (Recommended — Zero Installs Needed on Windows)
Double-click **`start-tepa-server.bat`** (or run `powershell -ExecutionPolicy Bypass -File server.ps1` inside this folder).

- **Storefront:** `http://localhost:8080/index.html`
- **Customer QR Portal (phones on same Wi-Fi):** `http://<YOUR-PC-IP>:8080/qr.html`
- **Shop PC Login:** `http://localhost:8080/shop.html`

Files uploaded by customers on their phones are saved directly to `data/uploads/` and immediately sync to `shop.html` with a PC pop-out alert!

### Option 2: Direct Browser Open (Same-PC Testing)
You can also open `index.html`, `qr.html`, and `shop.html` directly in Chrome/Edge — `js/tepa-sync.js` automatically falls back to `localStorage` + `IndexedDB` + `BroadcastChannel`.

---

## Default Shop Owner Credentials
- **Username:** `admin`
- **Password:** `alkim2026`
- You can change these anytime using the **⚙️** icon in the Shop PC header.
