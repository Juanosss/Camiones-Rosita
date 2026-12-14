# AGENTS.md — Camiones Rosita

## Project Overview
Single-page fleet management web app for "Camiones Rosita" (Chile). Manages drivers, trucks, flight tickets, 14×7 shift calendar, and document uploads (photos/PDFs). Deployed to GitHub Pages (live at https://juanosss.github.io/Camiones-Rosita/) and Firebase Hosting.

## Stack
- **Frontend**: Vanilla JS (ES modules via `<script type="module">`), single `app.js` + `pdf.js`
- **Backend**: Firebase Firestore (data) + Firebase Storage (files)
- **Auth**: PIN-based (field `1234`, admin `9999`); real Email/Password auth on branch `seguridad-auth`
- **PDF**: jsPDF (CDN)
- **Excel import**: SheetJS/xlsx (CDN)
- **Hosting**: GitHub Pages (legacy builder) + Firebase Hosting (optional)

## Key Files
| File | Purpose |
|------|---------|
| `index.html` | All views (login, field, admin), modals, document slots |
| `app.js` | All logic: data layer, upload/compression, toasts, flights/trucks/calendar |
| `pdf.js` | PDF generation (driver authorization, multi-page with images) |
| `styles.css` | Responsive CSS (≤900/640/480 px breakpoints) |
| `firestore.rules` | Firestore security rules (currently open: `allow read, write: if true`) |
| `storage.rules` | Storage rules (public read, write <25 MB under `drivers/`) |
| `firebase.json` | Hosting/Firestore/Storage config |
| `package.json` | Scripts for local dev and Firebase deploy |

## Developer Commands
```bash
# Local dev server (port 8080)
npm start

# Firebase CLI (uses npx, no global install needed)
npm run firebase:login     # login to Firebase
npm run firebase:use       # select/link project
npm run deploy             # deploy hosting + firestore rules to Firebase
```

## Firestore Collections
- `cr_drivers` — driver records (with `docs` URLs + `docsPdf` compressed copies for PDF)
- `cr_trucks` — trucks + maintenance history
- `cr_flights` — flight tickets (1,044 records, lazy-loaded)
- `cr_calendar` — shift calendar entries

## Critical Behaviors (avoid regressions)
1. **Lazy-load flights**: `flightsLoaded` flag + `loadFlightsIfNeeded()` — 1,044 docs only fetched when "Pasajes" tab opens
2. **LocalStorage cache (5 min)**: `getCache`/`setCache`/`invalidateCache` for drivers/trucks/flights — reduces Firestore reads from ~1,087 to ~43 on typical actions
3. **Storage-first uploads**: `uploadDocumentToStorage()` → Firebase Storage (up to 25 MB, no compression). Falls back to compressed base64 in Firestore if Storage unavailable
4. **PDF uses `docsPdf`**: compressed copies (950 px, 68% quality) stored in Firestore so images render in PDF (Storage URLs blocked by CORS)
5. **Field & admin share `#form-driver`**: admin opens it inside `#modal-driver-form`
6. **Toasts with undo**: every mutating action shows bottom-right toast with "Deshacer"
7. **Document slots (7)**: accept `image/*,application/pdf,.pdf,.doc,.docx,.xls,.xlsx,.heic,.heif,*/*`; preview shows image or file icon

## Deployment
- **GitHub Pages**: pushes to `main` trigger legacy builder (source: `main` / `/`). Check status: `gh api repos/Juanosss/Camiones-Rosita/pages/builds/latest`
- **Firebase Hosting**: `npm run deploy` (requires Blaze plan for Storage)

## Known Gotchas
- **Firestore 1 MB doc limit**: driver records with many large base64 images can hit it. Storage URLs avoid this.
- **Storage CORS**: images in Storage cannot be drawn into PDF canvas directly → `docsPdf` workaround
- **GitHub Pages build sometimes stalls**: re-trigger with `gh api -X POST repos/Juanosss/Camiones-Rosita/pages/builds`
- **No test suite**: verify manually via browser (see "Verification Steps" below)
- **Branch `seguridad-auth`** has Email/Password auth work (commit `ab96be9`), not merged

## Verification Steps (after changes)
1. `npm start` → open `http://127.0.0.1:8080`
2. Login admin (9999) → check Drivers, Trucks, Flights tabs load
3. Open a driver → upload photo/PDF → verify toast + preview + PDF includes image
4. Login field (1234) → add/edit driver → verify inline form placement
5. Admin → Pasajes tab → verify 1,044 records load on demand
6. Hard refresh (`Cmd+Shift+R`) → verify cache works (instant tab switches)

## Environment
- Firebase project: `camiones-rosita`
- Storage bucket: `camiones-rosita.firebasestorage.app` (Blaze required)
- GitHub repo: `Juanosss/Camiones-Rosita`
- Node: v26+ (for `npx firebase-tools`)