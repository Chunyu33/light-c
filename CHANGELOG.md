# Changelog

English is the default changelog. See [简体中文](CHANGELOG-zh.md).

## Unreleased

- AI tool cleanup now scans caches and logs from more agent CLIs such as ZCode, AutoClaw and Qoder (including old Codex runtimes left behind by updates), and every cache directory gets a one-click ask-the-assistant button.
- Shell icon management: permanently removed entries now stay in the list for restore or unlock; system-node detection is stricter, and missing administrator rights are flagged up front.
- System slimming: the virtual-memory button now shows localized text on English/Japanese UI, hibernation is detected correctly when Windows is not on C:, deep cleanup is gated behind a component-store analysis while an ongoing cleanup no longer spins forever, and leftovers that plain cleanup keeps for update rollback are now explained in the status text.
- AI model space: small tail shards of GGUF-style sharded models are no longer missed; custom directories are no longer misattributed to ComfyUI just because of a checkpoints folder; ordinary .plan documents no longer count as model assets.
- Update failures no longer show a raw technical error: they now explain that GitHub is often DNS-polluted in mainland China and add a one-click link to download the latest installer from the author's cloud drive.
- Registry redundancy cleanup is now more thorough: multiple stale entries pointing to the same program are backed up and removed together, permission-limited failures clearly ask for administrator rights, and large scan results are no longer silently truncated.
- Disk change analysis is more reliable: summary counts now cover all changed entries even when the list is truncated, snapshots are written atomically, and a corrupted old snapshot no longer blocks later scans.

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

## v2.18.4

- The health score now follows the drive you pick, and its details show which drive it is based on.
- Switching models in the AI assistant is more reliable: you can switch again afterwards, Settings no longer reverts your choice, and each reply shows the model that produced it. Compatibility with some AI services has also improved.
- AI model storage is measured more accurately: space shared between models is no longer counted twice, and ComfyUI, older LM Studio, and custom HuggingFace cache locations are now detected.
- Clicking the disk refresh button repeatedly no longer stacks up a pile of notifications.

## v2.18.3

- Switching drives from the top bar opens a dialog where each drive shows its free space and usage.
- Social app cleanup lists documents, archives and installers saved from chats as transfer files instead of mixing them into temp cache.
- Context menu cleanup finds entries added by cloud drives and archivers, and can remove the empty shells uninstalled apps leave behind; without administrator rights you are told up front and can restart with one click, and deleted entries can be restored from the backups folder.
- System slimming: component store analysis runs in the background with visible progress, the reclaimable amount is no longer misread as nothing to clean, and a cleanup now tells you how much was freed — or why nothing was. The scanning placeholder is now shared across modules.

## v2.18.2

- Fixes new-style QQ showing only a handful of temp caches: pictures, videos and voice messages now show up whether QQ sits in its default location or keeps its data in the old folder.
- Fixes chat data being missed entirely when it lives inside a folder the user created themselves, for both WeChat and QQ.
- Social clean scans faster: locating the data folders now takes about half the time.

## v2.18.1

- "Uninstall leftovers" is now "Leftovers & Caches": it also counts the old versions that updaters pile up, every row carries a label, and scanning is about 5x faster.
- The glass look is rebuilt: a neutral background, plus one frosted material shared by the header, sidebar and dialogs. Tables no longer show the app behind them.
- Modules that need administrator rights offer "Restart with administrator rights" in the UI.
- Other improvements: "Clear local data" no longer stops when one item fails, AI tool cleanup covers Doubao, and social clean is about 3x faster.

## v2.18.0

- New "AI tool cleanup": counts the cache folders left behind by WorkBuddy, Claude Code, Codex, DeepSeek and similar tools, so you can review each one before deleting, with a confirmation step. Anything that could not be removed, such as a folder locked by a running tool, is reported back.
- Every scanner is much faster: a full four-drive junk clean drops from about 23 seconds to under 5, and full-drive change analysis, hotspot analysis and large-file scans drop from tens of seconds to 3–4 seconds. AI model discovery across all drives drops from about 6 seconds to 3.
- Stage timings are collapsed behind a small icon, keeping the results clean while the details stay one click away.

