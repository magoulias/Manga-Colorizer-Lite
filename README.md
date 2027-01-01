<div align="center">

<img src="Frontend-Firefox/assets/icon.svg" width="72" alt="">

# Manga Colorizer Lite

**A free AI manga colorizer for Firefox and Zen Browser. Read black-and-white manga in color, with 4x upscaling, on a GPU you control instead of your laptop.**

[![License: MIT](https://img.shields.io/badge/license-MIT-ff5a3c?style=flat-square)](LICENSE)
[![Firefox](https://img.shields.io/badge/Firefox%20%2F%20Zen-142%2B-17171a?style=flat-square&logo=firefox-browser&logoColor=white)](docs/PUBLISHING.md)
[![Free GPU](https://img.shields.io/badge/runs%20on-free%20Kaggle%20GPU-17171a?style=flat-square&logo=kaggle&logoColor=white)](#setup)
[![Private](https://img.shields.io/badge/privacy-per--site%20allowlist-17171a?style=flat-square)](PRIVACY.md)

<img src="docs/screenshots/demo.webp" width="440" alt="A comic page being colorized with a sweeping reveal">

</div>

## What it does

Manga Colorizer Lite is a free, open-source Firefox and Zen Browser extension that colorizes black-and-white manga and comic pages automatically while you read. Turn on a site, open a chapter, and pages color themselves as you scroll. Add 4x upscaling for sharper lines. The model runs on a server you choose: a free Kaggle GPU, or your own PC or Mac mini reached privately over Tailscale.

<p align="center"><img src="docs/screenshots/before-after.png" alt="Grayscale comic page next to the colorized, 4x upscaled result" width="760"></p>

<p align="center"><img src="docs/screenshots/upscale-closeup.png" alt="Close-up: color only versus color plus 4x upscale" width="620"></p>
<p align="center"><sub>Real, unedited model output. The page is from the open webcomic <i>Pepper&amp;Carrot</i> by David Revoy (CC BY 4.0), converted to grayscale first so the tool colors it from scratch. Measured on a free Kaggle T4 for one 760 x 1051 px page: about 2 s for color, about 4.5 s with 4x upscaling. Results vary by art style.</sub></p>

## Why it's different

| | |
|---|---|
| **Per-site allowlist** | Nothing runs anywhere until you switch a site on, and you can remove it any time. |
| **Pick your hardware** | Free cloud GPU, your own PC or Mac mini, or a URL someone gives you. Save several; it uses the first that answers. |
| **Setup you can follow** | A first-run guide with copy-paste commands and a live connection test. Failures say what to start, not just "error". |
| **Costs nothing to idle** | The Kaggle notebook shuts itself down after 20 idle minutes, so your free GPU hours last. |
| **Light** | No dependencies, no build step, system fonts only. Motion respects reduced-motion. |

<p align="center"><img src="docs/how-it-works.svg" alt="Browser sends gray pages to your server, which returns color pages" width="760"></p>

## Setup

Pick **one**. The in-browser guide opens on install and walks through the same steps.

<details open>
<summary><b>A. Your own Mac or PC (recommended)</b>: one command, instant startup, no queues</summary>

```bash
git clone https://github.com/magoulias/Manga-Colorizer-Lite && cd Manga-Colorizer-Lite
./server/run.sh                                            # Mac / Linux
powershell -ExecutionPolicy Bypass -File server\run.ps1    # Windows
```

First run sets up `.venv`, installs dependencies, and downloads the AlacGAN weights (~123 MB) automatically; subsequent runs start in seconds. Paste **`http://localhost:5050`** into the extension (uses port `5050` by default to avoid macOS AirPlay Receiver on port `5000`; override with `PORT=...`).

Uses **Apple Silicon (MPS)** or **NVIDIA (CUDA)** automatically (CPU works too, slower). To reach the server from another device, install [Tailscale](https://tailscale.com/download) on both machines and use the private `https://…ts.net` address printed by the script.
</details>

<details>
<summary><b>B. Free cloud (Kaggle)</b>: fallback if you don't have a GPU, about 2 minutes</summary>

1. Sign in to [kaggle.com](https://www.kaggle.com) and verify your phone (GPU access needs it).
2. Import [`kaggle/manga-colorizer-kaggle.ipynb`](kaggle/manga-colorizer-kaggle.ipynb) (File → Import Notebook). Keep it **Private**.
3. Get a free token from [ngrok](https://dashboard.ngrok.com/get-started/your-authtoken). In the notebook: Add-ons → Secrets → `NGROK_TOKEN`, and tick it.
4. Side panel: Accelerator **GPU**, Internet **On**. Press **Run All**. After ~3 minutes the last cell prints your URL.

Free quota is about 30 GPU hours a week. Note: Kaggle's free `GPU T4 x2` queue can back up during peak times (if **View Active Events** stays on `Queued`, cancel and retry off-peak or use Option A locally).
</details>

<details>
<summary><b>Install the add-on (Firefox / Zen)</b></summary>

Build with `./make-xpi.sh`, then install the Mozilla-signed file (see [`docs/PUBLISHING.md`](docs/PUBLISHING.md)). To try it unsigned: `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `Frontend-Firefox/manifest.json`.
</details>

<details>
<summary><b>iPhone / iPad (iOS Safari — works immediately, no paid Apple Dev account)</b></summary>

1. Install the free, open-source **Userscripts** Safari extension from the App Store (Quoid) and enable it in **Settings → Apps → Safari → Extensions → Userscripts** (Allow on All Websites).
2. Open [`mobile/manga-colorizer-ios.user.js`](mobile/manga-colorizer-ios.user.js) (raw GitHub link or save it into your Userscripts iCloud folder) and tap **Install**.
3. Open any manga site in Safari, tap the floating **Colorize** pill in the bottom-right corner, paste your server's **HTTPS** URL (Tailscale `https://…ts.net` or ngrok `https://…`), and flip **Enable on this site**.
4. Uses **Mobile Sharp** by default (4× RealESRGAN on the GPU, then Retina LANCZOS downscale to `1600px` wide) for crisp mobile reading at ~⅓ the bandwidth and RAM. Tap **Compare** in the drawer anytime to toggle Original vs. Colorized without cloning images.

*Native Safari Web Extension (Xcode):* `Frontend-Safari/MangaStreamingColorizer` is synced to v0.5.6 and ready for Xcode / TestFlight / App Store builds.
</details>

## Using it

<p align="center">
  <img src="docs/screenshots/popup.png" alt="Popup, dark" width="230">
  <img src="docs/screenshots/popup-light.png" alt="Popup, light" width="230">
  <img src="docs/screenshots/popup-offline.png" alt="Popup with an offline server and a hint" width="230">
</p>

1. Click the toolbar icon on a chapter and flip **Colorize on this site**.
2. Pages color as you scroll. **Colorize this page** re-runs it; **Pick an image** forces one.
3. **Quality:** *Fast* colors only. *Balanced* adds scan cleanup. *Best* adds 4x upscaling.
4. **Servers:** add several (Cloud, Home…). The dot shows which are up; auto-switch picks one that answers.
5. New computer? Advanced → **Export settings**, then **Import settings** there.

<p align="center"><img src="docs/screenshots/setup-guide.png" alt="First-run setup guide" width="400"></p>

## Troubleshooting

| You see | Do this |
|---|---|
| Red dot, "Is your Kaggle notebook running?" | Open the notebook and press Run All. The URL stays the same. |
| Red dot on a `.ts.net` address | Server computer on, `server/run.sh` running, Tailscale connected on both. |
| Buttons greyed out | This site isn't enabled. Flip the switch at the top of the popup. |
| Nothing colors, but the dot is green | The page may draw images on a canvas. Try MangaDex, then **Pick an image**. |
| Add-on vanished after a restart | It was loaded temporarily. Install the signed file instead. |
| Kaggle stopped by itself | Expected after 20 idle minutes. That's what saves your free GPU hours. |

## Privacy

No accounts, analytics or tracking. On sites you enable, page images go only to the server address you set. Details in [PRIVACY.md](PRIVACY.md).

## Project layout

```
Frontend-Firefox/   Firefox & Zen add-on (no build step)
mobile/             iOS Safari & mobile userscript (mobile/manga-colorizer-ios.user.js)
Frontend-Safari/    Xcode Safari Web Extension project (macOS + iOS, synced to v0.5.6)
Backend/            colorizer, denoiser and upscaler server (Flask + PyTorch)
server/             one-command launchers for PC / Mac / Linux
kaggle/             ready-to-import notebook with idle auto-stop
docs/               setup notes, publishing guide, screenshots
```

## FAQ

**Is there a free way to colorize manga automatically while reading?**
Yes. Manga Colorizer Lite is free and MIT-licensed. It colorizes pages in your browser using a free Kaggle GPU (about 30 GPU hours a week) or your own PC or Mac, so there is no subscription.

**How do I colorize manga in Firefox or Zen Browser?**
Install the extension, follow the first-run guide to connect a server, open a manga site, switch on "Colorize on this site", and read. Pages color as you scroll.

**Does it need a powerful computer?**
No. The AI runs on the server, not your machine. A free Kaggle T4 colors a page in about 2 seconds, or about 4.5 seconds with 4x upscaling.

**Can I use my own PC or Mac mini instead of Kaggle?**
Yes. Run `server/run.sh` (macOS/Linux) or `server/run.ps1` (Windows) and reach it privately with Tailscale.

**Does it work on every site?**
It only runs on sites you turn on, and you can remove them any time. It does not touch other sites.

**Does it upscale as well as colorize?**
Yes. Choose the Best preset for 4x upscaling and cleanup.

**Which AI model does it use?**
The open-source model from [BinitDOX/Manga-Colorizer](https://github.com/BinitDOX/Manga-Colorizer), with credit to its upstream model authors (see Credits).

## Credits and license

A fork of [BinitDOX/Manga-Colorizer](https://github.com/BinitDOX/Manga-Colorizer) (MIT), which builds on [qweasdd/manga-colorization-v2](https://github.com/qweasdd/manga-colorization-v2). Models and server by their authors; this fork adds the redesigned add-on, per-site allowlist, multi-server setup, Tailscale/Kaggle tooling and docs. Original notes are kept in [`docs/UPSTREAM-README.md`](docs/UPSTREAM-README.md).

Demo page: *Pepper&Carrot*, Episode 11 "The Witches of Chaosah", © David Revoy, [peppercarrot.com](https://www.peppercarrot.com), licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes: converted to grayscale, resized, then colorized and upscaled by this tool.

MIT. Original © 2023 Binit Singh.
