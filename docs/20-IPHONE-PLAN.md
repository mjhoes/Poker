# Perfect Draw on an iPhone (Phase 4)

Status: **built**. This replaces the original Phase 4 plan (a Capacitor shell submitted to the App Store).

## Goal

Perfect Draw only needs to be convenient on two iPhones, for personal use. It won't be listed in the App Store, and
there's no Xcode or Apple developer account. A web app added to the Home Screen does the job: it opens full screen
with its own icon, works offline, and keeps its data on the phone. It needs nothing installed beyond Safari, and every
deploy reaches both phones.

## What a native shell would add, and why it isn't needed

| Native feature | On the Home Screen |
| --- | --- |
| Camera | `<input type="file" accept="image/*">` already offers Take Photo, Photo Library and Files; HEIC is read. |
| Keychain for AI keys | Keys stay in this app's storage on the phone, as on a computer. |
| Haptics | Not available to web apps on iPhone; the app doesn't depend on them. |
| SQLite | IndexedDB (Dexie) works on iPhone; the app asks for persistent storage. |
| App Store / TestFlight | Not wanted. Without a developer account a self-built app would expire after 7 days. |

## What was built

1. **Home Screen app.** `index.html` adds `viewport-fit=cover` and the `apple-mobile-web-app-*` tags (capable, title
   "Perfect Draw", status bar "default" over the light header). The manifest and `apple-touch-icon.png` were already
   there.
2. **Safe areas.** The app shell, modals and toasts keep clear of the notch and home indicator with
   `env(safe-area-inset-*)`.
3. **No zoom on fields.** iPhone Safari zooms into any field under 16 px; on iOS only
   (`@supports (-webkit-touch-callout: none)`) fields are at least 16 px. Buttons and links use
   `touch-action: manipulation` so taps aren't delayed waiting for a double-tap.
4. **Saving files through the share sheet** (`services/save-file.ts`). Downloads are unreliable in a Home Screen app,
   so on a touch device that can share files:
   - **Strategy PDF:** "Make PDF" builds it, then "Save or share the PDF" opens the share sheet (Save to Files,
     AirDrop, Messages, Print…). The sheet needs a tap of its own because building the PDF takes seconds. A PDF belongs
     to the machine, chart and paper it was made for: changing any of them drops it, and drops a build still running,
     so what's shared always matches the choices on screen.
   - **Backup:** Export backup prepares the file and its toast offers "Save or share". It counts as exported (the
     "Last successful export" date and the 500-decision reminder) only once the share goes through, with the number of
     decisions the file holds. Closing the sheet or a failed share records nothing and keeps the toast to try again.
     Toasts with an action stay until dismissed.
   - On a computer both still download.
5. **Settings → "Use it like an app".** The steps to add Perfect Draw to the Home Screen (Safari → Share → Add to Home
   Screen), led by iPhone steps on an iPhone. Once opened from the Home Screen it says so. Both say that each phone
   keeps its own data, moved with Export backup / Import backup.

## Putting it on a phone

1. Deploy the app (Replit → Deploy, a static deployment) so it has an `https://` address.
2. On the iPhone, open that address in **Safari** (other browsers on iPhone can't add web apps on older iOS).
3. Tap **Share**, then **Add to Home Screen**, then **Add**.
4. Open Perfect Draw from its icon. To move data from another device: Settings → Export backup there, then Import
   backup here.

A new deploy downloads in the background. "Update now" then appears at the top of the app; tap it, or fully close the app
and open it again. Nothing reloads by itself, and a hand in play is kept.

## Notes

- Each install has its own data: Safari in a tab and the Home Screen app don't share storage, and neither do two
  phones. There's no sync (Phase 5).
- Data is kept on the phone. Safari may clear the storage of a website not used for weeks; a Home Screen app is not
  subject to that, but keep a backup anyway.
- Tested with Playwright in Chromium with an iPhone's screen size, touch and user agent and a stubbed share sheet
  (`e2e/iphone.spec.ts`). Safari itself isn't available to these tests, so check on a real iPhone after deploying.
