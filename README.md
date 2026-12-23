<p align="center">
  <img src="https://img.shields.io/badge/WXT-4B32C3?style=flat&logo=wxt&logoColor=white" alt="WXT" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/pnpm-F69220?style=flat&logo=pnpm&logoColor=white" alt="pnpm" />
  <img src="https://img.shields.io/badge/Svelte-FF3E00?style=flat&logo=svelte&logoColor=white" alt="Svelte" />
</p>

***

<h1 align="center">
<sub>
<img src="https://github.com/rotero08/NihongoAutoTracker/blob/main/public/NihongoAutoTracker.svg" height="38" width="38">
</sub>
NihongoAutoTracker
</h1>

<p align="center">
  An unofficial, customizable browser extension for <b><a href="https://nihongotracker.app/">NihongoTracker</a></b> that automates and streamlines your Japanese immersion logging.
</p>

<p align="center">
  <a href="https://addons.mozilla.org/en-US/firefox/addon/nihongoautotracker/"><img src="https://img.shields.io/badge/Firefox_Add--ons-FF7100?style=for-the-badge&logo=firefox-browser&logoColor=white" height="40" alt="Get it on Firefox Add-ons" /></a>&nbsp;&nbsp;
  <img src="https://img.shields.io/badge/Chrome_Web_Store-Coming_Soon-555555?style=for-the-badge&logo=google-chrome&logoColor=white" height="40" alt="Chrome Web Store - Coming Soon" />
</p>

---

