# Pet Guard Alerts

Get a push for each confirmed cat visit while armed, and each confirmed hand trigger while testing. A movement signal, a single detection frame or a follow-up sound does not send another push. A new cat visit can produce a notification during the speaker cooldown.

The Mac must be awake, signed in and online to run the monitor. The app can be closed on either device. Each installation keeps its own inbox and badge. Tap an alert to mark it read or choose **Mark all as read**. Opening the inbox leaves the remaining alerts unread. Entries older than 48 hours are removed at the next inbox update or push. Camera photos stay on the Mac until you delete them.

## Automatic updates

Look next to **Pet Guard** for the Alerts version installed on this device. Each upgrade adds a dated **Updated to v…** entry to the 48-hour inbox. **In the background** means no Alerts window was visible when the update took effect. **While the app was open** means an Alerts window was visible. These entries are already read and never trigger a banner or increase the badge. A first installation or a check that finds no update adds no entry.

Pet Guard Alerts checks for updates after handling a push, even when the app is closed. The current notification uses the installed version. New code takes effect after the download succeeds. The app also checks when it resumes, when it comes back online in the foreground and every 30 minutes while visible. An open photo or settings form can defer a reload.

The phone decides when background work can run. Pet Guard sends no extra notifications for updates. To pick up this feature immediately on an older installation, open the installed app once while online. Your pairing and inbox stay in place.

## Open an alert photo

Tap the notification or choose **View photo** on a cat or hand alert. Pet Guard opens the frame that confirmed that event, with its local date and time. The notification banner contains text only. **Done** returns to the inbox. You can reopen read alerts for 48 hours. Earlier text alerts have no photo.

The Mac uploads the encrypted frame and sends the notification in parallel. If the photo is still uploading, Pet Guard retries automatically. If you lose your connection, reopen the alert or tap **Try again**. Use **Photos** on the Mac for older originals. A manual deletion there also requests removal of the remote copy. A failed removal is logged, and access still expires on schedule. Removing a device stops future deliveries. It cannot revoke an already delivered key before the photo is removed or expires.

## Pair an installation

If the Mac dashboard already shows **Notifications**, start here. Otherwise set up the optional service below first.

1. In **Kitchen bench → Notifications**, open the HTTPS link. Use that same address on your phone. The dashboard address on 127.0.0.1 is private to the Mac.
2. Install before pairing. On a Mac with macOS Sonoma or newer, use Safari’s [File → Add to Dock](https://support.apple.com/en-gb/104996). On an iPhone with iOS 16.4 or newer, use Safari’s [Share → Add to Home Screen](https://webkit.org/blog/13878/). Leave **Open as Web App** on if offered. Launch Pet Guard from the new icon.
3. Choose **Pair a device** in the Mac dashboard. Enter the one-time code in the installed app within ten minutes. Select **Check code**, then **Allow notifications** and accept the system prompt. Keep the code private.
4. Once the device appears in the dashboard, choose **Send test** next to its name. Check the unread count and tap the alert to open the sample cat picture. This generated image comes from the documentation. The test leaves the camera and speaker alone. Repeat with a new code for every other installation.

If the inbox updates without a badge, check the device's notification settings for Pet Guard and allow [badges](https://webkit.org/blog/14112/badging-for-home-screen-web-apps/). Check Focus settings for missing banners. A push accepted by the provider may arrive later or expire after an hour if a device is offline. Failed pushes do not interrupt local detection or sound playback.

Use **Remove** on the Mac to stop sending to a lost or replaced device. Use **Settings → Turn off notifications on this device** in the app to unsubscribe at the browser too. Pair again if you reinstall or clear site data.

## Host your own optional service

Use a separate Vercel project for one monitor. You need a signed-in Vercel CLI, production access, and a private Blob store. Vercel usage may incur charges. Check your team and region first. The examples below use Stockholm.

From the repo root, after installing the Mac monitor, run the following. Choose a new project for the **alerts** directory, the **Other** preset, and the default root. Use your own project name and confirm the owner, project ID and production domain.

```sh
npm ci --prefix push --ignore-scripts
cd alerts
npm ci --ignore-scripts
vercel link
vercel project inspect --non-interactive
vercel blob create-store pet-guard-pairing --access private --region arn1 --environment production --yes
cd ..
```

Replace the example origin and project ID below with the verified permanent HTTPS origin and ID for that project. Use no trailing slash. The setup command creates a private local sender configuration, verifies the linked project ID and passes the pairing secret to Vercel as a sensitive production variable. Run it once per monitor. Keep the same origin and keys for future deployments.

```sh
node scripts/configure-alerts.mjs https://YOUR-PROJECT.vercel.app prj_YOUR_PROJECT_ID
(cd alerts && vercel deploy --prod)
scripts/deploy.sh
```

Reload the Mac dashboard. Only the contents of **alerts/** belong on Vercel. Never upload the monitor directory, launcher credentials, local environment files or application support folder. For each Alerts app release, increment `version` in `alerts/public/sw.js`, then deploy again from **alerts/**. The installed version, offline cache and update history use this number independently of the Mac monitor version.

### Data flow

- The public site serves installation files, a pairing endpoint and an encrypted photo endpoint. It has no route to camera feeds, controls, the gallery or the activity log.
- The private Blob store holds one pending pairing record, including a code digest, the public application key and, after pairing, a browser subscription. The Mac polls only during pairing. It requests removal when it collects or cancels the subscription. Codes expire in ten minutes. A one-day storage expiry covers interrupted cleanup.
- The Mac stores sender keys and subscriptions in `~/Library/Application Support/Pet Guard/push.json`. Treat that file as a secret. The Mac sends encrypted Web Push payloads with the event type, time and random ID directly to device push services. Notifications can be visible on a locked screen.
- For each new alert with paired devices the Mac encrypts the JPEG with a fresh AES-GCM key. The encrypted push carries the key and a signed read permission. The app sends only the event ID, expiration and signature to retrieve the encrypted bytes, then decrypts on the device. Private photo responses bypass the offline cache. The endpoint enforces the 48-hour deadline independently of [Vercel Blob's asynchronous storage cleanup](https://vercel.com/docs/vercel-blob/using-blob-sdk).
- Each device stores its inbox in IndexedDB. Reading an alert on one device leaves the count on other installations unchanged.

### Isolated checks

With the two dependency installs above complete, run `npm run replay` once to prepare the local browser tools, then `npm run test:alerts`. Tests use simulated recipients, an in-memory pairing store and Chrome’s service worker push test interface. They never need your production secret or a live camera.
