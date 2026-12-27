# OurPixo Faith City Gallery — V2 Revamp

A responsive React + Vite gallery backed directly by Google Drive. This revamp keeps the existing Drive API architecture while turning folder navigation into a shareable, mobile-first gallery experience.

## What changed

- Shareable deep links for every nested folder. The full folder trail is encoded in the URL and restored on refresh; browser Back/Forward works naturally.
- Gallery-aware photo sharing. Shared photo URLs open inside the gallery context instead of linking only to a raw Drive image.
- Redesigned Redeem/Faith City palette using Deep Twilight through Light Cyan.
- Mobile bottom navigation plus Search, Albums and More bottom sheets.
- First-visit spotlight tour with Next, Back, Skip and replay support.
- Rebuilt lightbox media stage to eliminate horizontal layout shift while a new image loads.
- Swipe navigation on touch devices and keyboard navigation on desktop.
- Animated album cards, masonry reveals, shimmer loading, glass surfaces and reduced-motion accessibility support.
- Multi-page Drive loading so albums can exceed the Drive API's 1,000-item page limit (guarded at 20 pages / 20,000 images per navigation).
- Longer edge/browser caching for thumbnails and full-image proxy responses.

## Environment

Copy `config/.env.example` values into your deployment environment. The existing serverless endpoints require `GOOGLE_CLIENT_EMAIL`, `GOOGLE_PRIVATE_KEY`, and `DRIVE_ROOT_FOLDER_ID`.

## Run

```bash
npm install
npm run dev
```

Production validation:

```bash
npm run build
```

## Deployment note

The Cloudflare Worker serves the built Vite assets and implements the `/api/drive/*` endpoints using the Google Drive REST API. The non-secret `DRIVE_ROOT_FOLDER_ID` and `GOOGLE_CLIENT_EMAIL` are set in `wrangler.jsonc`. Set `GOOGLE_PRIVATE_KEY` as a **Worker runtime Secret** in the Worker's runtime settings; never add it to `wrangler.jsonc`, build variables, or Git. Dashboard runtime secrets are managed separately from the Wrangler config, so a dashboard suggestion to sync settings does not mean secrets should be committed. Build-setting variables are only available during the build and are not passed to the running Worker. Then run `npm run build` followed by `npx wrangler deploy`. The folder deep links use query-state (`?path=...`) rather than server-side pathname routes, so they work without additional SPA rewrites.

The existing Vercel API handlers remain available for Vercel deployments. Cloudflare uses `worker.ts`; it does not run Vercel-style handlers from the `api/` directory.

## Local Google Drive authentication

If local development returns `ERR_OSSL_UNSUPPORTED` / `DECODER routines::unsupported`, the service-account private key is being read as an invalid PEM value. V2.1 accepts any of these configurations:

```env
GOOGLE_CLIENT_EMAIL=service-account@project.iam.gserviceaccount.com
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
DRIVE_ROOT_FOLDER_ID=...
```

Or set `GOOGLE_PRIVATE_KEY_BASE64` to the base64 value of the complete PEM file. You can also provide the complete service-account JSON through `GOOGLE_SERVICE_ACCOUNT_JSON`.

Do not manually remove the `BEGIN/END PRIVATE KEY` lines. If `.env.local` contains the key, restart the Vite/Vercel development server after changing it.

## V3 visual/search pass
- Editorial photographic home experience: image-led hero, stronger typography, layered archive card and restrained Faith City cyan accent.
- Dimensional collection cards inspired by V1: stacked sheets, folder geometry, elevation and spring interactions.
- Search is now a real unified current-view search: it filters both photo filenames and folder/album names, shows match counts, has Clear state, works from desktop and mobile bottom sheet, and supports Cmd/Ctrl+K.
- Existing deep-linked folders, Drive API, share links, stable lightbox, dark/light mode, tour and mobile bottom navigation remain intact.

Search intentionally operates on the currently loaded Drive level rather than recursively downloading the entire archive. This keeps large Google Drive libraries responsive and predictable.