## Table of Contents
* [Features](#-features)
  * [Queue System](#queue-system)
  * [Video Tracking](#video-tracking)
  * [Supported Readers](#supported-readers)
  * [Reading Timer & Context Menu](#reading-timer--context-menu)
  * [Configurable & Customizable](#configurable--customizable)
* [Installation](#-installation)
  * [Firefox](#firefox)
  * [Chrome (Manual Installation)](#chrome-manual-installation)
* [Development Setup](#️-development-setup)
* [Building for Production](#-building-for-production)
* [Automatic Deployment & Releases](#-automatic-deployment--releases)
* [Privacy Policy](#-privacy-policy)
* [Attribution & License](#️-attribution--license)

---

## ✨ Features

### Queue System
Logs are stored in a local queue, giving you complete control over your data before it hits the server. There are various options to automate the process.

* **Session Management:** Group multiple short sessions of the same media together.
* **Manual Overrides:** Edit time, character counts, dates, volume, and title before hitting "Send". Removed or cleared entries can be undone.
* **Safe Sending:** A log that fails to send stays in the queue with the reason and can be retried. Automatic sends retry after network problems, and each log carries an idempotency key, so a repeat never creates a duplicate.
* **Smart Matching:** Search and match light novels, manga, and anime to ensure accurate logging to NihongoTracker. A green checkmark appears when matched.
* **End-of-Day Sync:** Optionally set the extension to automatically flush your queue and send everything right before midnight.
* **Stats Dashboard:** A summary of your Japanese learning stats with an optional daily goal (the complete set of stats remains in the main NihongoTracker dashboard).
* **Stremio & Trakt Integration:** Sync your anime or movie watched history from Stremio to NihongoTracker automatically using Trakt.

<p align="center">
  <table>
    <tr>
      <td align="center"><b>Quick Popup Menu</b></td>
      <td align="center"><b>Full Dashboard View</b></td>
    </tr>
    <tr>
      <td valign="top"><img width="350" alt="Compact Extension Popup" src="https://github.com/user-attachments/assets/030e0219-9c1c-42ae-8d87-f5525540af23" /></td>
      <td valign="top"><img width="450" alt="Full Settings and Queue Page" src="https://github.com/user-attachments/assets/16b5fce2-ac4a-4616-8e62-07b501bff880" /></td>
    </tr>
  </table>
</p>

### Video Tracking
Never forget to log a YouTube video again. The extension integrates into your viewing experience without cluttering the screen.

* **In-Player Badge:** A small badge in the player shows the current and total session time. When a video is not being counted (not Japanese, music, foreign subtitles, blocked channel) it says why, and you can choose to always or never track that channel.
* **Smart Auto-Logging:** Optionally set thresholds (e.g., 95% completion or 30 minutes watched) to send videos automatically. A video that reaches one is sent once, with the full watched time, when you finish or leave it.
* **Manual Logging:** Log the watched time or the full video from the badge. Choose whether playback speed counts (video time or real time).
* **Quick Context Menu:** Right-click any YouTube video or link to log it instantly to NihongoTracker without opening a single menu.

<p align="center">
 <img width="800" alt="YouTube Tracking Badge" src="https://github.com/user-attachments/assets/e58e8de0-f7c7-449e-ac5a-f0b197d2ccc9" />
</p>

* **Playlist Logger:** Bulk-log entire playlists or select specific videos directly from the YouTube sidebar or playlist header. Includes smart filters to automatically hide non-Japanese content.

<p align="center">
  <img width="400" alt="Playlist Logger Selector" src="https://github.com/user-attachments/assets/7229d5e0-0114-49d7-a136-e5869f221dab" />
</p>

### Supported Readers
The reader dashboard times your session, counts the characters you read (paging back and forth does not count them twice), pauses when you are idle, and queues or sends the session.

| Reader | Where | Logged as |
| --- | --- | --- |
| ッツ Ebook Reader (ttsu) | `reader.ttsu.app` or your own copy | Light novel |
| Yatsu Reader | `app.yatsu.moe` | Light novel |
| YomiYasu | your own server | Light novel; its manga reader as manga |
| Mokuro reader | `reader.mokuro.app` or your own copy | Manga |
| Mokuro HTML volumes | local files or your server | Manga |
| Syosetu (Shōsetsuka ni Narō) | `ncode.syosetu.com`, `novel18.syosetu.com` | Reading |
| Kakuyomu | `kakuyomu.jp` | Reading |
| Aozora Bunko | `www.aozora.gr.jp` | Reading |
| Satori Reader | `www.satorireader.com` | Reading |
| Pixiv novels | `www.pixiv.net` | Reading |

A linked book is logged under its media type on NihongoTracker.

* **Self-hosted readers:** open the popup on your reader and choose "Enable reader tracking here", or add its address in the Readers settings.
* **Local mokuro files** need file access: "Allow access to file URLs" in Chrome, or "Access local files on your computer" in Firefox 153 and later.
* **History:** for a linked book, the dashboard shows your NihongoTracker logs, including characters per hour.
* **Direct Send:** an optional button that sends the current session straight to NihongoTracker.
* **Fits your reader:** works alongside Jiten and the ttu/Yatsu whispersync tools, and can match the reader's colours.

<p align="center">
  <table>
    <tr>
      <td align="center"><b>Reader Integration</b></td>
      <td align="center"><b>Session History & Tracking</b></td>
    </tr>
    <tr>
      <td><img width="350" alt="Searching and matching a Light Novel" src="https://github.com/user-attachments/assets/3b2147e4-e05d-4a8c-a3eb-e36504b1f99d" /></td>
      <td><img width="350" alt="Active reading session and history" src="https://github.com/user-attachments/assets/9ece1942-5b20-4d24-a465-1e73b5e21b93" /></td>
    </tr>
  </table>
</p>

### Reading Timer & Context Menu
* **Compact Timer Overlay:** A draggable timer tracks active reading time on other Japanese pages (e.g. Wikipedia, Asahi Shimbun) and pauses when you are idle. It stays off non-Japanese pages: about 390 sites (search, mail, social, video, shopping, banking, programming, news in other languages, Chinese and Korean sites) are blocked by default, and every entry can be switched back on.
* **Per-Site Control:** Set the current site to Auto, Always, or Never from the popup, or choose "Never on this site" on the timer itself.
* **Text Context Menu:** Highlight Japanese text on any webpage, right-click, and log it instantly. The extension counts the characters and takes the time from the timer, or estimates it from your reading speed.

<p align="center">
  <img width="600" alt="Context menu logging showing 'Log to NihongoTracker" src="https://github.com/user-attachments/assets/922896fc-2cb3-4599-acae-b1c09ce0ac4c" />
</p>

### Configurable & Customizable
* **Theme Management:** Choose from multiple pre-built themes, or create, import, and share your own custom designs.
* **Site Filters:** Your own always/never lists on top of the built-in ones.
* **Backup & Restore:** Export settings, site lists, themes, and rules to a file. Your API key, Trakt secret and tokens are never included.
* **Flexible Logic:** Toggle time tracking, switch between auto and manual modes, set the idle pause and reading speed, and set playlist-specific Japanese content filters.
* **Regex Engine:** Define custom regex rules for control over automatic title and volume detection.

---

## 📦 Installation

### Firefox
Get the official extension directly from the [Firefox Add-ons Store](https://addons.mozilla.org/en-US/firefox/addon/nihongoautotracker/). Firefox 140 or later is required.

### Chrome (Manual Installation)
The Chrome Web Store version is **coming soon**. In the meantime, you can install the production build manually:

1. Download the latest production build from the [Releases](../../releases) page (look for the Chrome `.zip` file).
2. Extract the ZIP file somewhere safe on your computer.
3. Open Chrome and navigate to `chrome://extensions/`.
4. Enable **Developer mode** via the toggle in the top-right corner.
5. Click the **Load unpacked** button in the top-left corner and select the extracted folder.

---

## 🛠️ Development Setup

If you want to contribute or build the project from source, you need Node.js 22.13 or later (CI uses Node 24) and [pnpm](https://pnpm.io/) 9, the version CI uses.

1. Clone this repository:
   ```bash
   git clone https://github.com/rotero08/NihongoAutoTracker.git
   cd NihongoAutoTracker
   ```

2. Install dependencies:
   ```bash
   pnpm install
   ```

3. Optionally, copy `.env.example` to `.env` and fill it in.

4. Start the development server:
   ```bash
   pnpm dev
   ```

> **Note:** WXT will automatically open a custom browser instance with the extension pre-loaded for hot-reloading.

Before committing, run `pnpm compile` (type check) and `pnpm test`.

---

## 🚀 Building for Production

To compile production-ready bundles for both major web stores simultaneously, run:

```bash
pnpm run zip:all
```

The compiled, ready-to-upload compression files will be located in the `.output/` directory.

---

## 🤖 Automatic Deployment & Releases

This repository is configured with GitHub Actions to automate building, publishing, and updating the extension.

To learn how to trigger a new deployment, automatically sync this description to the Firefox Add-ons Store, and retrieve the signed `.xpi` file, see the [Release Guide](RELEASE.md).

---

## 🔒 Privacy Policy

* No analytical tracking, ads, or telemetry software are bundled with this extension.
* Your queue, history, settings, and API keys are stored in your browser. Data leaves it only for what you log and the lookups that need it.

For detailed information on data processing, please view the full [Privacy Policy](PRIVACY.md).

---

## ⚖️ Attribution & License

This extension interacts with [NihongoTracker](https://nihongotracker.app). All data retrieved from the site is licensed under **CC BY-NC-SA 4.0**.

This is an independent project and is not affiliated with or endorsed by NihongoTracker. Consistent with the source license, this extension is strictly **NonCommercial**.
