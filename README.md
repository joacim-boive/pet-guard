<p align="center">
  <img src="docs/images/pet-guard.svg" width="82" height="82" alt="">
</p>
<h1 align="center">Pet Guard for Mac</h1>
<p align="center"><strong>Version 1.1.0</strong> · <a href="CHANGELOG.md">Changelog</a></p>
<p align="center">
  <strong>Know who jumped on the kitchen counter, when it happened, and whether they stayed.</strong>
</p>
<p align="center">
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#try-it-with-your-hand">Hand test</a> &nbsp;·&nbsp;
  <a href="#see-who-visited">Alert photos</a> &nbsp;·&nbsp;
  <a href="docs/notifications.md">Push notifications</a> &nbsp;·&nbsp;
  <a href="docs/guide.md">Field guide</a> &nbsp;·&nbsp;
  <a href="LICENSE">MIT license</a>
</p>

![Pet Guard showing a ginger cat on a kitchen island, the four-point detection zone, a visit photo and a timestamped sequence of speaker events](docs/images/dashboard.jpg)

Pet Guard watches a part of your kitchen through an **Arlo Pro 5**. Draw the worktop once. When Apple Vision sees a cat inside that outline twice in a row, your Mac saves the triggering frame and asks the camera to play a sound.

While armed, the Pro 5 stream uses a small motion check on the Mac. A change sends the same frame to Apple Vision. Checks continue at full speed while the subject stays visible, even when it stops moving. **0 fps** on a quiet counter means Vision is idle. The camera stays connected and the preview keeps updating.

While the cat stays on the worktop, the camera alternates **one hiss** and **three barks** every four seconds. The chirp option repeats every eight seconds up to the tested level.

> The screenshots show the real dashboard running against a generated kitchen scene and a simulated speaker. The times are examples. No household footage is included.

## What you need

