# Pet Guard changelog

## 1.1.0 — 2026-12-28

### Cat visits

- Review local video from up to five seconds before a confirmed visit through 30 seconds afterwards. Integrated Arlo calls include camera audio when available. Deleting a photo also deletes its clip.
- See when the cat was last detected, which sounds finished and when another cat visit occurred. Playback status cannot confirm what was audible in the room.
- Label saved visits by cat, correct misidentifications and review per-cat statistics.
- Alternate a hiss and three barks every four seconds while the cat remains in the zone. Chirps repeat every eight seconds up to the tested level. Brief detection gaps no longer cut off the initial hiss. Repeats require fresh evidence.

### Monitoring and alerts

- Reduce idle camera processing and skip redundant frame conversions when the detector falls behind.
- Show camera diagnostics, retry busy cameras automatically and renew quiet integrated sessions after 29 minutes. Renewal briefly interrupts video.
- Send one notification after a minute without live video while armed. Ten seconds of healthy video reset the warning.

### Dashboard

- Open the Mac dashboard from Alerts. Optionally install the HTTPS gateway for access over home Wi-Fi.
- Keep the mobile toolbar on one row and provide Home Screen artwork over HTTPS.
- Tap the eight-digit sign-in code to copy it. Opening the section leaves the clipboard unchanged.

### Upgrading

Run `scripts/deploy.sh` on an existing installation. For home Wi-Fi access, run `scripts/install-lan.sh` separately. Update your hosted Alerts app and reopen it on paired devices. Visit recordings stay on the Mac until deleted and may contain private conversations.

## 1.0.0 — 2026-12-27

- Established the versioned Mac release with Arlo monitoring, worktop detection, speaker checks, hand debugging, activity history and encrypted photo alerts.
