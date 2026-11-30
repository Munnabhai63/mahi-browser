(() => {
  const DEFAULT_SYNCED_PLANS = [
    {
      id: 'mahi_starter',
      name: 'Starter',
      tier: 'PRO',
      termLabel: '1 Month',
      defaultDurationType: '30_DAYS',
      priceInr: 599,
      priceUsd: 9,
      limits: { maxProfiles: 25, maxDevices: 1, maxConcurrentRunning: 3 },
      isFree: false,
    },
    {
      id: 'mahi_growth',
      name: 'Growth',
      tier: 'PRO',
      termLabel: '6 Months',
      defaultDurationType: '180_DAYS',
      priceInr: 999,
      priceUsd: 15,
      limits: { maxProfiles: 100, maxDevices: 1, maxConcurrentRunning: 10 },
      isFree: false,
    },
    {
      id: 'mahi_ultimate',
      name: 'Ultimate',
      tier: 'BUSINESS',
      termLabel: '1 Year',
      defaultDurationType: '1_YEAR',
      priceInr: 1499,
      priceUsd: 24,
      limits: { maxProfiles: 1000000, maxDevices: 2, maxConcurrentRunning: 25 },
      isFree: false,
    },
    {
      id: 'plan_free',
      name: 'Free Trial',
      tier: 'FREE',
      termLabel: 'Free Forever',
      defaultDurationType: '30_DAYS',
      priceInr: 0,
      priceUsd: 0,
      limits: { maxProfiles: 15, maxDevices: 1, maxConcurrentRunning: 2 },
      isFree: true,
    },
  ];
  let cachedPlans = [...DEFAULT_SYNCED_PLANS];
  let initialized = false;
  let adminKeyRefreshTimer = null;
  let ownerSessionUnlocked = false;
  let killSwitchState = null;
  const searchDebounceTimers = {};
  const selectedUsers = {};
  const searchUserCache = {};

  function formatPlanOptionLabel(p) {
    const id = p.id || p.planId;
    const name = p.name || p.displayName || id;
    const tier = p.tier || (id === 'plan_free' || id === 'free' ? 'FREE' : id === 'mahi_ultimate' ? 'BUSINESS' : 'PRO');
    const maxProfiles = p.limits?.maxProfiles ?? p.profileLimit ?? 0;
    const profileText = maxProfiles >= 1000000 ? 'Unlimited Profiles' : `${maxProfiles} Profiles`;
    const devices = p.limits?.maxDevices ?? p.seatLimit ?? 1;
    const deviceText = `${devices} Device${devices === 1 ? '' : 's'}`;
    const priceInr = p.priceInr ?? p.priceAnnual ?? (p.annualPricePaise ? Math.round(p.annualPricePaise / 100) : 0);
    const priceUsd = p.priceUsd ?? (id === 'mahi_starter' ? 9 : id === 'mahi_growth' ? 15 : id === 'mahi_ultimate' ? 24 : 0);
    const term = p.termLabel || (id === 'mahi_starter' ? '1 Month' : id === 'mahi_growth' ? '6 Months' : id === 'mahi_ultimate' ? '1 Year' : 'Free');
    const pricePart = p.isFree || tier === 'FREE' ? '₹0' : `₹${Number(priceInr).toLocaleString('en-IN')} / $${priceUsd} · ${term}`;
    return `${name} (${tier}) — ${pricePart} · ${profileText}, ${deviceText}`;
  }

  function setSessionBadge(kind, label) {
    const badge = document.getElementById('owner-session-badge');
    if (!badge) return;
    if (kind === 'active') {
      badge.className = 'flex items-center space-x-2 text-xs font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-xl';
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span>${escapeHtml(label)}</span>`;
    } else if (kind === 'setup') {
      badge.className = 'flex items-center space-x-2 text-xs font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/20 px-3 py-1.5 rounded-xl';
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400"></span><span>${escapeHtml(label)}</span>`;
    } else {
      badge.className = 'flex items-center space-x-2 text-xs font-semibold text-purple-300 bg-purple-500/10 border border-purple-500/30 px-3 py-1.5 rounded-xl';
      badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse"></span><span>${escapeHtml(label)}</span>`;
    }
  }

  function focusTotpPrompt(errorMessage) {
    const card = document.getElementById('owner-session-card');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const verifyBox = document.getElementById('owner-totp-verify-box');
    const setupBox = document.getElementById('owner-totp-setup-box');
    if (verifyBox && !verifyBox.classList.contains('hidden')) {
      const errorDiv = document.getElementById('auth-error-msg');
      if (errorDiv && errorMessage) {
        errorDiv.classList.remove('hidden');
        errorDiv.textContent = errorMessage;
      }
      document.getElementById('totp-input')?.focus();
    } else if (setupBox && !setupBox.classList.contains('hidden')) {
      document.getElementById('begin-totp-setup-btn')?.focus();
    }
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getAdminSecret() {
    const secretInput = document.getElementById('owner-admin-secret');
    let val = secretInput ? secretInput.value.trim() : '';
    if (val) {
      try {
        sessionStorage.setItem('mahi_admin_secret', val);
        localStorage.setItem('mahi_admin_secret', val);
      } catch {
        void 0; /* browser storage blocked */
      }
      return val;
    }
    try {
      val = localStorage.getItem('mahi_admin_secret') || sessionStorage.getItem('mahi_admin_secret') || '';
      if (val) {
        if (secretInput && !secretInput.value) secretInput.value = val;
        return val;
      }
    } catch {
      void 0; /* browser storage blocked */
    }
    return '';
  }

  async function ownerFetch(url, options = {}) {
    const adminSecret = getAdminSecret();
    const headers = {
      'Content-Type': 'application/json',
      'X-Admin-Secret': adminSecret,
      ...(options.headers || {}),
    };
    try {
      const res = await fetch(url, { ...options, headers, credentials: 'same-origin' });
      if (res.status === 204) return { success: true, status: 204 };
      return await res.json();
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function refreshOwnerSessionStatus() {
    const verifyBox = document.getElementById('owner-totp-verify-box');
    const setupBox = document.getElementById('owner-totp-setup-box');
    const activeBox = document.getElementById('owner-totp-active-box');
    const desc = document.getElementById('owner-session-desc');

    const res = await ownerFetch('/api/v1/admin/owner/session');
    if (!res.success) {
      ownerSessionUnlocked = false;
      killSwitchState = null;
      renderKillSwitchLocked();
      verifyBox?.classList.remove('hidden');
      setupBox?.classList.add('hidden');
      activeBox?.classList.add('hidden');
      setSessionBadge('locked', 'Enter Admin Key Above');
      if (desc) {
        desc.textContent =
          'Enter your Admin Key in the top-right bar first, then enter your 6-digit Authenticator code to unlock.';
      }
      return;
    }

    if (!res.configured) {
      ownerSessionUnlocked = false;
      killSwitchState = null;
      renderKillSwitchLocked();
      verifyBox?.classList.add('hidden');
      setupBox?.classList.remove('hidden');
      activeBox?.classList.add('hidden');
      setSessionBadge('setup', 'Owner TOTP Setup Required');
      if (desc) {
        desc.textContent =
          'Owner Authenticator (TOTP) is not configured yet. Generate a setup key below and confirm with a 6-digit code.';
      }
      return;
    }

    setupBox?.classList.add('hidden');
    if (res.authenticated) {
      ownerSessionUnlocked = true;
      verifyBox?.classList.add('hidden');
      activeBox?.classList.remove('hidden');
      setSessionBadge('active', 'Owner Session Active');
      if (desc) {
        desc.textContent =
          'TOTP step-up verified. All manual grants, revocations, plan changes, enforcement, and kill-switch controls are unlocked.';
      }
      await loadKillSwitchStatus();
    } else {
      ownerSessionUnlocked = false;
      killSwitchState = null;
      renderKillSwitchLocked();
      verifyBox?.classList.remove('hidden');
      activeBox?.classList.add('hidden');
      setSessionBadge('locked', 'Locked — TOTP Required');
      if (desc) {
        desc.textContent =
          'Enter your 6-digit Google Authenticator code below to unlock privileged Owner operations for 30 minutes.';
      }
    }
  }

  async function submitVerifyTotp() {
    const codeInput = document.getElementById('totp-input');
    const errorDiv = document.getElementById('auth-error-msg');
    const verifyBtn = document.getElementById('verify-btn');
    const code = codeInput ? codeInput.value.trim() : '';

    if (errorDiv) {
      errorDiv.classList.add('hidden');
      errorDiv.textContent = '';
    }

    if (!/^\d{6}$/.test(code)) {
      if (errorDiv) {
        errorDiv.classList.remove('hidden');
        errorDiv.textContent = 'Please enter a valid 6-digit verification code.';
      }
      return;
    }

    if (verifyBtn) {
      verifyBtn.disabled = true;
      verifyBtn.textContent = 'Verifying...';
    }

    const res = await ownerFetch('/api/v1/admin/owner/verify', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });

    if (verifyBtn) {
      verifyBtn.disabled = false;
      verifyBtn.textContent = 'Verify & Unlock Session (30m)';
    }

    if (res.success) {
      if (codeInput) codeInput.value = '';
      await refreshOwnerSessionStatus();
      await loadPricingCatalog();
    } else if (errorDiv) {
      errorDiv.classList.remove('hidden');
      errorDiv.textContent =
        res.error === 'Not found.'
          ? 'Enter your valid Admin Key in the top-right bar first, then verify your 6-digit TOTP code.'
          : res.error || 'Verification failed. Invalid or expired code.';
    }
  }

  async function beginTotpSetup() {
    const msg = document.getElementById('totp-setup-msg');
    const btn = document.getElementById('begin-totp-setup-btn');
    if (msg) msg.classList.add('hidden');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Generating...';
    }
    const res = await ownerFetch('/api/v1/admin/owner/setup', {
      method: 'POST',
      body: JSON.stringify({ step: 'begin' }),
    });
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Generate Setup Key';
    }
    if (!res.success) {
      if (msg) {
        msg.className = 'p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-semibold';
        msg.textContent = res.error || 'Failed to generate setup key.';
      }
      return;
    }
    const secretEl = document.getElementById('totp-setup-secret');
    const uriEl = document.getElementById('totp-setup-uri');
    const envEl = document.getElementById('totp-setup-env');
    if (secretEl) secretEl.value = res.secret || '';
    if (uriEl) uriEl.value = res.otpauthUri || '';
    if (envEl) envEl.textContent = `MAHI_OWNER_TOTP_SECRET=${res.secret || ''}`;
    document.getElementById('totp-setup-details')?.classList.remove('hidden');
    document.getElementById('totp-setup-confirm-code')?.focus();
  }

  async function confirmTotpSetup() {
    const msg = document.getElementById('totp-setup-msg');
    const code = document.getElementById('totp-setup-confirm-code')?.value?.trim() || '';
    if (!/^\d{6}$/.test(code)) {
      if (msg) {
        msg.className = 'p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-semibold';
        msg.textContent = 'Enter the 6-digit code shown in your Authenticator app to confirm setup.';
      }
      return;
    }
    const res = await ownerFetch('/api/v1/admin/owner/setup', {
      method: 'POST',
      body: JSON.stringify({ step: 'confirm', code }),
    });
    if (res.success) {
      await refreshOwnerSessionStatus();
    } else if (msg) {
      msg.className = 'p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-semibold';
      msg.textContent = res.error || 'Failed to verify setup code.';
    }
  }

  async function lockOwnerSessionOnly() {
    await ownerFetch('/api/v1/admin/owner/logout', { method: 'POST' });
    await refreshOwnerSessionStatus();
  }

  async function lockConsole() {
    await ownerFetch('/api/v1/admin/owner/logout', { method: 'POST' });
    window.location.href = '/admin';
  }

  function syncGrantDurationForPlan(planId) {
    const durationSelect = document.getElementById('grant-duration');
    if (!durationSelect) return;
    if (durationSelect.value === 'LIFETIME' || durationSelect.value === 'CUSTOM') return;
    const plan = cachedPlans.find((p) => (p.id || p.planId) === planId);
    if (plan?.defaultDurationType) {
      durationSelect.value = plan.defaultDurationType;
    } else if (planId === 'mahi_starter') {
      durationSelect.value = '30_DAYS';
    } else if (planId === 'mahi_growth') {
      durationSelect.value = '180_DAYS';
    } else if (planId === 'mahi_ultimate') {
      durationSelect.value = '1_YEAR';
    }
  }

  async function loadPricingCatalog() {
    const res = await ownerFetch('/api/v1/admin/plans');
    const fetchedPlans = res.success && Array.isArray(res.data) && res.data.length > 0 ? res.data : DEFAULT_SYNCED_PLANS;
    cachedPlans = fetchedPlans;

    const paidPlans = cachedPlans.filter((p) => !p.isFree && p.id !== 'plan_free' && p.planId !== 'free');
    const grantList = paidPlans.length > 0 ? paidPlans : DEFAULT_SYNCED_PLANS.filter((p) => !p.isFree);

    const grantSelect = document.getElementById('grant-plan-id');
    const setplanSelect = document.getElementById('setplan-plan-id');

    if (grantSelect) {
      const prevGrant = grantSelect.value;
      grantSelect.innerHTML = grantList
        .map((p) => {
          const val = p.id || p.planId;
          const isSel = prevGrant ? val === prevGrant : val === 'mahi_growth';
          return `<option value="${escapeHtml(val)}"${isSel ? ' selected' : ''}>${escapeHtml(formatPlanOptionLabel(p))}</option>`;
        })
        .join('');
      syncGrantDurationForPlan(grantSelect.value);
    }

    if (setplanSelect) {
      const prevSet = setplanSelect.value;
      setplanSelect.innerHTML = cachedPlans
        .map((p) => {
          const val = p.id || p.planId;
          const isSel = prevSet ? val === prevSet : val === 'mahi_growth';
          return `<option value="${escapeHtml(val)}"${isSel ? ' selected' : ''}>${escapeHtml(formatPlanOptionLabel(p))}</option>`;
        })
        .join('');
    }
  }

  async function initOwnerConsole() {
    await Promise.all([refreshOwnerSessionStatus(), loadPricingCatalog()]);
    try {
      const urlParams = new URLSearchParams(window.location.search);
      if (urlParams.get('action') === 'grant' && urlParams.get('userId')) {
        const uId = urlParams.get('userId') || '';
        const uName = urlParams.get('name') || '';
        const uEmail = urlParams.get('email') || '';
        selectUser('grant', uId, uName, uEmail, 'ACTIVE');
      }
    } catch {
      void 0; /* ignore malformed query params in owner console URL */
    }
  }

  function toggleCustomDate(prefix, val) {
    const el = document.getElementById(`${prefix}-custom-date`);
    if (el) {
      if (val === 'CUSTOM') el.classList.remove('hidden');
      else el.classList.add('hidden');
    }
  }

  function toggleEnforceConfirm(val) {
    const container = document.getElementById('enforce-confirm-container');
    if (container) {
      if (val === 'suspend' || val === 'ban') container.classList.remove('hidden');
      else container.classList.add('hidden');
    }
  }

  function searchUsers(context, query) {
    const q = (query || '').trim();
    const resultsDiv = document.getElementById(`${context}-search-results`);
    if (!resultsDiv) return;

    if (searchDebounceTimers[context]) clearTimeout(searchDebounceTimers[context]);

    if (q.length < 2) {
      resultsDiv.classList.add('hidden');
      resultsDiv.innerHTML = '';
      return;
    }

    searchDebounceTimers[context] = setTimeout(async () => {
      resultsDiv.innerHTML = '<div class="p-3 text-slate-400 text-xs">Searching accounts...</div>';
      resultsDiv.classList.remove('hidden');

      const res = await ownerFetch(`/api/v1/admin/users?search=${encodeURIComponent(q)}&limit=10`);
      if (!res.success || !Array.isArray(res.data) || res.data.length === 0) {
        resultsDiv.innerHTML = '<div class="p-3 text-slate-400 text-xs">No matching users found.</div>';
        return;
      }

      searchUserCache[context] = res.data;
      resultsDiv.innerHTML = res.data
        .map((u, idx) => {
          const displayEmail = escapeHtml(u.email || 'N/A');
          const escapedName = escapeHtml(u.name || u.email || 'User');
          const escapedId = escapeHtml(u.id || '');
          return `<div data-select-context="${escapeHtml(context)}" data-select-index="${idx}"
            class="p-2.5 hover:bg-slate-800 cursor-pointer border-b border-slate-800/60 last:border-0 text-xs transition">
            <div class="font-bold text-white">${escapedName}</div>
            <div class="text-[11px] text-slate-300 font-mono">${displayEmail} <span class="text-slate-500">(${escapedId})</span></div>
          </div>`;
        })
        .join('');
    }, 250);
  }

  function selectUserByIndex(context, idx) {
    const list = searchUserCache[context] || [];
    const u = list[idx];
    if (!u) return;
    selectUser(context, u.id || '', u.name || u.email || 'User', u.email || '', u.status || 'ACTIVE');
  }

  function selectUser(context, id, name, email, status) {
    const cleanId = (id || '').startsWith('central:') ? id.replace('central:', '') : id;
    selectedUsers[context] = { id: cleanId, name, email, status };
    const searchInput = document.getElementById(`${context}-user-search`);
    const resultsDiv = document.getElementById(`${context}-search-results`);
    const badge = document.getElementById(`${context}-selected-badge`);
    const badgeText = document.getElementById(`${context}-selected-text`);
    const hiddenId = document.getElementById(`${context}-user-id`);
    const hiddenEmail = document.getElementById(`${context}-user-email`);

    if (searchInput) searchInput.classList.add('hidden');
    if (resultsDiv) resultsDiv.classList.add('hidden');
    if (badge) badge.classList.remove('hidden');
    if (badgeText) badgeText.textContent = `${name} (${email || cleanId}) [Status: ${status}]`;
    if (hiddenId) hiddenId.value = cleanId;
    if (hiddenEmail) hiddenEmail.value = email;
  }

  function clearSelectedUser(context) {
    delete selectedUsers[context];
    const searchInput = document.getElementById(`${context}-user-search`);
    const resultsDiv = document.getElementById(`${context}-search-results`);
    const badge = document.getElementById(`${context}-selected-badge`);
    const hiddenId = document.getElementById(`${context}-user-id`);
    const hiddenEmail = document.getElementById(`${context}-user-email`);

    if (searchInput) {
      searchInput.value = '';
      searchInput.classList.remove('hidden');
    }
    if (resultsDiv) resultsDiv.classList.add('hidden');
    if (badge) badge.classList.add('hidden');
    if (hiddenId) hiddenId.value = '';
    if (hiddenEmail) hiddenEmail.value = '';
  }

  async function executeGrant() {
    const msg = document.getElementById('grant-status-msg');
    if (!msg) return;
    msg.className = 'text-xs p-3 rounded-xl hidden';
    const userId = document.getElementById('grant-user-id')?.value;
    if (!userId) {
      msg.className = 'text-xs p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300';
      msg.textContent = 'Please search and select a target user.';
      return;
    }

    const planId = document.getElementById('grant-plan-id')?.value;
    const durationType = document.getElementById('grant-duration')?.value || '30_DAYS';
    const customExpiresAt = durationType === 'CUSTOM' ? document.getElementById('grant-custom-date')?.value : undefined;
    const reason = document.getElementById('grant-reason')?.value?.trim();

    const res = await ownerFetch('/api/v1/admin/owner/grant', {
      method: 'POST',
      body: JSON.stringify({ userId, planId, durationType, customExpiresAt, reason }),
    });

    if (res.success) {
      const grantedName = res.planName || planId || 'Premium';
      const profText =
        typeof res.profileLimit === 'number'
          ? res.profileLimit >= 1000000
            ? 'Unlimited Profiles unlocked.'
            : `${res.profileLimit} Profiles unlocked.`
          : 'Entitlements unlocked.';
      msg.className =
        'text-xs p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 space-y-1 block';
      msg.innerHTML = `<div class="font-bold flex items-center space-x-1.5"><span class="text-base">✓</span> <span>${escapeHtml(grantedName)} License Granted!</span></div><div class="text-[11px] text-emerald-400">${escapeHtml(profText)} Key: <span class="font-mono font-bold">${escapeHtml(res.keyMasked || 'Issued')}</span></div>`;
      if (res.rawKey) {
        const modal = document.getElementById('key-modal');
        const keyInput = document.getElementById('modal-key-display');
        if (keyInput) keyInput.value = res.rawKey;
        if (modal) modal.classList.remove('hidden');
      }
    } else {
      msg.className = 'text-xs p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300';
      msg.textContent = res.error || 'Failed to grant license';
      if (String(res.error || '').toLowerCase().includes('totp') || String(res.error || '').toLowerCase().includes('owner session')) {
        await refreshOwnerSessionStatus();
        focusTotpPrompt('Owner session is locked. Enter your 6-digit Authenticator code above and retry.');
      }
    }
  }

  async function executeRemove() {
    const msg = document.getElementById('remove-status-msg');
    if (!msg) return;
    msg.className = 'text-xs p-3 rounded-xl hidden';
    const userId = document.getElementById('remove-user-id')?.value;
    if (!userId) {
      msg.className = 'text-xs p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300';
      msg.textContent = 'Please search and select a target user.';
      return;
    }

    const licenseId = document.getElementById('remove-license-id')?.value?.trim();
    const reason = document.getElementById('remove-reason')?.value?.trim();

    const res = await ownerFetch('/api/v1/admin/owner/remove', {
      method: 'POST',
      body: JSON.stringify({ userId, licenseId: licenseId || undefined, reason }),
    });

    if (res.success) {
      msg.className = 'text-xs p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300';
      msg.textContent = `Revoked ${res.revokedCount} license(s). User plan reset to plan_free.`;
    } else {
      msg.className = 'text-xs p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300';
      msg.textContent = res.error || 'Failed to remove premium';
      if (String(res.error || '').toLowerCase().includes('totp') || String(res.error || '').toLowerCase().includes('owner session')) {
        await refreshOwnerSessionStatus();
        focusTotpPrompt('Owner session is locked. Enter your 6-digit Authenticator code above and retry.');
      }
    }
  }

  async function executeSetPlan() {
    const msg = document.getElementById('setplan-status-msg');
    if (!msg) return;
    msg.className = 'text-xs p-3 rounded-xl hidden';
    const userId = document.getElementById('setplan-user-id')?.value;
    if (!userId) {
      msg.className = 'text-xs p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300';
      msg.textContent = 'Please search and select a target user.';
      return;
    }

    const planId = document.getElementById('setplan-plan-id')?.value;
    const reason = document.getElementById('setplan-reason')?.value?.trim();

    const res = await ownerFetch('/api/v1/admin/owner/set-plan', {
      method: 'POST',
      body: JSON.stringify({ userId, planId, reason }),
    });

    if (res.success) {
      msg.className = 'text-xs p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300';
      msg.textContent = `Plan successfully changed from ${res.from} to ${res.to}.`;
    } else {
      msg.className = 'text-xs p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300';
      msg.textContent = res.error || 'Failed to update plan';
      if (String(res.error || '').toLowerCase().includes('totp') || String(res.error || '').toLowerCase().includes('owner session')) {
        await refreshOwnerSessionStatus();
        focusTotpPrompt('Owner session is locked. Enter your 6-digit Authenticator code above and retry.');
      }
    }
  }

  async function executeEnforce() {
    const msg = document.getElementById('enforce-status-msg');
    if (!msg) return;
    msg.className = 'text-xs p-3 rounded-xl hidden';
    const userId = document.getElementById('enforce-user-id')?.value;
    const selected = selectedUsers.enforce;
    if (!userId || !selected) {
      msg.className = 'text-xs p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300';
      msg.textContent = 'Please search and select a target user.';
      return;
    }

    const action = document.getElementById('enforce-action')?.value || 'suspend';
    const reason = document.getElementById('enforce-reason')?.value?.trim();

    if (action === 'suspend' || action === 'ban') {
      const confirmInput = document.getElementById('enforce-confirm-input')?.value?.trim() || '';
      const targetEmail = (selected.email || '').trim().toLowerCase();
      if (confirmInput.toLowerCase() !== targetEmail) {
        msg.className = 'text-xs p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300';
        msg.textContent = `Confirmation mismatch! Type user's exact email ("${selected.email}") to confirm.`;
        return;
      }
    }

    const res = await ownerFetch(`/api/v1/admin/owner/${action}`, {
      method: 'POST',
      body: JSON.stringify({ userId, reason }),
    });

    if (res.success) {
      msg.className = 'text-xs p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300';
      msg.textContent = `Action "${action.toUpperCase()}" applied successfully. User status: ${res.status}.`;
      selected.status = res.status;
      const badgeText = document.getElementById('enforce-selected-text');
      if (badgeText) {
        badgeText.textContent = `${selected.name} (${selected.email || selected.id}) [Status: ${res.status}]`;
      }
    } else {
      msg.className = 'text-xs p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300';
      msg.textContent = res.error || 'Failed to apply enforcement action';
      if (String(res.error || '').toLowerCase().includes('totp') || String(res.error || '').toLowerCase().includes('owner session')) {
        await refreshOwnerSessionStatus();
        focusTotpPrompt('Owner session is locked. Enter your 6-digit Authenticator code above and retry.');
      }
    }
  }

  function closeKeyModal() {
    const modal = document.getElementById('key-modal');
    const input = document.getElementById('modal-key-display');
    if (input) input.value = '';
    if (modal) modal.classList.add('hidden');
  }

  function copyModalKey() {
    const input = document.getElementById('modal-key-display');
    const btn = document.getElementById('modal-copy-btn');
    if (input?.value) {
      navigator.clipboard.writeText(input.value);
      if (btn) btn.innerHTML = '<span>✓</span><span>Copied to Clipboard!</span>';
      setTimeout(() => {
        if (btn) btn.innerHTML = '<span>📋</span><span>Copy License Key</span>';
      }, 2000);
    }
  }

  function renderKillSwitchLocked() {
    const badge = document.getElementById('kill-switch-status-badge');
    const banner = document.getElementById('kill-switch-banner');
    const meta = document.getElementById('kill-switch-meta');
    const envWarning = document.getElementById('kill-switch-env-warning');
    const confirmBox = document.getElementById('kill-switch-confirm-checkbox');
    const confirmLabel = document.getElementById('kill-switch-confirm-label');
    const execBtn = document.getElementById('kill-switch-execute-btn');

    if (badge) {
      badge.className = 'px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase bg-slate-800 text-slate-300 border border-slate-800';
      badge.textContent = 'LOCKED';
    }
    if (banner) {
      banner.className = 'p-3.5 rounded-xl mahi-warn-banner text-xs font-semibold';
      banner.textContent =
        'Verify your 6-digit Authenticator code above to inspect live status or toggle the Emergency Kill Switch.';
    }
    if (meta) {
      meta.textContent = 'Source: Locked · Waiting for Owner TOTP unlock';
    }
    if (envWarning) {
      envWarning.classList.add('hidden');
      envWarning.textContent = '';
    }
    if (confirmBox) {
      confirmBox.checked = false;
      confirmBox.disabled = true;
    }
    if (confirmLabel) {
      confirmLabel.textContent = 'Confirm Emergency Kill Switch state change';
    }
    if (execBtn) {
      execBtn.disabled = true;
      execBtn.className = 'px-5 py-2.5 rounded-xl text-xs font-bold transition shadow-lg mahi-owner-btn mahi-btn-danger';
      execBtn.textContent = 'Enable Emergency Kill Switch';
    }
  }

  function syncKillSwitchButtonState() {
    const confirmBox = document.getElementById('kill-switch-confirm-checkbox');
    const confirmLabel = document.getElementById('kill-switch-confirm-label');
    const execBtn = document.getElementById('kill-switch-execute-btn');
    if (!execBtn || !confirmBox) return;

    if (!ownerSessionUnlocked || !killSwitchState) {
      confirmBox.disabled = true;
      confirmBox.checked = false;
      execBtn.disabled = true;
      return;
    }

    confirmBox.disabled = false;
    const nextEnabled = !killSwitchState.dbEnabled;
    if (confirmLabel) {
      confirmLabel.textContent = nextEnabled
        ? 'Confirm: Activate platform-wide Emergency Kill Switch (HTTP 503 Maintenance)'
        : 'Confirm: Disable Emergency Kill Switch & restore normal gateway traffic';
    }

    execBtn.className = `px-5 py-2.5 rounded-xl text-xs font-bold transition shadow-lg mahi-owner-btn ${
      nextEnabled ? 'mahi-btn-danger' : 'mahi-btn-safe'
    }`;
    execBtn.textContent = nextEnabled
      ? 'Enable Emergency Kill Switch'
      : 'Disable Emergency Kill Switch';
    execBtn.disabled = !confirmBox.checked;
  }

  function renderKillSwitchState(state) {
    const badge = document.getElementById('kill-switch-status-badge');
    const banner = document.getElementById('kill-switch-banner');
    const meta = document.getElementById('kill-switch-meta');
    const envWarning = document.getElementById('kill-switch-env-warning');
    const reasonInput = document.getElementById('kill-switch-reason');
    const confirmBox = document.getElementById('kill-switch-confirm-checkbox');

    const isActive = Boolean(state?.enabled);
    if (badge) {
      badge.className = isActive
        ? 'px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase mahi-danger-banner'
        : 'px-2.5 py-1 rounded-full text-[10px] font-extrabold uppercase mahi-safe-banner';
      badge.textContent = isActive ? 'EMERGENCY FREEZE ACTIVE' : 'NORMAL OPERATIONS';
    }

    if (banner) {
      banner.className = isActive
        ? 'p-3.5 rounded-xl mahi-danger-banner text-xs font-semibold'
        : 'p-3.5 rounded-xl mahi-safe-banner text-xs font-semibold';
      banner.textContent = isActive
        ? `Gateway Freeze ACTIVE — Checkouts, manual/webhook payments, license activations, trials, and cloud sync return HTTP 503.${
            state.reason ? ` Reason: ${state.reason}` : ''
          }`
        : 'All commercial checkout, licensing, trial activation, and cloud sync routes are operating normally.';
    }

    if (meta) {
      const updatedTime = state?.updatedAt ? new Date(state.updatedAt).toLocaleString() : 'Never';
      const updatedBy = state?.updatedBy || 'N/A';
      const source = String(state?.source || 'default').toUpperCase();
      meta.textContent = `Source: ${source} · Persisted DB: ${state?.dbEnabled ? 'ENABLED' : 'DISABLED'} · Updated By: ${updatedBy} · Updated At: ${updatedTime}`;
    }

    if (envWarning) {
      if (state?.envOverride) {
        envWarning.classList.remove('hidden');
        envWarning.textContent =
          'Environment override EMERGENCY_KILL_SWITCH=true is set on the host. Database toggles still persist, but gateway remains frozen until the host env variable is cleared.';
      } else {
        envWarning.classList.add('hidden');
        envWarning.textContent = '';
      }
    }

    if (reasonInput && !reasonInput.value.trim() && state?.reason) {
      reasonInput.value = state.reason;
    }

    if (confirmBox) {
      confirmBox.checked = false;
    }

    syncKillSwitchButtonState();
  }

  async function loadKillSwitchStatus() {
    if (!ownerSessionUnlocked) {
      renderKillSwitchLocked();
      return;
    }

    const msg = document.getElementById('kill-switch-status-msg');
    const res = await ownerFetch('/api/v1/admin/owner/kill-switch');
    if (res.success) {
      killSwitchState = res;
      renderKillSwitchState(res);
      if (msg) msg.classList.add('hidden');
      return;
    }

    if (String(res.error || '').toLowerCase().includes('totp') || String(res.error || '').toLowerCase().includes('owner session')) {
      ownerSessionUnlocked = false;
      killSwitchState = null;
      renderKillSwitchLocked();
      return;
    }

    if (msg) {
      msg.className = 'text-xs p-3 rounded-xl mahi-danger-banner';
      msg.textContent = `Failed to load Kill Switch state: ${res.error || 'Unknown error'}`;
    }
  }

  async function executeKillSwitchToggle() {
    const msg = document.getElementById('kill-switch-status-msg');
    const confirmBox = document.getElementById('kill-switch-confirm-checkbox');
    const reasonInput = document.getElementById('kill-switch-reason');
    const execBtn = document.getElementById('kill-switch-execute-btn');

    if (!msg || !confirmBox || !execBtn) return;

    if (!ownerSessionUnlocked || !killSwitchState) {
      await refreshOwnerSessionStatus();
      focusTotpPrompt('Owner session is locked. Enter your 6-digit Authenticator code above and retry.');
      return;
    }

    if (!confirmBox.checked) {
      msg.className = 'text-xs p-3 rounded-xl mahi-warn-banner';
      msg.textContent = 'Check the confirmation box before toggling the Emergency Kill Switch.';
      return;
    }

    const nextEnabled = !killSwitchState.dbEnabled;
    const reason = reasonInput ? reasonInput.value.trim() : '';

    if (nextEnabled && !reason) {
      msg.className = 'text-xs p-3 rounded-xl mahi-warn-banner';
      msg.textContent = 'Enter a short incident reason before enabling the Emergency Kill Switch.';
      reasonInput?.focus();
      return;
    }

    execBtn.disabled = true;
    execBtn.textContent = nextEnabled ? 'Enabling Freeze...' : 'Restoring Traffic...';
    msg.className = 'text-xs p-3 rounded-xl hidden';

    const res = await ownerFetch('/api/v1/admin/owner/kill-switch', {
      method: 'POST',
      body: JSON.stringify({
        enabled: nextEnabled,
        reason: reason || 'Normal operations restored via Owner Console',
      }),
    });

    if (res.success) {
      killSwitchState = res;
      renderKillSwitchState(res);
      msg.className = nextEnabled
        ? 'text-xs p-3 rounded-xl mahi-danger-banner'
        : 'text-xs p-3 rounded-xl mahi-safe-banner';
      msg.textContent = nextEnabled
        ? 'Emergency Kill Switch ACTIVATED. New checkouts, activations, trials, and cloud sync now return HTTP 503.'
        : 'Emergency Kill Switch DISABLED. Normal gateway operations resumed.';
      return;
    }

    confirmBox.checked = false;
    syncKillSwitchButtonState();
    msg.className = 'text-xs p-3 rounded-xl mahi-danger-banner';
    msg.textContent = res.error || 'Failed to update Emergency Kill Switch.';
    if (String(res.error || '').toLowerCase().includes('totp') || String(res.error || '').toLowerCase().includes('owner session')) {
      await refreshOwnerSessionStatus();
      focusTotpPrompt('Owner session is locked. Enter your 6-digit Authenticator code above and retry.');
    }
  }

  function bindEvents() {
    document.getElementById('lock-console-btn')?.addEventListener('click', lockConsole);
    document.getElementById('lock-session-btn')?.addEventListener('click', lockOwnerSessionOnly);
    document.getElementById('refresh-owner-session-btn')?.addEventListener('click', initOwnerConsole);
    document.getElementById('kill-switch-refresh-btn')?.addEventListener('click', loadKillSwitchStatus);
    document.getElementById('kill-switch-confirm-checkbox')?.addEventListener('change', syncKillSwitchButtonState);
    document.getElementById('kill-switch-execute-btn')?.addEventListener('click', executeKillSwitchToggle);
    document.getElementById('verify-btn')?.addEventListener('click', submitVerifyTotp);
    document.getElementById('totp-input')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') submitVerifyTotp();
    });
    document.getElementById('begin-totp-setup-btn')?.addEventListener('click', beginTotpSetup);
    document.getElementById('confirm-totp-setup-btn')?.addEventListener('click', confirmTotpSetup);
    document.getElementById('totp-setup-confirm-code')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') confirmTotpSetup();
    });
    document.getElementById('copy-setup-secret-btn')?.addEventListener('click', () => {
      const val = document.getElementById('totp-setup-secret')?.value;
      if (val) navigator.clipboard.writeText(val);
    });
    document.getElementById('copy-setup-uri-btn')?.addEventListener('click', () => {
      const val = document.getElementById('totp-setup-uri')?.value;
      if (val) navigator.clipboard.writeText(val);
    });

    document.getElementById('owner-admin-secret')?.addEventListener('input', () => {
      if (adminKeyRefreshTimer) clearTimeout(adminKeyRefreshTimer);
      adminKeyRefreshTimer = setTimeout(() => {
        getAdminSecret();
        initOwnerConsole();
      }, 350);
    });
    document.getElementById('owner-admin-secret')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        getAdminSecret();
        initOwnerConsole();
      }
    });

    document.getElementById('grant-plan-id')?.addEventListener('change', (event) => {
      syncGrantDurationForPlan(event.currentTarget.value);
    });

    document.querySelectorAll('[data-search-context]').forEach((inputEl) => {
      inputEl.addEventListener('input', () => {
        const context = inputEl.getAttribute('data-search-context');
        if (context) searchUsers(context, inputEl.value);
      });
    });

    document.querySelectorAll('[data-clear-context]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const context = btn.getAttribute('data-clear-context');
        if (context) clearSelectedUser(context);
      });
    });

    document.getElementById('grant-duration')?.addEventListener('change', (event) => {
      const target = event.currentTarget;
      toggleCustomDate('grant', target.value);
    });

    document.getElementById('enforce-action')?.addEventListener('change', (event) => {
      const target = event.currentTarget;
      toggleEnforceConfirm(target.value);
    });

    document.getElementById('grant-execute-btn')?.addEventListener('click', executeGrant);
    document.getElementById('remove-execute-btn')?.addEventListener('click', executeRemove);
    document.getElementById('setplan-execute-btn')?.addEventListener('click', executeSetPlan);
    document.getElementById('enforce-execute-btn')?.addEventListener('click', executeEnforce);
    document.getElementById('modal-copy-btn')?.addEventListener('click', copyModalKey);
    document.getElementById('modal-done-btn')?.addEventListener('click', closeKeyModal);

    document.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const optionEl = target.closest('[data-select-context]');
      if (!optionEl) return;
      const context = optionEl.getAttribute('data-select-context');
      const rawIdx = optionEl.getAttribute('data-select-index');
      if (!context || rawIdx === null) return;
      const idx = Number.parseInt(rawIdx, 10);
      if (!Number.isNaN(idx)) selectUserByIndex(context, idx);
    });
  }

  function boot() {
    if (initialized) return;
    initialized = true;
    bindEvents();
    getAdminSecret();
    initOwnerConsole();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