## v2.17.0

- New AI assistant: open it from the floating button in the lower right, ask what the files on screen are and whether they can be removed, and turn the answer straight into a selection or a deletion. Several AI providers can be saved and switched at any time, and screenshots can be attached to a question. Conversations and screenshots stay local, their location is configurable, and "clear local data" removes them too.
- Every module now has an "ask the assistant" entry next to each row, for questions about that specific item.
- Social clean now finds Telegram installed on another drive, and counts its cache separately from chat history instead of treating the cache as undeletable chat data.
- Fixed several known issues.

## v2.16.16

- Driver cleanup now lists only the packages that can be removed safely by default; the switch in the top right reveals all of them.
- Social app cleanup now finds WeChat storage moved to another drive, including when it sits directly at the drive root.
- The free space in the header updates right after a cleanup instead of waiting for a restart.
- Other fixes: the change-amount column in disk change analysis hints that it is clickable; several button icons were unreadable in light liquid glass, and the floating toolbar was too transparent.

## v2.16.15

- The liquid glass look is on by default now. Turn it off under Settings - General if it stutters on a lower-end machine.
- Deep discovery has a scan depth setting and looks deeper by default; social app cleanup now finds WeChat and QQ data that was moved to another drive.
- Other fixes: cleanup results no longer overstate freed space, scan progress no longer jumps backwards, and a batch of line and shadow issues in the liquid glass look are fixed.

## v2.16.14

- Fixed dialogs growing taller than the window on short screens: the "Clear local data" dialog, the cleanup confirmation, the update prompt and the deep-clean warning now scroll their content inside, so the title and the buttons at the bottom stay reachable.
- Added an optional "liquid glass" look: the title bar, cards and a floating rounded sidebar get a translucent glass finish, with scrollbars, switches and separators matching. Turn it on in Settings - General. It keeps the GPU busy and may make scrolling stutter on slower machines, so it is off by default.
- Increased the minimum window height by 80px to avoid crowding the content.

## v2.16.13

- Fixed several dialogs growing taller than the window on short screens: the folder drill-down dialog and the cleanup-result dialog now scroll their content inside, so the title and the bottom button always stay reachable.
- Social app cleanup: the file list dialog can be filtered by source (WeChat, QQ, DingTalk and others), each with its own file count, and you can select all within the filter; removal only affects the files shown, and the list updates right away instead of triggering a full rescan.
- Social app cleanup: the in-progress scan area now has proper spacing instead of hugging the card edges.

## v2.16.12

- Fixed cleanup confirmation dialogs showing raw "{{name}}" and "{{size}}" instead of the actual target and size.
- Fixed text that was missing in several places, including a few gaps in the Traditional Chinese and Japanese interfaces.
- Fixed disk info failing to load on some computers, and the message shown when reading fails is now clearer.


## v2.16.11

- Large-folder analysis: subfolders are collapsed by default and clicking anywhere on a row opens or closes it with a smooth transition; the list now has padding on both sides and the path text no longer switches to a question-mark cursor.
- Social app cleanup: both the new and the old versions of WeChat and QQ are now detected, including data stored in custom folders, so the scan results are noticeably more complete.
- AI model storage fixed: HuggingFace models were not being found at all, and now they are detected with their real size; Ollama usage is no longer counted twice, and model packages can be deleted.

## v2.16.10

- System slimming improved: disabling hibernation, cleaning components and compressing the baseline display the current stage, percentage and elapsed time so long operations no longer look stuck; the state refreshes right after an operation and reports the actual freed space, other actions are locked while one runs, and compressing the baseline asks for confirmation first.
- Leftover cleanup fixed: folders added to the protection list are now really skipped and no longer show up again in the next scan, and the protection list opens with the same smooth animation as other dialogs.

## v2.16.9

