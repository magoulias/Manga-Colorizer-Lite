# Publishing

Firefox only keeps add-ons that Mozilla has signed.

**Just for yourself or friends (fast, no review wait):**
1. `./make-xpi.sh`
2. https://addons.mozilla.org/developers/ → Submit a New Add-on → **On your own** (unlisted). Upload `dist/*.xpi`.
3. Download the signed `.xpi` and open it in Firefox/Zen.

**Public listing:** same page, choose **On this site**. Needs a description, screenshots and a privacy note (the extension only sends page images to the server URL you configure). Review can take days.

Bump `version` in `Frontend-Firefox/manifest.json` for every upload.
