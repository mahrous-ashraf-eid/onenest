# OneNest mobile (Android + iOS), Capacitor wrapper

Same web app, one codebase. Local scaffold only: nothing is published and no store account is used.

## What works now
- `npm i && npm run sync` builds `www/` from `apps/web/public` and syncs it into the native projects.
- `npm run add:android` / `npm run add:ios` create the native projects (first time only).
- The app is also an installable PWA from the browser (Add to Home Screen), already real.

## What is NOT done (needs decisions)
1. **API address.** Inside the native app the page origin is not the API server. The app code calls `/api/...` on its own origin, so a build needs (a) a hosted HTTPS API and (b) a small change to read `window.ONENEST_API_BASE`, plus CORS and CSP `connect-src` for that host. Not added: it opens the API to a second origin and should be reviewed with the hosting decision.
2. **Building.** Android needs the Android SDK/Studio. iOS needs a Mac with Xcode. Neither exists on this server, so no APK/IPA was produced.
3. **Publishing.** Google Play ($25 once) and App Store ($99/year) cost money. Not done.
4. **Push notifications** need FCM (Android) and APNs (iOS) keys, added through the vault.
