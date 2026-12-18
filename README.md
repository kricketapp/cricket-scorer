# Cricket scorer

A single-page cricket scoring app for local matches. `index.html` is the whole app. `apps-script/Code.gs` is the optional shared backend that runs in your Google account and stores matches as JSON files in your Drive.

## What works without the backend

Everything on one phone: setup, ball-by-ball scoring, scorecard, undo, Excel and JSON export, and a copy-paste viewer code. Matches are stored in the browser.

## Turn on shared matches (Google Drive backend)

1. Go to https://script.google.com and create a new project.
2. Replace the default code with the contents of `apps-script/Code.gs` and save.
3. Select the function `setup` and press Run. Accept the permission prompts. This creates the Drive folder `CricketScorerData`.
4. Deploy, then New deployment, type Web app. Set Execute as to Me and Who has access to Anyone. Deploy.
5. Copy the Web app URL (it ends in `/exec`).
6. Open the app, press Server settings on the home screen, paste the URL, Save, then Test connection.

When you change `Code.gs` later, use Deploy, Manage deployments, edit, then pick New version. The URL stays the same.

## Using it

- **New match:** tick "Save online" and choose a scorer PIN. Players are entered one per line. Add a mobile number after the name if you want, for example `Arjun, +31612345678`.
- **Share:** open the Share tab and copy the live link. Anyone who opens it follows the match and sees updates about every 8 seconds. No login.
- **Hand over:** press Hand over scoring. Anyone with the PIN opens the match and presses Take over scoring.
- **Phone died:** anyone with the PIN can take over at any time. The old phone drops to viewer mode the next time it tries to save.
- **Offline:** scoring continues without signal. Balls are saved on the phone and sent when the connection returns.
- **Find a player's matches:** on the home screen, enter a mobile number. It lists the matches that player was in.

## Privacy

- Mobile numbers are optional. They are stored only in the match file in your Drive and in a hashed index. They are never sent to viewers, shown in the app, or included in exports or viewer codes.
- The scorer PIN is stored as a salted hash. Wrong guesses are limited to 8 per 10 minutes per match.
- Anyone who has the web app URL can list and read matches, and can look up match names by a mobile number they already know. Treat the URL as semi-private and share it only with your group.
- Phone numbers are personal data. Collect them only with the player's agreement.

## Limits

- The Apps Script web app has Google's usual quotas. A club-sized group is fine. Viewers' polling is cached on the server to keep it light.
- The scorer app does not merge edits from two scorers. The last person to take over wins, and the previous scorer's unsent balls are lost.

## Hosting

Upload `index.html` to GitHub Pages or any static host. The Apps Script URL is not stored in the file. Each user enters it once under Server settings, or opens a live link that carries it.
