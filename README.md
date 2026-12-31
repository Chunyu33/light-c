# LightC

LightC is a Windows desktop utility for safe junk cleanup, disk analysis, and system maintenance. It is built with React, TypeScript, Rust, and Tauri.

[简体中文](README.zh-CN.md)

## Features

- **Junk Cleaner** — Quick and deep scans for temporary files, Delivery Optimization files, thumbnails, DirectX shader caches, and selected rebuildable Microsoft Defender caches.
- **Large Files** — Find space-consuming files with drive-aware scanning, risk indicators, selection controls, and safe deletion feedback.
- **Social App Cache** — Review cache categories from WeChat, QQ, DingTalk, Lark, and other supported desktop apps before cleanup.
- **AI Tool Cleanup** — Review the cache directories left behind by AI clients and coding assistants such as Claude Code, Codex, Cursor, Trae, Windsurf, and Doubao before cleanup.
- **System Slim** — Review optional Windows system components and space-saving settings with clear safety warnings before applying changes, including rebuilding the Windows Search index when Windows.db grows abnormally large.
- **Old Drivers** — Identify unused third-party driver packages while protecting drivers currently in use; supports backup and restore workflows.
- **Uninstall Leftovers** — Detect probable remnants of removed applications across common locations using confidence-based results.
- **Registry Cleanup** — Find orphaned registry references and provide backup-aware cleanup with operation feedback.
- **Context Menu Cleaner** — Review invalid context-menu entries and remove unwanted shell integrations.
- **Directory Analyzer** — Inspect directory space usage for a whole drive or any folder you choose, drill into large folders, and clean supported temporary caches.
- **Disk Growth Analysis** — Compare disk snapshots to locate changed files and directories over time.
- **Shell Icons** — Manage third-party This PC shell icons with registry/ACL backup, restore, and anti-respawn protection.
- **AI Model Storage** — Analyze local model, LoRA, embedding, and related cache storage, then remove selected model data.
- **Background Wallpaper** — Use any image on your computer as the background, with fill, fit, and original-size modes, and separate clarity for light and dark themes.
- **Localization** — Switch between Simplified Chinese, Traditional Chinese, English, and Japanese; module pages, scan stages, settings, and stable backend labels follow the selected language.
## Screenshots

<p align="center">
  <img src="src/assets/show1.png" alt="LightC screenshot" width="900">
</p>

## Requirements

- Windows 10 or later.
- Node.js 20.19+ and npm.
- Rust toolchain and the Tauri 2 prerequisites.

## Development

```bash
npm install
npm run dev
npm run build
npm run tauri dev
```

## Automation and MCP

Copy the configuration from Settings → Automation & MCP into a trusted stdio client. Run the adjacent `lightc-cli.exe` with `["mcp"]`. The desktop window can stay closed. For development, run `npm run build` and then `cargo build --locked --bins --features tauri/custom-protocol` in `src-tauri`. Both executables appear in `target/debug`.

Access defaults to read-only. Clients can see disk and cache totals, file names, paths and sizes in local directories. A connected model may receive this information. Protected directories restrict automated deletion only.

```powershell
.\lightc-cli.exe disk
.\lightc-cli.exe scan junk --json
.\lightc-cli.exe scan social
.\lightc-cli.exe scan ai
.\lightc-cli.exe analyze --drive C:
.\lightc-cli.exe scan large --path D:\Downloads --min-mb 100
.\lightc-cli.exe clean --profile safe --dry-run
.\lightc-cli.exe report
.\lightc-cli.exe history
```

Enabling automated cleanup in desktop settings authorizes all local CLI and MCP sessions sharing this configuration without further prompts. Once enabled, `lightc-cli.exe clean --profile safe` rescans and permanently removes regular .tmp files directly under the current user's LocalAppData Temp directory last modified more than seven days ago. Protected, hidden, system, read-only, linked or changed files are skipped. No elevation or reboot deletion is requested. Reports show logical bytes. Check disk space separately for actual savings. The configuration directory retains the last 50 runs.

Use `scan_junk`, `create_cleanup_plan(scan_id)`, `preview_cleanup(plan_id)` and `execute_cleanup(plan_id)` in sequence. Only the latest scan and plan are kept per connection. Scans expire after ten minutes. Page through eligible files with `get_scan_result(scan_id, offset, limit)`. Category totals include analysis-only files. Deletion by category or arbitrary path is unavailable. Other tools include `get_disk_info`, `scan_social_cache`, `scan_ai_cache`, `analyze_directory`, `scan_large_files`, `get_cleanup_report` and `get_cleanup_history`.

## Portable Mode

Place `LightC.portable.json` beside the executable. LightC then stores its configuration, local data, and WebView data beside the executable instead of the default user profile location.

## Safety Notes

- LightC does not scan or delete the Windows Defender root, quarantine, definition updates, platform data, or other protected Defender data.
- Defender cleanup is limited to the rebuildable `LocalCopy` and `Support` directories.
- System32 cleanup is limited to the explicitly supported DirectX shader cache path.
- Some files require administrator permission or a system reboot and may remain listed as incomplete.
- Review selected items before permanent cleanup and keep important data backed up.

## Reporting Issues

Please search existing issues first, then describe one problem per issue with a clear, factual title. Following the core principles of [How To Ask Questions The Smart Way](https://www.catb.org/esr/faqs/smart-questions.html) helps issues get understood and resolved faster:

- **Bug reports** must include the exact reproduction steps, expected and actual behavior, LightC version, Windows version, selected interface language, and relevant logs or screenshots.
- Include the smallest reproducible example when possible. Redact personal paths, usernames, tokens, and other sensitive information before posting logs or screenshots.
- **Feature requests** should explain the problem and intended outcome, rather than only demanding a specific implementation.
- Keep the discussion concise, respectful, and open to clarification. Please avoid assumptions, insults, or orders; a clear report with useful context is far more effective.
- Low-quality issues (e.g., arrogant questions, pure complaints, no context, no reproduction steps) will not be processed.

## License

See [LICENSE](LICENSE).

## Sponsorship

If LightC is useful to you, you are welcome to support its continued maintenance with a voluntary donation. LightC remains free to use, and sponsorship does not affect access to features or support priority.

<p align="center">
  <img src="src/assets/r_wechat_qr.jpg" alt="WeChat donation QR code" width="280">
  <img src="src/assets/r_alipay_qr.jpg" alt="Alipay donation QR code" width="280">
</p>

<p align="center"><sub>Scan the corresponding QR code with WeChat or Alipay. Thank you for your support.</sub></p>
