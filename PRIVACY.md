# Privacy Policy

NihongoAutoTracker is an open-source browser extension for logging Japanese immersion to the NihongoTracker platform. This page lists what it stores, what it sends, and when.

The developer receives nothing: the extension has no analytics, telemetry or advertising, and no server of its own.

---

## 1. Data Stored on Your Device
Everything below is kept in your browser's extension storage and is never sent to the developer.

* Your settings, including your NihongoTracker API key and username and, if you use the Stremio integration, your Trakt application credentials and access tokens.
* Queued logs, reading history, linked books, the reading positions that stop re-reading from being counted twice, and records of logs already sent or removed.
* Cached copies of your NihongoTracker stats and history, and a debug log that you can read and copy from the settings page.

A backup file that you export from the settings contains your settings, site lists, themes and rules. It never contains your API key, username, Trakt client secret or Trakt tokens.

## 2. Data Sent to NihongoTracker
The extension talks to the official NihongoTracker server (`https://nihongotracker.app`). Requests carry your API key in an HTTP header once you have saved one.

**Logs**, only when you send them (Send, Send All, Direct Send, the right-click menu, the video and playlist loggers) or when you have turned on an automatic option (end-of-day send, video auto-send, Trakt auto mode). A log that could not be sent stays on your device and may be retried. Logs contain:

* Log type, title or description, date, duration, characters, pages, episodes, volume and whether it is private. For a mokuro volume opened from disk, the title comes from its file and folder names.
* For videos, the YouTube channel (ID, name and, when known, image and description). For matched books, manga or anime, the catalogue entry (IDs, titles, cover).
* For bulk playlist logs, an ID grouping the batch and the playlist's title.
* For highlighted-text logs, the page title and the page address **without** its query string or fragment (for local files, the file name only), and the number of Japanese characters. The selected text itself is not sent.

**Lookups**, needed to show or match your data:

* Checking your API key and getting your username.
* Your stats and profile for the popup and dashboard, with your time zone.
* Your past logs of a linked book or manga, to show its history in the reader dashboard.
* Media searches: what you type in a search box (pre-filled with the title you are matching) and, with the Stremio integration, the titles and catalogue IDs of the shows and movies in your Trakt history.
* The address of a YouTube video you log from the right-click menu.
* The ID of a YouTube playlist when you open the playlist logger on it, to list its videos.

For how NihongoTracker handles this data, see the [NihongoTracker Privacy Policy](https://nihongotracker.app/privacy).

## 3. Other Services
None of these receive your NihongoTracker API key or your logs.

* **Websites you read:** characters are counted inside your browser; the text of a page never leaves it. On Pixiv novel pages, the extension asks Pixiv itself for the text of the novel you are reading, in order to count it. That request is made from the page with your Pixiv sign-in, like the page's own requests; the text is only counted, never stored or sent on.
* **YouTube** (`youtube.com`): while you are on YouTube, the extension may load YouTube pages (the video, playlist or channel you are viewing or logging) to read titles, channels and durations.
* **Trakt** (`api.trakt.tv`), only if you enable the Stremio integration: the extension signs in with the Trakt application credentials you provide and reads your watch history.
* **AniList** (`graphql.anilist.co`), **arm** (`arm.haglund.dev`) and **ani.zip** (`api.ani.zip`), only with the Stremio integration: they receive the public database IDs (TVDB, TMDB, IMDb or AniList) of the shows in your Trakt history, to match them to the correct entry. No account information is sent.
* **Cover images** of search results and matched titles are loaded from the image addresses in those results (for example AniList's servers).

Like any web request, these show your IP address and what was asked for, and are covered by each service's own privacy policy.

## 4. Your Choices
* Automatic sending is optional; without it, nothing is logged until you send it.
* You can block the reading timer on any site, switch each supported reader off, and clear the queue or history.
* Removing your API key in the settings stops it being sent. Uninstalling the extension deletes everything it stored.

## 5. Contact
For questions about this policy, or to read the source code, visit the [GitHub Repository](https://github.com/rotero08/NihongoAutoTracker).
