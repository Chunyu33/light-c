# Changelog

English is the default changelog. See [简体中文](CHANGELOG-zh.md).

Older release notes live on the [GitHub Releases page](https://github.com/evanlau/LightC/releases).

## Unreleased

- Junk cleanup's deleting and finished screens are redesigned: a large progress ring with the live numbers beside it, the freed space shown big and bold when done, and a rescan button right where the result is.

- Large-file cleanup and AI model storage: list rows no longer get cut by hard separator lines; every row is now a standalone rounded card with lighter hover and selection states, and the wallpaper stays continuous under liquid glass.

- Checkboxes across cleanup modules are unified with the old-driver style: subtle rounded outline when unchecked, brand green when checked, no more heavy dark boxes under liquid glass; group headers show a half-selected state when only some children are picked, and items that can't be cleaned show a red cross.
- The AI assistant streams long replies more smoothly, with no typing lag even after many conversation turns.
- On lower-spec computers liquid glass automatically reduces its blur so scrolling stays smooth; dropdown options now show a clear hover highlight.
- Deep scans finish faster: the cache-directory sweep now runs alongside the file enumeration instead of waiting its turn.
- The window size is remembered, even after minimizing before closing; the splash no longer starts at the default size and then jumps to the saved one, and the default window is slightly larger.
- Launching the app twice no longer opens a second copy; the existing window comes to the front.
- The sidebar's author link is now a More tools dialog listing the author's other utilities, each downloadable from the cloud drive in one click.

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
