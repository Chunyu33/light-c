# Changelog

English is the default changelog. See [简体中文](CHANGELOG-zh.md).

Older release notes live on the [GitHub Releases page](https://github.com/evanlau/LightC/releases).

## Unreleased

- Long AI conversations are more reliable: earlier content is folded into a summary that survives restarts; a busy day's history can still be loaded in full, and retrying or reopening no longer brings back discarded answers. The compacted-context note now sits quietly in the conversation, the input area shows how much context is in use, and the context window follows the model automatically or can be set to a fixed tier.
- The AI assistant can now read local files read-only after you add the folders it may access in Settings; credentials and other sensitive files are still refused.
- AI tool calls are more reliable: fixed occasional "the model does not support streaming" errors and raw tool-call markup showing up in replies; complex questions can take more tool rounds while total content stays bounded, and retrying an image question keeps the image. The "+" button at the bottom left of the chat input can attach images or text documents.
- In liquid glass mode, the AI chat panel header has an opacity slider (35%–100%, double-click to reset), and the image button now opens the system picture picker. Thinking models now show their reasoning above the answer (visible only in this session, never saved), and you can stop generation at any time with the button.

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
