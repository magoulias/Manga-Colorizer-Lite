# Add-on listing text (addons.mozilla.org)

**Name:** Manga Colorizer Lite
**Summary (250 max):** Free AI manga colorizer for Firefox and Zen. Colors and upscales black-and-white manga as you read, using a free Kaggle GPU or your own PC or Mac. Runs only on sites you turn on.
**Category:** Photos, Music & Videos (or Other)
**License:** MIT
**Homepage / support:** https://github.com/magoulias/Manga-Colorizer-Lite
**Privacy policy:** paste the contents of PRIVACY.md

**Description**
Manga Colorizer Lite turns black-and-white manga pages into color as you read, and can upscale them too. The AI runs on a server you choose, so your browser stays light:
- Free cloud: a ready-made Kaggle notebook (about 2 minutes to set up, stops itself when idle)
- Your own PC or Mac: one command, reachable privately over Tailscale
- Any address someone gives you

You stay in control: nothing runs on a site until you switch it on, and you can remove it any time. Pick Fast, Balanced or Best quality, save several servers and let it switch to one that's up, and move your setup between computers with Export/Import.

This add-on needs a server to do the coloring; the setup guide opens on install.

Based on Manga-Colorizer by Binit Singh (MIT).

**Notes to reviewer:** The add-on injects its content script only into sites the user enables. It sends page images to the user-configured server URL (declared as websiteContent). Host permission is broad because manga sites and user-chosen server hosts are not known in advance; the script exits on non-enabled sites. Server code is in /Backend (unchanged upstream), no build step: the add-on is the Frontend-Firefox folder as-is.
