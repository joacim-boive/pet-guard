# Pet Guard field guide

[Back to the setup guide](../README.md) · [Troubleshooting](#troubleshooting) · [Maintenance](#maintenance) · [Testing](#testing)

## Installation

The installer targets a logged-in Apple silicon Mac. Run it from a normal Terminal window on that Mac. A laptop needs to stay awake while you want alerts.

- The installer checks for FFmpeg at `/opt/homebrew/bin/ffmpeg` and checks four local ports before changing anything. It uses npm to install the pinned runtime dependencies, including a private Node binary, and Swift to compile the Vision detector.
- Scrypted starts as `local.petguard.scrypted`. The bootstrap script creates its local `petguard` user and installs the Arlo plugin. Its management console uses port 11080. Scrypted also uses ports 10443 and 10081.
- `local.petguard.monitor` runs the detector and serves the local dashboard on port 9716. Open it through **Open Pet Guard.command** so the browser receives its private key.
- Both launchers are copied into `~/Applications/Pet Guard/`. The source checkout can stay in a separate folder.
- If the port check reports a conflict, inspect it with `lsof -nP -iTCP:11080 -sTCP:LISTEN`, substituting the reported port. The installer expects its own Scrypted instance. A second Mac with free ports is an option if another installation is already in use.

During dependency installation, npm may print a deprecation warning about `glob@10.5.0` in the Scrypted server's build dependencies. Check the final exit status of the installation. The confirmation message is **Pet Guard is running**.

## Detection and sound

| Stage | Behaviour |
| --- | --- |
| Video | The Pro 5 opens a combined WebRTC call through Scrypted and Playwright’s headless browser, which is separate from your Google Chrome. Other cameras use the FFmpeg fallback at four frames per second. Old frames are dropped when the detector falls behind. |
| Motion | While armed on the Pro 5, the Mac compares 128 × 72 samples. Motion starts a 1.2-second burst of full checks on the first changed frame. Any detected subject keeps those checks running through confirmation and release. A quiet scene shows **0 fps** after startup. Fresh video keeps the connection alive and supplies the dashboard preview without sending periodic frames to Vision. Movement too subtle to pass the motion check can be missed. |
| Detection | Apple Vision checks the full image for cats. A detection counts when its bottom centre lies inside a convex four-corner outline and confidence is at least 0.60. |
| Entry | Two consecutive qualifying frames confirm a visit. If a cat is already present while you arm the preview, it may need to leave and return. |
| Animal sounds | A hiss plays at entry. The first qualifying frame at least four seconds later requests three barks. The hiss and three barks keep alternating every four seconds while the cat remains. |
| Chirps | Levels 1–5 repeat a double chirp every eight seconds. At 6 or 7, the sequence starts at 5 and advances at eight-second intervals while the cat remains visible. Chirps continue at the tested ceiling. |
| Exit | An absence or video gap above 900 ms pauses repeats until two fresh qualifying frames. Five seconds of observed absence clear the visit. An outage alone cannot confirm that a cat left. |
| Speaker | The Pro 5 preloads the sounds and uses the existing call for playback. No microphone input or siren is requested. The activity log records software playback status. Listen to the physical speaker during setup. |

### Compare motion timing

On an armed Pro 5 with a Scrypted motion sensor, open **Settings → Camera → Compare motion for 15 minutes**. The camera stream and regular alerts keep running. This trial only listens to notifications and the existing motion check. It never requests an extra video stream or plays a sound.

Wait for **Ready for movement**, then walk past the counter once. Let the Arlo signal clear and the preview return to idle before repeating. The readout compares the arrival of Arlo's motion notification with the first changed video frame delivered to the Mac for analysis. **Activity → System** records both timestamps, the difference and any signals without a match within five seconds. Repeated bursts during the same movement are logged separately and excluded from the totals.

The trial ends automatically after 15 minutes or if video is interrupted. You can also use **Stop comparison**. Results are part of the 48-hour activity log. This measures timing on an open stream. Opening a new stream in response to a notification would add a separate delay.

### Hand tests

**Test with hand** allows a single attempt within two minutes. **Repeat for 15 minutes** allows multiple attempts during preview. A preview stream interruption ends these tests.

With animal sounds armed, **Enable hand debugging** checks for hands and cats in the same frames. It stays on after reconnects and restarts. Cat visits take priority.

Rest your hand palm down with all five fingers spread. Keep the wrist, palm and fingertips inside the outline. The dot on the hand marks the palm. Pet Guard checks finger extension, gaps, palm proportions and position in two consecutive frames. A single view can only estimate contact with the worktop. Look at the live hint if the pose is rejected.

Switch on **Soft hand tones** below the camera to use a quiet level 2 double tone for each stage of a hand test. Switch it off for the hiss and three barks. The switch appears only while hand debugging is enabled and locks during a hand sound sequence. Your sound preference survives restarts and stays saved when you end hand debugging. It leaves cat alerts and the explicit speaker checks unchanged. Quiet tests do not count towards testing the animal clips before arming.

Two matching frames start the first sound. Keep the hand still for the follow-up after four seconds. Armed hand debugging repeats both stages until you lift your hand and records a local clip and summary under Photos. The preview test ends after both stages. Short tracking losses pause the decision. After 500 ms without a matching pose the follow-up is cancelled, while an already queued first sound can finish. A fresh placement can trigger after 800 ms of clear video and speaker release. If video stalls or reconnects during an active armed hand test, keep your hand in place. Two new matching frames let the same sequence continue. If no test was active, allow two seconds clear after reconnecting. Wait for **Hand trigger ready**.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| The browser asks for a launcher | Run **Open Pet Guard.command** again. A plain bookmark to the dashboard may lack its access key. |
| No cameras appear | Open **Connect Arlo.command**. Check the Arlo plugin login and two-factor code. The local Scrypted account and your Arlo login are different. |
| Video is interrupted | Close other Arlo live viewers and let any camera recording finish. Check continuous power, network and Mac sleep. The monitor retries automatically. |
| The camera is silent | Check the camera speaker and volume in Arlo Secure. Close its live view. Return to Pet Guard and test each sound. A sent command alone cannot confirm the sound was audible. |
| The first hand test worked, the second did not | Select a repeat mode. Lift your hand completely out of the outline and wait for the ready entry before replacing it. |
| A cat is visible but no alert plays | Check the dot under its box, confidence, armed status, clear time and cooldown. A chair or counter edge can obscure the cat. Redraw the outline after moving the camera. |
| The barks never play | Check Activity for a cancellation. An absence or video gap over 900 ms can pause the next cue. |
| Photos are missing | Look in **Photos** even after the log expires. Confirm a sound was triggered, then check free disk space. Silent preview detections and manual speaker checks do not save images. |

## Storage and privacy

Everything below is relative to `~/Library/Application Support/Pet Guard/`. Do not upload this directory or include its contents in issues.

| Path | Contents |
| --- | --- |
| `activity.json` | Rolling 48-hour event history. JSON downloads include times and omit image data. |
| `alert-photos/` | JPEGs and associated detection coordinates, camera identifier, trigger type and local event timestamps. These files accumulate until you explicitly delete photos. |
| `settings.json` | Camera selection, worktop outline, sound settings, armed state and hand debugging preference. |
| `push.json` | Optional Web Push sender keys, private pairing credentials and device subscriptions. Keep this file private. |
| `ui-key`, `local-login`, `volume/` | Dashboard access key, local Scrypted credentials and plugin state. |
| `runtime/` | Installed code, detector and dependencies. |

The activity trash button removes the entries under the selected filter from the selected camera's timeline. Under **All**, it clears the whole timeline. **Delete photo** removes one saved image, its visit video and metadata after confirmation. It also requests deletion of the encrypted copy used by [Pet Guard Alerts](notifications.md). A downloaded copy is independent of the app. **Stop monitoring** ends capture and automatic playback, including after login. Your Arlo account and recording rules are unchanged.

## Maintenance

For changes to the monitor, detector or web interface, run these from your checkout. Deployment restarts the monitor and briefly reconnects the stream. It keeps existing settings, activity and photos.

```sh
git pull --ff-only
./scripts/deploy.sh
```

Deployment copies app files and recompiles the detector. It does not update installed Node dependencies or the Scrypted plugin. Check dependency changes before upgrading between revisions.

To inspect the services locally, use the following commands. Avoid sharing raw service output, camera URLs or logs publicly.

```sh
launchctl print "gui/$(id -u)/local.petguard.monitor"
launchctl print "gui/$(id -u)/local.petguard.scrypted"
```

To disable both login services, select **Stop monitoring** first. These commands leave local data and photos on disk.

```sh
for service in monitor scrypted; do
  launchctl disable "gui/$(id -u)/local.petguard.$service"
  launchctl bootout "gui/$(id -u)/local.petguard.$service"
done
```

To re-enable them from the same user account, run the following and then open the dashboard.

```sh
for service in scrypted monitor; do
  launchctl enable "gui/$(id -u)/local.petguard.$service"
  launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.petguard.$service.plist"
done
```

## Testing

Run these from the project root. Node.js 22 or later runs the automated checks. The browser replay additionally needs the macOS prerequisites in the [quick start](../README.md#quick-start).

```sh
npm test
npm run replay
```

The tests use isolated settings, mock cameras and a simulated speaker. The replay compiles Swift, installs Playwright Core under `.build/` and downloads [Cat August 2010-4 by Alvesgaspar](https://commons.wikimedia.org/wiki/File:Cat_August_2010-4.jpg) and [YellowLabradorLooking new](https://commons.wikimedia.org/wiki/File:YellowLabradorLooking_new.jpg) from Wikimedia Commons. It exercises the dashboard, detector, reconnection, speaker requests and photo lifecycle. It cannot verify physical speaker volume or Arlo network latency.

### Media credits

The example kitchen and tabby in the documentation were generated for this project. The screenshots use the actual dashboard, Apple Vision detections from that example image and simulated camera and playback services. The two animal sound effects were generated with Sound, trimmed and level-matched for camera playback. The bark cue uses three variations of one bark.