- Portable build: no longer mistaken for an installed build and writing data to AppData; a read-only program folder now shows a clear message, and "Check for updates" opens a dialog pointing to the official website or the author's netdisk instead of running an installer-based update.
- Junk cleanup covers more: fixed old Windows installation files (such as Windows.old) not being found, and added more cleanable content such as browser caches, system temporary files and crash reports.
- Other fixes: the exported disk growth report no longer freezes when opened; the update and cleanup dialogs now animate smoothly; the layout defaults to the sidebar layout.

## v2.16.8

- Settings: the left menu and the content area can now be resized by dragging the divider, and the width is remembered for next time. The default width is wider as well, so menu entries are no longer cramped.
- Junk cleanup: files inside each category are now listed from largest to smallest, so the biggest space hogs show up first.
- The cleanup toolbar (junk cleanup, large-file cleanup, social cleanup) is expanded by default, and its collapsed state is no longer remembered, so a new scan always starts expanded.

## v2.16.7

- Sidebar: added font-size-aware bounded width resizing.
- Layout: added an optional sidebar mode with a collapsible feature menu, and automatic window widening when the current width is insufficient.

## v2.16.6

- Cleanup actions: the right-side operation toolbar for junk, large-file, and social cleanup can now be collapsed to reduce content obstruction, with its state remembered per module.

## v2.16.5

- Window and layout: added window-size persistence and improved page layouts and scanning states on larger windows.
- Thank you for the attention and feedback after the LightC website launch. I will continue listening to useful suggestions and improving the experience.

## v2.16.4

- Settings: moved the About-page official website to a quieter entry after Application info; the Security & Integrity page keeps its one-click website link with localized descriptions.
- Disk growth analysis: added an offline HTML data report with up to three collapsible directory levels, clarified page-versus-export statistics, and aligned the report theme with the project green.
- Junk cleanup: expanded coverage for rebuildable legacy IE/WinINet cache and resolved Windows paths from system environment variables to support installations on non-C: drives.

## v2.16.3

- UI: content area, header bar, and footer now scale with the window width for 4K/large displays (capped at 1600px) instead of a fixed 1024/1152px column.
- UI: empty-state placeholders are ~100px taller so page mode no longer leaves a large blank area below them.
- Fixed "Windows cannot find the file" when opening a file whose path mixes forward slashes: the path is now normalized to backslashes before handing it to the shell.
- Large-file cleanup: changed the result-list "Open file" action to copy the full file path for review before cleanup.
- Uninstall leftovers: added a persistent exact-path whitelist. Protected paths and their descendants are excluded from scans and blocked by both normal and permanent deletion; the module now provides per-result protection and whitelist management.

## v2.16.2

- Junk cleanup: enhanced the deep scan by removing the 24-hour modification-time filter and the zero-byte exclusion so it uses the same filtering as the quick scan; deep scan covers all partitions and all users, so its results (count and size) are always a superset of the quick scan, fixing quick scan reporting more junk than deep scan.
- Junk cleanup: deep scan adds a supplementary pass over system cache roots, broadens browser/shader cache coverage, and extends the Defender scan-history whitelist.
- Junk cleanup: deep cleanup takes ownership (safe dirs only) and expands the ownership whitelist to reduce "access denied" failures; the result view highlights only deleted count and freed space, with failures collapsed.
- Fixed deep-scan whole-category "result expired" errors and old-driver deletion failures with untranslated messages.

## v2.16.1

- Expanded junk-cleanup coverage: added a new "Third-party app cache" category (Discord, Slack, Teams, Steam, Epic Games Launcher, NetEase CloudMusic, QQ Music) and extended deep-scan cache-name matching to variants such as `Cache2`, `.cache`, and `Cache Data`, while keeping persistent app data excluded.
- Simplified the junk-cleanup result flow: after cleaning, scan categories and metrics (files found, cleanable size, selection, scan time) are cleared and only the cleanup result (space freed, files deleted, failures) is shown until the next scan. The result card uses a success theme and expands to fill most of the module space; failure details keep their warning color.
- Fixed context-menu cleanup showing an invalid-item count while hiding entries whose executable path could not be parsed.
- Expanded the custom font-size range to 10–36 px.
- Fixed the old-driver restore button showing the untranslated `restore` key.

