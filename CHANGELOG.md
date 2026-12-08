# Changelog

All notable releases and engineering upgrades to **MAHI Browser** are documented in this file.

## [v1.8.0] — 2026-12-08

### Added
- Added SOCKS5 `UDP_ASSOCIATE` + STUN and HTTP/HTTPS MASQUE `CONNECT-UDP-BIND` QUIC reachability probing (`proxy-udp-probe.ts`, `proxy-test-service.ts`), dynamic runtime `--enable-quic` / `--disable-quic` switching, automatic `disable_non_proxied_udp` WebRTC tightening on TCP-only proxies/relays, and live `UDP/QUIC` status badges across proxy and profile views.
- Added Cross-OS / Cross-PC Windows DPAPI `v10` cookie and credential re-sealing (`chromium-os-crypt.ts`) for Cloud Sync archives and delta sync (`mahi-portable-secrets.json` inside encrypted payloads, stripped `os_crypt` in memory on export and re-sealed on target restore while leaving `v20` App-Bound rows untouched), plus real async cookie decryption/export (`cookie-service.ts`).
- Added non-blocking Widevine CDM runtime staging (`widevine-stager.ts`) from local Chrome/Edge/cache directories with verified Google Omaha v4 CRX3 fallback (`Cr24` validation, SHA-256 verification, and 5-hour `.checked` cooldown).
- Added Desktop Host-Monitor Screen Clamping (`clampDesktopScreenToHostDisplay()`) so oversized spoofed desktop resolutions fit the physical host display cleanly without altering stored profile records or touching Mobile/Android profiles.
- Added Chromium `meta_info`-tagged (`mahi_owned`, `mahi_id`) non-destructive starter bookmark merging (`starter-profile-presets.ts`) preserving user personal bookmarks and deletions across launches.
- Added ETag (`If-None-Match`) single-manifest engine update polling (`checkEngineManifestUpdate()`) with atomic `.old` rollback swaps (`swapStagedEngineDirectory()`).

### Changed
- Aligned Desktop Windows/macOS/Linux `Sec-CH-UA-Platform-Version` generation with Chrome's official release contract (`settleClientHintPlatformVersion()`) and cleaned legacy `'about:blank'` fingerprint generator defaults.

## [v1.7.4] — 2026-12-07

### Fixed
- Fixed YouTube Ad clicks failing to open or navigate in a second tab by resolving the CDP auto-attach popup deadlock (`Runtime.runIfWaitingForDebugger` in `cdp-attach-helper.ts`) and enabling `popups = 1` in `Default/Preferences` and `dom.disable_open_during_load = false` in Camoufox/Firefox profiles.
- Fixed Mobile/Android touch emulation by switching Chromium args to `--touch-events=enabled` and applying CDP `Emulation.setTouchEmulationEnabled` on DOM targets (`page` / `iframe`) so mobile ad CTAs and touch interactions work natively.

## [v1.7.3] — 2026-12-06

### Stability & Session Persistence Hotfix (Desktop & Mobile/Android)
- Fixed Google/Gmail auto-logout across Desktop and Mobile/Android profiles by restoring native Windows DPAPI v10 AES-256-GCM cookie persistence (`--disable-encryption` is no longer forced by default and remains opt-in for portable cross-OS cookie transfer), while hardening `prepareCleanProfilePreferences()` so `Local State` `os_crypt` and malformed existing preference files are never overwritten.
- Fixed Android `clientHints.platformVersion` determinism (eliminating Linux `'6.5.0'` fallback in favor of `'14.0.0'`/`'13.0.0'`), ensured Android presets and profiles preserve coherent User-Agent/Client Hints/GPU signals across restarts, and anchored stealth seed derivation to immutable `profile.id`.
- Upgraded profile shutdown to a 3-stage Graceful Exit sequence (`CDP Browser.close` -> `WM_CLOSE`/`SIGTERM` -> `SingletonLock` release wait before any force-kill fallback) so Chromium cleanly flushes `Default/Network/Cookies-wal` and session state before marking profiles `STOPPED` or triggering cloud sync.

## [v1.7.2] — 2026-12-05

### Universal Smart Proxy Paste & All-Protocol Proxy Support
- Added single-source `parseUniversalProxyString` in `10_CONFIG/shared/utils/proxy-parser.ts` with instant `onPaste` auto-fill across all proxy inputs (`Host/IP`, Quick Proxy Popover, 7-Tab `Edit Browser Profile -> Proxy`, `Proxies` Add/Bulk Import, and Mobile Profiles), supporting `ip:port`, `ip:port:user:pass` (including `:` or `@` in passwords), `user:pass@ip:port`, `ip:port@user:pass`, `user:pass:ip:port`, full URIs (`http://`, `https://`, `socks4://`, `socks4a://`, `socks5://`, `socks5h://`, `socks://`), whitespace/tab/semicolon/pipe delimiters, and bracketed IPv6 (`[2001:db8::1]:8080`).
- Implemented automatic protocol fallback detection (`HTTP` -> `SOCKS5` -> `HTTPS` -> `SOCKS4`) in `proxy-test-service.ts` and `proxy-service.ts` when scheme is omitted, fast-stopping on terminal errors (`CONNECTION_REFUSED`, `DNS_FAILURE`, `AUTHENTICATION_FAILED`) and persisting/updating `detectedProtocol` automatically.
- Completed all-protocol relay parity (`HTTP`, `HTTPS`, `SOCKS4`, `SOCKS5`, with and without auth) with zero auth popups and zero warning banners: fixed `SOCKS4` handshake `socksVersion: 4` & HTTPS Basic auth formatting, routed all `socks4`/`socks5` profiles through `local-socks-relay` and `https`/auth-`http` through `proxy-tunnel`, added `SOCKS4` + Check/Auto-Detect controls in `ProxyManager` & `EditProfilePrimaryTabs`, and verified via `proxy-universal-all-protocol.test.ts`.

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
