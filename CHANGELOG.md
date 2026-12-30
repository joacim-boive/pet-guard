# Pet Guard changelog

## Unreleased

- The activity trash button clears only the entries under the selected filter.
- Run the camera call in Playwright’s own headless browser, so Google Chrome opens a window normally while Pet Guard is running.
- Remember each camera's outline, alert sound and speaker tests across restarts and camera switches.
- Pet Guard Alerts checks for updates after notifications, even when the app is closed, and while the inbox is open.
- Show the installed Alerts version and record each upgrade as a silent, already-read inbox entry.
- Wait for five continuous minutes without fresh video before sending “Monitoring unavailable”. Camera retries continue as before.

## 1.2.0 — 2026-12-28

### Hand debugging

- Test the full alert sequence with a flat hand in the zone. While monitoring is armed, a hiss and three barks alternate every four seconds until you lift your hand or change pose. Soft tones remain available.
- Review hand tests with their own clips, sound history and timing. Hand tests stay separate from cat visits and statistics.
- Pause hand alerts during video gaps. After a stall or reconnect, two fresh matching frames resume the same sequence without a second notification.

### Camera audio

- Keep incoming camera audio active during recording. Clips use the remote camera track and exclude the Mac microphone and outgoing cue feed.
- Identify recordings that received only silence and save them as video only. Existing recordings are unchanged.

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