| Component | Setup |
| --- | --- |
| Camera | Arlo Pro 5 on continuous power, with its speaker enabled. The tested model is VMC4060B. |
| Mac | Apple silicon, signed in, awake and online while monitoring. The browser tab can close. |
| Software | Google Chrome, Xcode Command Line Tools, Homebrew, FFmpeg, Python 3 and Node.js 22 or later with npm. |
| Account | Arlo credentials and access to your verification code. The installer sets up a dedicated local [Scrypted](https://github.com/koush/scrypted) service and its [Arlo plugin](https://github.com/scryptedapp/arlo). |

The Pro 5 uses one WebRTC call for video and speaker playback. Other cameras, including the Pro 2, have an **unverified** RTSP and intercom fallback. Check the speaker on your own hardware before arming. No Home Assistant or Scrypted NVR setup is required.

## Quick start

### 1. Install on the Mac

Open Terminal. If you need the Apple developer tools, run `xcode-select --install` and finish the installer first. With [Homebrew](https://brew.sh/) installed, run the commands for any missing prerequisites.

```sh
brew install node python ffmpeg
brew install --cask google-chrome
```

Clone the project and run the installer as your regular macOS user.

```sh
git clone https://github.com/joacim-boive/pet-guard.git
cd pet-guard
./scripts/install.sh
```

The installer uses `/opt/homebrew/bin/ffmpeg` and ports `9716`, `10081`, `10443` and `11080`. It installs two per-user services that start at login. If another Scrypted server already uses these ports, read the [setup notes](docs/guide.md#installation) before continuing.

### 2. Connect Arlo

```sh
open "$HOME/Applications/Pet Guard/Connect Arlo.command"
```

1. Press **Return** to copy the generated local password and open Scrypted.
2. Sign in as **`petguard`** and paste the password. Copy something else afterwards to replace it on the clipboard.
3. Open **Arlo Camera Plugin**. Enter your Arlo credentials there, choose manual verification and supply the email or SMS code. Wait for your camera to appear.
4. Close any other live viewer for this camera and launch the dashboard.

```sh
open "$HOME/Applications/Pet Guard/Open Pet Guard.command"
```

To reopen the dashboard later, press **⌘⇧G** in Finder, enter `~/Applications/Pet Guard/` and double-click **Open Pet Guard.command**. The launcher signs you in locally. After a dashboard update, press **⌘R** to refresh an open tab.

The paired Mac alerts app also has an **Open dashboard** link. The installer registers a local helper for `petguard://dashboard`. For an existing installation, run `scripts/dashboard-link.sh` once. The helper opens the same local launcher. Your dashboard key stays on the Mac.

For optional home Wi-Fi access, run `scripts/install-lan.sh` on a Mac with a private IPv4 address and a /24 home subnet. This installs a separate local HTTPS gateway on port 9717. Reserve the Mac’s address on your router. Rerun the script after an address change or when the 180-day certificate expires. The Mac dashboard itself remains on loopback.

On the paired iPhone, choose **Set up home dashboard**, enter the Mac’s local hostname (for example `studio.local`), save and tap **Open dashboard**. Check the self-signed certificate fingerprint against the installer output before trusting it. The signed link works for two minutes. In Safari, use Share → Add to Home Screen to install Pet Guard. The dashboard loads its public icon from the Pet Guard Alerts site. If Dashboard asks for a code, open **Dashboard sign-in code** in the paired Alerts app and tap the digits to copy them. Paste the code into Dashboard. A secure, HTTP-only cookie remembers sign-in for 30 days. The dashboard needs a live connection to the Mac and does not cache camera footage for offline use. Treat links as private. Removing the device under Notifications revokes access. All paired devices on the subnet can access full camera controls. Never forward either port to the internet.

### The Usual Suspects

Open **The Usual Suspects → Review next photo** or choose a saved cat photo under **Photos**. Select a name, **Unknown** or **Not a cat**. Reopen any photo to correct or clear its label. Hand tests are excluded. The Hall of Shame ranks cats by confirmed visits in saved photos. Deleting a photo removes its contribution. Clearing the activity log leaves labels intact.

To customise the four profiles, put a JSON array of objects with unique IDs `cat1` through `cat4`, a `name` and a `description` in `~/Library/Application Support/Pet Guard/cats.json` before starting the monitor. Keep IDs stable when renaming cats.

Visit duration measures the first to last positive detection and excludes the five seconds spent checking for departure. Interrupted or older visits may have no duration. The longest gap is between saved, labelled visits. Sound counts record queued cues and cannot establish why a cat left.

**Keep the Mac awake, online and signed in.** Scrypted connects to Arlo, and Pet Guard watches the video for cats and hands. Both services start at login and macOS restarts them if they exit. You can close both browser tabs and let the display sleep.

### 3. Mark the worktop

Select your camera and choose **Preview camera**. In the silent preview, click **Draw outline**, then select four corners in order around the surface. Keep chairs, the floor and nearby counters outside. Choose **Save outline**.

The dot at the bottom of a detection box is the point Pet Guard checks. A green box means that point is inside the zone and the detection meets the confidence threshold.

<details>
<summary><strong>See the four-corner editor</strong></summary>

![Silent preview with four orange handles tracing the selected part of the worktop and the Save outline control](docs/images/outline.jpg)

</details>

### 4. Check the speaker, then arm

![The camera selector, saved bench outline and speaker check with both sounds tested](docs/images/setup.jpg)

Keep pets away from the speaker for the test. Start with a low chirp and check the volume in Arlo Secure. For **Cat hiss → 3 barks**, test both sounds. For **Chirps**, test the maximum level you intend to use.

Once you hear the expected sound from the correct camera, select **Arm Pet Guard**. Look for **Armed** and a moving clock in the camera view. Use **Stop monitoring** to stop capture and disable automatic alerts, including after the next login.

> [!IMPORTANT]
> Keep the landing area clear. Avoid startling an animal near a hot hob, sharp objects or an unsafe drop. Stop if your pet shows distress. Pet Guard never uses the camera siren.

## Try it with your hand

You can check the entire path from detection to sound without putting a cat on the counter. In the Pro 5 animal-sound profile, choose **Test with hand** during preview or **Enable hand debugging** while armed.

For quieter testing, choose **Enable hand debugging** while armed, then turn on **Soft hand tones** under the live view. The switch is visible only while hand debugging is enabled. A hand triggers the level 2 double tone, with the same tone again after four seconds if you keep your hand in place. Cat alerts still use the hiss and three barks. The switch is saved on this Mac.

With **Soft hand tones** off, hand tests use the animal sounds.

While armed, hold a flat, spread hand in the outline for 12 seconds to test the repeating sequence. A hiss and three barks alternate every four seconds, or you hear a quiet double tone each time with soft tones enabled. Lift your hand to stop repeats. Wait for **Hand trigger ready** before starting again. Real cats take priority.

Open a cat or armed hand alert in Pet Guard Alerts and choose **Watch video** beneath the photo. The paired dashboard opens the matching recording and waits if it is still processing. On a phone, set up the home dashboard and connect to the home network. Videos stay on the Mac. Sample notifications and disarmed previews are photo only.

Each confirmed hand placement sends one hand notification and saves a photo, a test summary and a local recording with camera audio when available. Choose **Photos → Review hand test → Watch visit** after the 30-second recording finishes. Hand tests do not affect cat counts, profiles, cooldowns or return times. The disarmed preview remains a short two-stage speaker test without video recording.

| Try this | What you should see or hear |
| --- | --- |
| Hold a fist over the counter or keep your fingers together. | No hand alert or new hand photo. |
| Rest your hand palm down inside the outline, all five fingers spread. Keep your wrist and fingertips in view. | A green hand box, a confirmed trigger, a timestamped photo and a hiss. |
| Withdraw after the hiss. | The pending barks are cancelled. |
| In repeat mode, lift your hand until **Hand trigger ready** appears, then place it back for 6–8 seconds. | A new photo and hiss, followed by three barks if your hand remains visible. |

One camera estimates the pose from the hand landmarks and the worktop outline. A hand hovering very close to the worktop can look the same as a hand resting on it.

**End hand debugging** stops hand triggers and hides the sound switch without changing your sound preference. Look for **Hand debugging off · Cat alerts armed** beneath the controls. Hand debugging stays on across reconnects and logins until you switch it off.

## Push notifications

[Set up Pet Guard Alerts](docs/notifications.md) to receive confirmed cat and hand alerts on a Mac and iPhone. Install the app from Safari, then choose **Notifications → Pair a device** in the Mac dashboard. Use a new code for each device. Tap one alert to mark it read, or choose **Mark all as read** to clear that device’s badge.

Tap a new cat or hand notification to open the exact frame that triggered it. Choose **View photo** to reopen a read alert. Each photo is available in the app for 48 hours. The Mac encrypts a copy before sending it to private Vercel storage and delivers its key to paired devices over Web Push. The dashboard, camera controls and original photos stay on the Mac.

## See who visited

![A saved alert photo with a detection outline around the cat, a local timestamp, and controls to hide the outline, delete or save the photo](docs/images/alert.jpg)

**Activity** records sightings, confirmed visits, speaker requests, cancellations, camera interruptions and dashboard actions. Filter by cats, hands, sounds, actions or system events. Pause the list while you inspect it, or export the log as JSON.

**Photos** keeps one original JPEG per cat or hand alert. Open a thumbnail to see the full frame and local time. Hide the outline to inspect markings, save a copy or delete that photo. The viewer helps you identify individual cats by sight.

| Data | Retention |
| --- | --- |
| Activity log | Rolling **48 hours**. Clearing it leaves the photos intact. |
| Alert photos | **Until you delete them**. Follow-up barks never add a duplicate. |
| Push photo access | **48 hours** for paired devices. Opening the photo requires an internet connection. |
| Live video | Pet Guard processes frames in memory. Arlo's own recording settings still apply. |

Video travels through Arlo Cloud. Detection runs on your Mac, and the dashboard listens on loopback. Photos may include people in view. Keep the launcher URL and the contents of `~/Library/Application Support/Pet Guard/` private.

## How it works

The monitor checks the newest frame available. Two consecutive detections at **60% confidence** or higher confirm a visit. Five seconds of observed absence reset the worktop. New visit sound sequences start at least 30 seconds apart. Push notifications follow confirmed visits, including visits during the sound cooldown.

An absence or video gap longer than 900 ms cancels a pending escalation. The dashboard's hiss timing starts with the first matching frame received by the Mac and ends when browser audio is queued. Camera transport and physical speaker latency are outside that measurement.

[Detection rules and troubleshooting](docs/guide.md#detection-and-sound) · [Updating and stopping services](docs/guide.md#maintenance) · [Tests without a camera](docs/guide.md#testing)

## License

[MIT](LICENSE) © 2026 Joacim Boive. Pet Guard is an independent project. Arlo, Apple and Scrypted are separate projects or products with their own terms.

### Review a cat visit

Open a new cat photo and choose **Watch visit**. While armed, Pet Guard buffers up to five seconds locally and saves about 30 more seconds at 4 fps per confirmed visit, including cooldown visits. A stop or disconnect can shorten a clip. The integrated Arlo call includes incoming camera audio when available. RTSP fallback clips are silent. No Mac microphone is used. Recordings may capture private conversations. Clips stay beside the photo on this Mac until you delete the photo. They are never sent with notifications.

An ordinary departure lets the initial hiss finish. A missed detection pauses follow-ups for up to 900 ms. Only a fresh positive frame can start a follow-up. Stops and outages can interrupt playback. Sent means the Mac completed playback, without proof of audible output. The summary shows the interval between first and last sightings, including possible gaps. A later confirmed visit may be a different cat.

### Stream recovery and outage notifications

Open **Camera diagnostics** for the most recent WebRTC packet, decoded frame and delivered frame ages, detector timing, late results, jitter, packet loss and retry status. WebRTC samples refresh once per second. An incoming video gap can originate at the camera or in transport. Detector timing reflects the latest completed analysis. Quiet scenes can show zero analyses per second while video is live.

The integrated camera call is refreshed after 29 minutes at the next quiet opportunity. A single camera session is closed before the replacement is opened, so there is a short gap. Cat visits, recording, tests and motion comparisons defer this refresh. Retries wait 8–20 seconds for a busy camera and 2–15 seconds for other interruptions. Quiet checks are spaced at least 110 ms apart. Motion bursts and active tracking use the native frame cadence. The monitor can skip redundant JPEG conversions while the detector is busy.

[Pet Guard Alerts checks for updates automatically](docs/notifications.md#automatic-updates). A running, armed monitor requests one **Monitoring unavailable** notification after five continuous minutes without fresh video, including time spent reconnecting. Any fresh video before that deadline restarts the timer. The warning contains no photo. After a warning, ten seconds of healthy video reset the alert. Stop monitoring to disarm it. Delivery requires a working Mac, push connection and notifications enabled on the receiving device. The monitor cannot report its own power loss or a complete network outage while offline.
