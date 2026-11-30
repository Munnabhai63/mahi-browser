export function getOwnerAdminTemplateHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow, noarchive, nosnippet">
  <title>MAHI — Owner Zone Console</title>
  <link rel="stylesheet" href="/admin-assets/admin.css">
</head>
<body class="bg-slate-950 text-slate-100 min-h-screen flex flex-col antialiased">
  <!-- Top Navigation Bar -->
  <header class="h-16 border-b border-slate-800 bg-slate-900/80 backdrop-blur px-6 flex items-center justify-between">
    <div class="flex items-center space-x-3">
      <div class="w-9 h-9 rounded-xl bg-gradient-to-tr from-purple-600 to-indigo-600 flex items-center justify-center text-white font-black text-sm shadow-lg shadow-purple-500/20">
        👑
      </div>
      <div>
        <div class="flex items-center space-x-2">
          <h1 class="text-sm font-bold tracking-tight text-white">MAHI OWNER ZONE</h1>
          <span class="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-purple-500/20 text-purple-300 border border-purple-500/30">RESTRICTED</span>
        </div>
        <p class="text-[10px] text-slate-400">RFC 6238 Step-Up Protected Entitlement Console</p>
      </div>
    </div>
    <div class="flex items-center space-x-4">
      <div class="flex items-center space-x-2 bg-slate-800/80 px-3 py-1.5 rounded-xl border border-slate-700/60">
        <span class="text-[10px] text-slate-400 uppercase font-semibold">Admin Key:</span>
        <input type="password" id="owner-admin-secret" value="" placeholder="Admin Secret" class="bg-transparent text-white font-mono text-xs focus:outline-none w-32">
      </div>
      <button type="button" id="lock-console-btn" class="px-3.5 py-1.5 bg-rose-900/30 hover:bg-rose-900/50 text-rose-300 border border-rose-700/50 rounded-xl text-xs font-bold transition flex items-center space-x-1.5">
        <span>🔒</span>
        <span>Lock Console</span>
      </button>
      <a href="/admin" class="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-bold transition">
        ← Back to Admin
      </a>
    </div>
  </header>

  <!-- Step 2: Owner Console Grid with Integrated Step-Up Session Gate -->
  <main id="owner-console-panel" class="flex-1 overflow-y-auto p-6 max-w-7xl w-full mx-auto space-y-6 custom-scroll">
    <div class="flex items-center justify-between pb-4 border-b border-slate-800">
      <div>
        <h2 class="text-lg font-bold text-white flex items-center space-x-2">
          <span>👑</span>
          <span>Privileged Owner Console</span>
        </h2>
        <p class="text-xs text-slate-400">Direct manual entitlements, plan management, and account enforcement</p>
      </div>
      <div id="owner-session-badge" class="flex items-center space-x-2 text-xs font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/20 px-3 py-1.5 rounded-xl">
        <span class="w-2 h-2 rounded-full bg-amber-400"></span>
        <span>Checking Owner Session...</span>
      </div>
    </div>

    <!-- Owner Step-Up Session & TOTP Verification Card (Always Accessible) -->
    <section id="owner-session-card" class="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div class="space-y-1">
          <h3 class="text-sm font-bold text-white flex items-center space-x-2">
            <span>🔐</span>
            <span>Owner Step-Up Session (RFC 6238 TOTP)</span>
          </h3>
          <p id="owner-session-desc" class="text-xs text-slate-400">
            Verify your 6-digit Authenticator code once to unlock Grant, Revoke, Plan, and Enforcement operations for 30 minutes.
          </p>
        </div>
        <button type="button" id="refresh-owner-session-btn" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-bold transition self-start">
          ↻ Refresh Status
        </button>
      </div>

      <!-- State A: TOTP Configured & Session Locked -->
      <div id="owner-totp-verify-box" class="hidden pt-3 border-t border-slate-800 space-y-3">
        <div class="flex flex-col md:flex-row items-stretch md:items-center gap-3">
          <div class="flex-1">
            <label for="totp-input" class="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
              6-Digit Authenticator Code
            </label>
            <input type="text" id="totp-input" maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="123456"
              class="w-full md:w-64 text-center font-mono text-xl tracking-[0.4em] py-2 px-4 bg-slate-950 border border-slate-700 focus:border-purple-500 rounded-xl text-white outline-none transition">
          </div>
          <button type="button" id="verify-btn" class="px-5 py-2.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white rounded-xl text-xs font-bold shadow-lg shadow-purple-500/20 transition self-end">
            Verify & Unlock Session (30m)
          </button>
        </div>
        <div id="auth-error-msg" class="hidden p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-semibold"></div>
      </div>

      <!-- State B: Owner TOTP Secret Not Yet Configured -->
      <div id="owner-totp-setup-box" class="hidden pt-3 border-t border-slate-800 space-y-3">
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl">
          <div class="text-xs text-amber-200">
            <strong>TOTP Setup Needed:</strong> No <code>MAHI_OWNER_TOTP_SECRET</code> is configured on this server yet. Generate a Base32 setup key and confirm it with your Authenticator app.
          </div>
          <button type="button" id="begin-totp-setup-btn" class="px-4 py-2 bg-purple-600 hover:bg-purple-500 text-white rounded-xl text-xs font-bold transition whitespace-nowrap">
            Generate Setup Key
          </button>
        </div>

        <div id="totp-setup-details" class="hidden space-y-3 bg-slate-950 border border-slate-800 rounded-xl p-4">
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label for="totp-setup-secret" class="block text-[11px] font-semibold text-slate-400 mb-1">1. Manual Setup Key (Base32 · SHA1 · 30s)</label>
              <div class="flex items-center space-x-2">
                <input type="text" id="totp-setup-secret" readonly class="flex-1 font-mono text-xs bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-emerald-300 select-all outline-none">
                <button type="button" id="copy-setup-secret-btn" class="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-xs font-bold">Copy</button>
              </div>
            </div>
            <div>
              <label for="totp-setup-uri" class="block text-[11px] font-semibold text-slate-400 mb-1">2. otpauth:// URI (Authenticator Apps)</label>
              <div class="flex items-center space-x-2">
                <input type="text" id="totp-setup-uri" readonly class="flex-1 font-mono text-xs bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-300 select-all outline-none">
                <button type="button" id="copy-setup-uri-btn" class="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-xs font-bold">Copy</button>
              </div>
            </div>
          </div>

          <div class="flex flex-col md:flex-row items-stretch md:items-end gap-3">
            <div class="flex-1">
              <label for="totp-setup-confirm-code" class="block text-[11px] font-semibold text-slate-400 mb-1">3. Enter 6-Digit Code from Authenticator to Activate</label>
              <input type="text" id="totp-setup-confirm-code" maxlength="6" inputmode="numeric" placeholder="123456"
                class="w-full md:w-56 text-center font-mono text-lg tracking-[0.4em] py-2 px-3 bg-slate-900 border border-slate-700 focus:border-emerald-500 rounded-xl text-white outline-none">
            </div>
            <button type="button" id="confirm-totp-setup-btn" class="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition">
              Confirm & Activate TOTP
            </button>
          </div>
          <p class="text-[11px] text-slate-400">
            Save <code id="totp-setup-env" class="text-emerald-300 font-mono"></code> in server <code>.env</code> so this Authenticator key persists across container restarts.
          </p>
        </div>

        <div id="totp-setup-msg" class="hidden p-3 rounded-xl text-xs font-semibold"></div>
      </div>

      <!-- State C: Session Unlocked & Active -->
      <div id="owner-totp-active-box" class="hidden pt-3 border-t border-slate-800 flex items-center justify-between gap-3">
        <div class="text-xs text-emerald-300 font-semibold flex items-center space-x-2">
          <span>✓</span>
          <span>Owner session active (30-minute RFC 6238 cookie). All privileged operations below are ready.</span>
        </div>
        <button type="button" id="lock-session-btn" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-bold transition">
          Lock Session
        </button>
      </div>
    </section>

    <!-- Privileged Action Cards Grid -->
    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">

      <!-- CARD 1: Grant Premium -->
      <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 space-y-4 shadow-xl">
        <div class="flex items-center justify-between pb-3 border-b border-slate-800">
          <h3 class="text-sm font-bold text-white flex items-center space-x-2">
            <span class="text-emerald-400">👑</span>
            <span>Grant Premium License</span>
          </h3>
          <span class="text-[10px] uppercase font-bold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">Active</span>
        </div>

        <div class="space-y-3">
          <div>
            <label for="grant-user-search" class="block text-[11px] font-semibold text-slate-400 mb-1">Target User</label>
            <div class="relative">
              <input type="text" id="grant-user-search" data-search-context="grant" placeholder="Search user by email or ID..."
                class="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white outline-none">
              <div id="grant-search-results" class="hidden absolute left-0 right-0 top-full mt-1 bg-slate-900 border border-slate-700 rounded-xl max-h-48 overflow-y-auto z-20 shadow-2xl custom-scroll"></div>
            </div>
            <div id="grant-selected-badge" class="hidden mt-2 p-2 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-xs text-emerald-300 flex items-center justify-between">
              <span id="grant-selected-text"></span>
              <button type="button" data-clear-context="grant" class="text-slate-400 hover:text-white">✕</button>
            </div>
            <input type="hidden" id="grant-user-id">
          </div>

          <div>
            <label for="grant-plan-id" class="block text-[11px] font-semibold text-slate-400 mb-1">Commercial Plan</label>
            <select id="grant-plan-id" class="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white outline-none"></select>
          </div>

          <div>
            <label for="grant-duration" class="block text-[11px] font-semibold text-slate-400 mb-1">Duration</label>
            <select id="grant-duration" class="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white outline-none">
              <option value="30_DAYS">1 Month (30 Days — Starter)</option>
              <option value="180_DAYS" selected>6 Months (180 Days — Growth)</option>
              <option value="1_YEAR">1 Year (365 Days — Ultimate)</option>
              <option value="90_DAYS">90 Days (Quarterly)</option>
              <option value="LIFETIME">Lifetime Access</option>
              <option value="CUSTOM">Custom Date</option>
            </select>
            <input type="datetime-local" id="grant-custom-date" class="hidden mt-2 w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none">
          </div>

          <div>
            <label for="grant-reason" class="block text-[11px] font-semibold text-slate-400 mb-1">Reason / Notes (Optional)</label>
            <input type="text" id="grant-reason" placeholder="e.g. VIP sponsor, enterprise gift"
              class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none">
          </div>

          <button type="button" id="grant-execute-btn" class="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-emerald-500/10">
            Grant Premium License
          </button>

          <div id="grant-status-msg" class="hidden text-xs p-3 rounded-xl"></div>
        </div>
      </div>

      <!-- CARD 2: Remove Premium -->
      <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 space-y-4 shadow-xl">
        <div class="flex items-center justify-between pb-3 border-b border-slate-800">
          <h3 class="text-sm font-bold text-white flex items-center space-x-2">
            <span class="text-rose-400">❌</span>
            <span>Remove Premium Entitlement</span>
          </h3>
          <span class="text-[10px] uppercase font-bold text-rose-400 bg-rose-500/10 px-2 py-0.5 rounded border border-rose-500/20">Revoke</span>
        </div>

        <div class="space-y-3">
          <div>
            <label for="remove-user-search" class="block text-[11px] font-semibold text-slate-400 mb-1">Target User</label>
            <div class="relative">
              <input type="text" id="remove-user-search" data-search-context="remove" placeholder="Search user by email or ID..."
                class="w-full bg-slate-950 border border-slate-800 focus:border-rose-500 rounded-xl px-3 py-2 text-xs text-white outline-none">
              <div id="remove-search-results" class="hidden absolute left-0 right-0 top-full mt-1 bg-slate-900 border border-slate-700 rounded-xl max-h-48 overflow-y-auto z-20 shadow-2xl custom-scroll"></div>
            </div>
            <div id="remove-selected-badge" class="hidden mt-2 p-2 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-300 flex items-center justify-between">
              <span id="remove-selected-text"></span>
              <button type="button" data-clear-context="remove" class="text-slate-400 hover:text-white">✕</button>
            </div>
            <input type="hidden" id="remove-user-id">
          </div>

          <div>
            <label for="remove-license-id" class="block text-[11px] font-semibold text-slate-400 mb-1">License ID (Optional)</label>
            <input type="text" id="remove-license-id" placeholder="Leave blank to revoke all active licenses"
              class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none">
          </div>

          <div>
            <label for="remove-reason" class="block text-[11px] font-semibold text-slate-400 mb-1">Reason (Optional)</label>
            <input type="text" id="remove-reason" placeholder="e.g. Terms violation, chargeback"
              class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none">
          </div>

          <button type="button" id="remove-execute-btn" class="w-full py-2.5 bg-rose-600 hover:bg-rose-500 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-rose-500/10">
            Revoke Entitlement & Reset to Free
          </button>

          <div id="remove-status-msg" class="hidden text-xs p-3 rounded-xl"></div>
        </div>
      </div>

      <!-- CARD 3: Upgrade / Downgrade Plan -->
      <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 space-y-4 shadow-xl">
        <div class="flex items-center justify-between pb-3 border-b border-slate-800">
          <h3 class="text-sm font-bold text-white flex items-center space-x-2">
            <span class="text-sky-400">⚡</span>
            <span>Set Plan (Upgrade / Downgrade)</span>
          </h3>
          <span class="text-[10px] uppercase font-bold text-sky-400 bg-sky-500/10 px-2 py-0.5 rounded border border-sky-500/20">Plan Sync</span>
        </div>

        <div class="space-y-3">
          <div>
            <label for="setplan-user-search" class="block text-[11px] font-semibold text-slate-400 mb-1">Target User</label>
            <div class="relative">
              <input type="text" id="setplan-user-search" data-search-context="setplan" placeholder="Search user by email or ID..."
                class="w-full bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-xl px-3 py-2 text-xs text-white outline-none">
              <div id="setplan-search-results" class="hidden absolute left-0 right-0 top-full mt-1 bg-slate-900 border border-slate-700 rounded-xl max-h-48 overflow-y-auto z-20 shadow-2xl custom-scroll"></div>
            </div>
            <div id="setplan-selected-badge" class="hidden mt-2 p-2 bg-sky-500/10 border border-sky-500/30 rounded-xl text-xs text-sky-300 flex items-center justify-between">
              <span id="setplan-selected-text"></span>
              <button type="button" data-clear-context="setplan" class="text-slate-400 hover:text-white">✕</button>
            </div>
            <input type="hidden" id="setplan-user-id">
          </div>

          <div>
            <label for="setplan-plan-id" class="block text-[11px] font-semibold text-slate-400 mb-1">New Target Plan</label>
            <select id="setplan-plan-id" class="w-full bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-xl px-3 py-2 text-xs text-white outline-none"></select>
          </div>

          <div>
            <label for="setplan-reason" class="block text-[11px] font-semibold text-slate-400 mb-1">Reason (Optional)</label>
            <input type="text" id="setplan-reason" placeholder="e.g. Plan upgrade request"
              class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none">
          </div>

          <button type="button" id="setplan-execute-btn" class="w-full py-2.5 bg-sky-600 hover:bg-sky-500 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-sky-500/10">
            Update User Plan
          </button>

          <div id="setplan-status-msg" class="hidden text-xs p-3 rounded-xl"></div>
        </div>
      </div>

      <!-- CARD 4: Account Enforcement (Suspend / Resume / Ban / Unban) -->
      <div class="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 space-y-4 shadow-xl">
        <div class="flex items-center justify-between pb-3 border-b border-slate-800">
          <h3 class="text-sm font-bold text-white flex items-center space-x-2">
            <span class="text-amber-400">🛡️</span>
            <span>Account Enforcement</span>
          </h3>
          <span class="text-[10px] uppercase font-bold text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20">Security</span>
        </div>

        <div class="space-y-3">
          <div>
            <label for="enforce-user-search" class="block text-[11px] font-semibold text-slate-400 mb-1">Target User</label>
            <div class="relative">
              <input type="text" id="enforce-user-search" data-search-context="enforce" placeholder="Search user by email or ID..."
                class="w-full bg-slate-950 border border-slate-800 focus:border-amber-500 rounded-xl px-3 py-2 text-xs text-white outline-none">
              <div id="enforce-search-results" class="hidden absolute left-0 right-0 top-full mt-1 bg-slate-900 border border-slate-700 rounded-xl max-h-48 overflow-y-auto z-20 shadow-2xl custom-scroll"></div>
            </div>
            <div id="enforce-selected-badge" class="hidden mt-2 p-2 bg-amber-500/10 border border-amber-500/30 rounded-xl text-xs text-amber-300 flex items-center justify-between">
              <span id="enforce-selected-text"></span>
              <button type="button" data-clear-context="enforce" class="text-slate-400 hover:text-white">✕</button>
            </div>
            <input type="hidden" id="enforce-user-id">
            <input type="hidden" id="enforce-user-email">
          </div>

          <div>
            <label for="enforce-action" class="block text-[11px] font-semibold text-slate-400 mb-1">Action</label>
            <select id="enforce-action" class="w-full bg-slate-950 border border-slate-800 focus:border-amber-500 rounded-xl px-3 py-2 text-xs text-white outline-none">
              <option value="suspend">Suspend Account (Lock logins & deactivate devices)</option>
              <option value="resume">Resume Account (Reactivate logins)</option>
              <option value="ban">Ban Account (Permanent mass-revoke & blacklist)</option>
              <option value="unban">Unban Account (Reactivate logins; licenses stay revoked)</option>
            </select>
          </div>

          <div id="enforce-confirm-container" class="p-3 bg-rose-950/40 border border-rose-800/50 rounded-xl space-y-1">
            <label for="enforce-confirm-input" class="block text-[11px] font-bold text-rose-300">Typed Confirmation Required</label>
            <p class="text-[10px] text-slate-400">Type the exact email of the target user to confirm destructive action:</p>
            <input type="text" id="enforce-confirm-input" placeholder="Type user email to confirm"
              class="w-full bg-slate-950 border border-rose-700/60 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none">
          </div>

          <div>
            <label for="enforce-reason" class="block text-[11px] font-semibold text-slate-400 mb-1">Reason (Optional)</label>
            <input type="text" id="enforce-reason" placeholder="e.g. Chargeback fraud, security abuse"
              class="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white outline-none">
          </div>

          <button type="button" id="enforce-execute-btn" class="w-full py-2.5 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-bold transition shadow-lg shadow-amber-500/10">
            Execute Enforcement Action
          </button>

          <div id="enforce-status-msg" class="hidden text-xs p-3 rounded-xl"></div>
        </div>
      </div>

      <!-- CARD 5: Emergency System Kill Switch -->
      <section id="owner-kill-switch-card" class="md:col-span-2 mahi-danger-card border border-slate-800 rounded-2xl p-6 space-y-4 shadow-xl">
        <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div>
            <h3 class="text-sm font-bold text-white flex items-center space-x-2">
              <span class="text-rose-400">🚨</span>
              <span>Emergency Kill Switch</span>
            </h3>
            <p class="text-[11px] text-slate-400 mt-0.5">
              Immediately freeze new commercial checkouts, payment submissions/webhooks, license activations, trials, and cloud sync (HTTP 503 Maintenance).
            </p>
          </div>
          <div class="flex items-center space-x-2">
            <span id="kill-switch-status-badge" class="px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase bg-slate-800 text-slate-300 border border-slate-800">
              LOCKED
            </span>
            <button type="button" id="kill-switch-refresh-btn" class="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold transition">
              ↻ Refresh
            </button>
          </div>
        </div>

        <div id="kill-switch-banner" class="p-3.5 rounded-xl mahi-warn-banner text-xs font-semibold">
          Verify your 6-digit Authenticator code above to inspect live status or toggle the Emergency Kill Switch.
        </div>

        <div id="kill-switch-env-warning" class="hidden p-3 rounded-xl mahi-danger-banner text-xs font-semibold"></div>

        <div id="kill-switch-meta" class="text-[11px] text-slate-400 font-mono">
          Source: Locked · Waiting for Owner TOTP unlock
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
          <div>
            <label for="kill-switch-reason" class="block text-[11px] font-semibold text-slate-400 mb-1">
              Incident Reason / Operational Note
            </label>
            <input type="text" id="kill-switch-reason" placeholder="e.g. Payment gateway outage or incident containment"
              class="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white outline-none">
          </div>

          <div class="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-3">
            <label for="kill-switch-confirm-checkbox" class="flex items-center space-x-2.5 text-xs text-slate-200 cursor-pointer">
              <input type="checkbox" id="kill-switch-confirm-checkbox" disabled class="rounded accent-emerald-600">
              <span id="kill-switch-confirm-label" class="font-semibold">Confirm Emergency Kill Switch state change</span>
            </label>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span class="text-[11px] text-slate-400">
            Explicit confirmation checkbox is required before every toggle to prevent accidental outages.
          </span>
          <button type="button" id="kill-switch-execute-btn" disabled class="px-5 py-2.5 rounded-xl text-xs font-bold transition shadow-lg mahi-owner-btn mahi-btn-danger">
            Enable Emergency Kill Switch
          </button>
        </div>

        <div id="kill-switch-status-msg" class="hidden text-xs p-3 rounded-xl"></div>
      </section>

    </div>
  </main>

  <!-- One-Time License Key Display Modal -->
  <div id="key-modal" class="hidden fixed inset-0 bg-slate-950/80 backdrop-blur z-50 flex items-center justify-center p-4">
    <div class="bg-slate-900 border border-slate-800 rounded-3xl max-w-lg w-full p-6 space-y-5 shadow-2xl">
      <div class="flex items-center space-x-3">
        <div class="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-xl">
          🔑
        </div>
        <div>
          <h3 class="text-base font-bold text-white">License Key (Shown ONCE)</h3>
          <p class="text-xs text-slate-400">Directly copy and provide this key to the user</p>
        </div>
      </div>

      <div class="space-y-2">
        <div class="relative">
          <input type="text" id="modal-key-display" readonly
            class="w-full font-mono text-center text-sm font-bold bg-slate-950 border border-emerald-500/40 text-emerald-400 rounded-2xl py-3 px-4 select-all outline-none">
        </div>
        <button type="button" id="modal-copy-btn" class="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition shadow flex items-center justify-center space-x-1.5">
          <span>📋</span>
          <span>Copy License Key</span>
        </button>
      </div>

      <div class="p-3 bg-rose-500/10 border border-rose-500/30 rounded-2xl space-y-1">
        <div class="text-[11px] font-bold text-rose-400 flex items-center space-x-1.5">
          <span>⚠️</span>
          <span>Security Notice: One-Time Display Only</span>
        </div>
        <p class="text-[10px] text-rose-300 leading-relaxed">
          This raw cryptographic key is NEVER saved to the database or printed in server logs. Once this dialog is closed, the raw key cannot be retrieved.
        </p>
      </div>

      <button type="button" id="modal-done-btn" class="w-full py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold transition">
        Done
      </button>
    </div>
  </div>

  <script src="/admin-assets/owner-admin.js" defer></script>
</body>
</html>`;
}