## v2.16.0 

- Added Traditional Chinese (zh-TW) UI as a selectable language in General Settings, translated with Taiwan conventions.
- Added Windows Search index rebuild (Beta) to System Slim: detects the WSearch service state and Windows.db size, and rebuilds the index via the official SearchManager COM API when the database grows abnormally large.
- Detected the system drive via the `%SYSTEMDRIVE%`/`%SystemRoot%` environment variables (falling back to C:) for disk statistics, the health score, and the header disk display, fixing incorrect detection on machines whose system drive is not C: (e.g. dual-boot setups).

## v2.15.1 (2026-07-29)

- Improved multilingual coverage across cleanup dialogs, scan states, settings, and result pages.
- Improved social-app scanning coverage and modularized its Windows path adapters.
- Fixed OneDrive cloud-only files being counted as local large files and improved hibernation cleanup verification.
- Improved the startup screen, disk-information layout, and cleanup action controls for long results.

## v2.15.0 (2026-07-27)

### Internationalization

- Added Simplified Chinese, English, and Japanese UI support across navigation, settings, scan stages, result pages, dialogs, and operation feedback.
- Added persisted language selection with Chinese as the default and static resource loading for instant switching.
- Localized stable backend enums and scan states while keeping real paths, filenames, and system error details unchanged.

### Cleanup and Safety

- Expanded junk cleanup to Delivery Optimization files, thumbnails, DirectX shader caches, and selected rebuildable Microsoft Defender caches.
- Kept protected Defender data excluded and improved permission, ownership, and reboot-pending deletion feedback.

### User Experience

- Restored compact module headers and moved junk, large-file, and social-cache actions into compact, right-aligned fixed controls below the scan buttons without changing result scrolling.
- Improved multilingual layout handling, shared language selection, and release documentation.

## v2.14.0 (2026-07-23)

- Added third-party This PC shell icon management with registry/ACL backup, restore, safe removal, and anti-respawn protection.
- Expanded junk cleanup coverage for Windows temporary files, thumbnails, Defender rebuildable caches, and DirectX shader caches.

## v2.13.0 (2026-07-21)

- Added deep junk discovery across local fixed drives with NTFS MFT/USN scanning, controlled fallbacks, progress reporting, cancellation, paging, and backend safety rechecks.
- Added batch deletion progress, physical-size accounting, reboot-pending results, and post-delete verification.
- Expanded safe cache detection while excluding persistent application data and protected system paths.

## v2.12.2 (2026-07-17)

- Improved old-driver detection compatibility on Windows 10 and added a clearer 48px application icon.
- Improved portable-mode data migration, release markers, and separated signatures for installer, offline WebView2, and portable packages.

## v2.12.1

- Fixed Recycle Bin filtering, per-drive cleanup, Unicode filename parsing, and safe path matching.

## v2.12.0 (2026-07-13)

- Added old-driver cleanup with device-state checks, backup, restore, search, and safe deletion verification.
- Added physical disk information, AI model file deletion, and hidden-console handling for system queries.

## v2.11.3 (2026-07-08)

- Improved System Slim DISM analysis, cleanup states, timeouts, caching, and cleanup-log retention settings.
- Tightened application-cache rules to protect WebView2/Chromium persistent data and improved installer WebView2 handling.

## v2.11.2 (2026-07-07)

- Added concrete change-time display to Disk Growth Analysis.

## v2.11.1 (2026-07-06)

- Improved release signature compatibility and clarified integrity-check failures.

## v2.11.0 (2026-07-05)

- Upgraded C-drive analysis into multi-drive Disk Growth Analysis with isolated snapshots and configurable result limits.
- Added drive selection to large-file and directory analysis, plus configurable large-file result counts.
- Fixed window scaling issues and reduced cleanup animation overhead.

## v2.10.4 (2026-07-05)

- Improved AI model candidate filtering, data-directory migration safeguards, and WebView2 offline release packaging.

## v2.10.3 (2026-06-30)

- Migrated to LightC Source Available License v1.0 and clarified redistribution boundaries.

