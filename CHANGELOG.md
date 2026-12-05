# Changelog

All notable releases and engineering upgrades to **MAHI Browser** are documented in this file.

## [v1.7.1] — 2026-12-05

### Proxy Relay & Core Engine Hotfix
- Eliminated `ERR_PROXY_CONNECTION_FAILED` and Chromium's unsupported `--host-resolver-rules` warning banner when launching profiles with SOCKS5/HTTP proxies by omitting `--host-resolver-rules` by default (`buildProxyHostResolverRule()` / `launch-orchestrator.ts`) while relying on Chromium's native remote DNS resolution over proxy tunnels.
- Routed `socks5` (with or without auth) and credentialed `socks4` profiles natively through `local-socks-relay` (`socks5://127.0.0.1:<port>` with RFC 1929 auth and `ATYP=0x03` remote DNS) and `https` / credentialed `http` profiles through `proxy-tunnel` (`http://127.0.0.1:<port>`), keeping `--proxy-server` and `Default/Preferences.proxy` synchronized without embedded credentials across all Chromium versions.
- Hardened `local-socks-relay`, `proxy-tunnel`, and `socks-tunnel` with structured upstream error logging + RFC 1928 reply codes, strict auth/greeting validation, handshake buffering (`clientSocket.pause()`), IP-literal SNI/TLS guards, multi-chunk CONNECT header parsing, and close-race leak prevention.
- Includes all **v1.7.0** UI/UX overhaul features (light-first Profiles Table, Mobile Profiles Android table view, 7-Tab Edit Browser Profile + live Profile Summary, auto-saving Quick Profile Drawer, direct Workspace invite links, cross-OS cookie portability, starter Bookmarks/New Tab shortcuts, graceful session restore, and hardened Local REST API).

## [v1.7.0] — 2026-12-03

### UI/UX Overhaul (Light-First Desktop Redesign)
- Complete light-themed UI/UX overhaul across desktop views, auth/account flows, Google OAuth handoff, payment modals, upgrade prompts, and custom Electron titlebar shell.
- Dense GoLogin-style **Profiles Table** with inline hover settings/note triggers, quick proxy picker/popover, folder tabs, custom columns, and bulk sync/share actions.
- Dedicated **Mobile Profiles (Android)** table workspace with quick Android device preset deployment (`Pixel 8`, `Galaxy S23`, `Xiaomi 14`).
- Redesigned **7-Tab Edit Browser Profile** screen with live sticky **Profile Summary** card, dirty-state preservation, Save/Discard actions, and an auto-saving **Quick Profile Drawer**.
- Direct **Workspace Invite Links** (`mahibrowser://invite` & `https://mahibrowser.com/invite`), team onboarding flow, support chat widget, and Trash Bin permanent-delete fix.

### Core Engine & Security Upgrades
- Enforced proxy DNS leak prevention (`--host-resolver-rules`) across Chromium profile launches.
- Enabled cross-OS cookie and credential portability (`--disable-encryption`) with clean baseline profile seeding and zero `about:blank` launch regressions.
- Built-in local authenticating `local-socks-relay` / `proxy-tunnel` for seamless HTTP, HTTPS, SOCKS4, and SOCKS5 credentialed proxy routing with cleanup on rapid Start/Stop cancellation or crash.
- Chrome >= 135 runtime proxy preferences synchronization, starter bookmarks/New Tab shortcuts, and graceful session shutdown/restore preservation.
- Hardened Local Automation REST API ownership verification (`/api/v1/profile/stop`, `/browser/stop`, `/profiles/bulk-delete`) and `validateLaunchArguments()` forbidden-flag sanitization.

## [v1.6.0] — 2026-11-30
- 100% PostgreSQL Cloud Gateway authority, rate limiting, dead-code/IPC parity cleanup, Starter/Growth/Ultimate plan alignment, Admin Feature Flags & Kill Switch, hardened Auto-Updater, and Real-Time Crash Telemetry.
