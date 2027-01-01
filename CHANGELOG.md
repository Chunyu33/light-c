# Changelog

English is the default changelog. See [简体中文](CHANGELOG-zh.md).

Older release notes live on the [GitHub Releases page](https://github.com/evanlau/LightC/releases).

## v2.20.4

- Change details and exported reports in Disk Growth Analysis no longer swap increases and decreases.
- Deep cleanup no longer mistakes developer dependency directories for caches.
- Context-menu cleanup no longer labels third-party apps such as 7-Zip and Bandizip as system components.
- Recycle bin cleanup no longer hangs: before cleaning you can see item count, size and the largest items, filter by original path, deletion time or size, see progress, stop at any time, and get a clear "cannot be undone" warning.

## v2.20.3

- Fixed junk cleanup after a deep scan selecting only part of each category, which left cleanup incomplete.
- AI tool cleanup now recognizes the new Doubao data directory and AutoClaw's default and custom data locations.
- A few interface details were polished.

## v2.20.2

- While Windows Update is downloading or installing, junk cleanup pauses the update cache selection and explains why; update staging leftovers can now be cleaned, and locked update files are skipped instead of being scheduled for deletion on reboot.
- Directory Analyzer can analyze any folder you choose and shows the scanned folder in the results; leftover cleanup now finds update caches of installed apps and browser update downloads instead of skipping them.
- The AI assistant panel can be dragged to resize and expanded/restored in one click, and answers now render tables, nested lists and links; when assessing what can be cleaned you can tick suggestions in the panel and clean them after a second confirmation, with a record kept if you cancel — context-menu entries, registry redundancy and shell icons are supported too.
- Log cleanup now includes archived component installation log packages while keeping the active component log.

## v2.20.1

- The AI assistant button can be dragged anywhere and remembers its position, with a hint on hover; chat messages can be selected and copied, and attached images support zoom and pan.
- Added a glass blur control and a quick light/dark theme toggle in the title bar.
- Social cleanup details can now be filtered by file type, so you can view only videos or images.
- A few interface details were polished as well.

## v2.20.0

- Long AI chats stay reliable: earlier messages are summarized and kept across restarts, and older history loads in full.
- The AI assistant can now read local files (read-only) after you approve a folder in Settings.
- View the reasoning above an answer, stop generation at any time, and fixed stray tool markup or false "streaming not supported" errors.
- Adjust the chat panel's opacity in glass mode, pick images with the system picker, and attach images or documents from the input bar.

## v2.19.5

- Large files can be excluded: one click hides a file from every future scan, and the list at the top of the module lets you undo it anytime.
- The large-files list now shows scan status in the header, sorts by size or modified time on click, and displays the scan time next to it.
- The social cleanup file list can be filtered and sorted by size and time, so finding big files in chats is much faster.
- AI tool cleanup now recognizes Qoder CN and Loomy.

## v2.19.4

- Fixed the app closing without reopening after a restart with administrator rights.
- When an automatic update doesn't take effect, the app now says so and offers both the cloud drive and the official website instead of looping on the same prompt.

## v2.19.3

- The deleting and finished screens are redesigned, lists use rounded cards, and checkboxes look the same everywhere.
- Deep scans are faster, long AI replies don't stutter, and glass effects cost less on low-spec machines.
- Window size is remembered and the splash no longer jumps; double-clicking the icon keeps a single window.
- The sidebar author link is now a More tools dialog with one-click cloud-drive downloads.

## v2.19.2

- AI tool cleanup: caches and logs from more agent CLIs are now found (including leftovers from Codex updates), and every cache directory gets a one-click ask-the-assistant button. Model storage no longer misses small shards of sharded models or misattributes custom directories to ComfyUI.
- System cleanup is steadier: removed shell icon entries stay in the list for restore or unlock with admin hints up front, registry leftovers of the same program are backed up and removed together, and system slimming fixes cover hibernation detection, localized buttons and a cleanup that no longer spins forever.
- Update failures now show a friendly explanation instead of a raw error, with a one-click link to download the latest installer from the author's cloud drive.
- Disk analysis is more reliable: large-folder and disk-change totals are consistent and complete, snapshots save more safely, and a corrupted old snapshot no longer blocks scans. Emptying a folder re-checks protected system paths on the backend, and when the scan falls back to the slower directory walk it says so and notes that only the first few levels are counted.

## v2.19.1

- Fixes old-style QQ accounts being missed when their data sits next to new-style QQ data.
- Social app cleanup no longer pre-ticks transfer files marked "clean with care", so documents kept only inside a chat app can't be deleted by accident.
- AI assistant: several read-lookup fixes and a searchable model dropdown; the Settings entry loses its Beta tag and "Test connection" becomes "Fetch models".
- Liquid glass and wallpaper polish: a richer glass material that looks better over wallpapers in both themes, full-window wallpaper support without liquid glass, and the app logo as the chat avatar.

## v2.19.0

- New background wallpaper: pick any image from your computer as the background, with fill, fit, and original-size modes, plus separate clarity for light and dark themes.
- The app now always uses the sidebar layout, with every feature in the left menu — closer to a classic desktop app. The old layout switcher is gone.
- The liquid glass sidebar and top bar look more like glass, and numbers and descriptions in the top bar are much easier to read in dark mode.
- Local models no longer require an API key: on-device services such as Ollama work as-is, even behind a proxy.