## v2.10.2 (2026-06-29)

- Added dynamic official download configuration and executable integrity verification for release packages.
- Made uninstall-leftover selection more conservative and emphasized manual verification.

## v2.10.1 (2026-06-26)

- Improved AI model type statistics, search, sorting, and bulk actions.
- Simplified uninstall-leftover guidance and risk explanations.

## v2.10.0 (2026-06-23)

- Added AI Model Storage analysis for Ollama, LM Studio, ComfyUI, HuggingFace, LoRA, Embedding, and model caches.
- Added model filters, charts, deep discovery, settings/data cleanup improvements, portable update handling, and reusable dropdown components.

## v2.9.1 (2026-06-22)

- Improved directory-analysis timestamps and made uninstall-leftover scoring and default selection more conservative.
- Added scanning-state layouts and a return-to-top action for long results.

## v2.9.0 (2026-06-21)

- Added card and page layout modes with persistent module state and page navigation.
- Improved modal behavior, social-cache transitions, risk labels, and empty states.

## v2.8.1 (2026-06-18)

- Optimized large-disk snapshots with file shards, retention limits, streaming detail comparison, and lower memory usage.

## v2.8.0 (2026-06-17)

- Added file-level Disk Growth details with drill-down navigation, pagination, virtualization, and clearer change indicators.

## v2.7.1 (2026-06-16)

- Fixed scan cancellation and diagnostics for disk, directory, and large-file analysis.
- Improved social-cache classification, System Slim timeouts, and large-file search assistance.

## v2.7.0 (2026-06-15)

- Added C-drive full analysis with MFT support, snapshots, change reports, configurable result limits, and stage diagnostics.
- Improved directory aggregation, large-file scanning, empty states, and search assistance.

## v2.6.0 (2026-06-08)

- Added the hybrid MFT large-file scanner with safe path filtering and automatic fallback for unsupported environments.

## v2.5.0 (2026-06-07)

- Added the MFT directory-analysis engine with fast administrator-mode scanning and safe fallback traversal.
- Improved Recycle Bin cleanup, uninstall-leftover accuracy, and cache classification.

## v2.4.5 (2026-06-07)

- Delivered a focused bug-fix release for cleanup and result handling.

## v2.4.4 (2026-06-04)

- Improved uninstall-leftover false-positive filtering and settings layout.

## v2.4.3 (2026-06-03)

- Added directory-analysis display settings and fixed related scan and threshold update issues.

## v2.4.2 (2026-05-16)

- Upgraded directory analysis accuracy, ranking, depth controls, performance, and Windows cache coverage.
- Fixed duplicate junk accounting, Recycle Bin cleanup, social-cache categories, large-file risk labels, and snapshot path matching.

## v2.4.1 (2026-05-03)

- Fixed critical System Slim scan blocking and improved update checks, retry behavior, and release packaging.

## v2.4.0 (2026-05-01)

- Added automatic updates, custom data directories, upgraded Context Menu Cleaner, and modular backend commands.
- Improved ProgramData snapshot safety, path validation, local incremental updates, and release assets.

## v2.3.0 (2026-04-24)

- Added ProgramData analysis, anchor navigation, global scan cancellation, and a confidence-based uninstall-leftover engine.

## v2.2.3 (2026-04-06)

- Added unlimited directory drill-down with breadcrumbs, keyboard navigation, and direct single-directory scanning.

## v2.2.2 (2026-04-05)

- Added font-size settings, system shortcuts, and an in-app changelog link.

## v2.2.1 (2026-03-29)

- Added the verified startup animation, integrity checks, and official channel notices.

## v2.2.0 (2026-03-28)

- Added Context Menu Cleaner with invalid-entry detection, system protection, risk labels, and registry backups.

## v2.1.0 (2026-03-17)

- Added Directory Analyzer, social-app cleanup expansion, deep uninstall-leftover scanning, and the feedback/community entry.

## v2.0.0 (2025-02-27)

- Initial release with junk cleanup, uninstall-leftover scanning, registry cleanup, and the enhanced deletion engine.
