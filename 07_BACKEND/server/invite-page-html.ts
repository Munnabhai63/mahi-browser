import type { TeamWorkspaceInvitePreview } from '../../10_CONFIG/shared/types/workspace.js';
import { getSiteConfig } from '../../10_CONFIG/shared/site-config.js';

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function getInviteLandingHtml(token: string, preview: TeamWorkspaceInvitePreview): string {
  const site = getSiteConfig({ productionFallback: true });
  const encodedToken = encodeURIComponent(token.trim());
  const deepLinkUrl = `mahibrowser://invite?token=${encodedToken}`;
  const webInvitePath = `/invite?inviteToken=${encodedToken}`;
  const loginUrl = `${site.websiteUrl}/login?redirect=${encodeURIComponent(webInvitePath)}`;
  const downloadUrl = `${site.websiteUrl}/download`;
  const appRedirectUrl = `${site.appUrl}/workspaces`;

  const workspaceName = escapeHtml(preview.workspaceName || 'Team Workspace');
  const inviterName = escapeHtml(preview.inviterName || 'Team Admin');
  const roleLabel = escapeHtml(preview.role || 'MEMBER');
  const expiresText = preview.expiresAt
    ? escapeHtml(new Date(preview.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }))
    : '7 days';

  const bodyContent = preview.valid
    ? `
      <h1>Join ${workspaceName}</h1>
      <p class="desc">
        <strong>${inviterName}</strong> invited you to collaborate on shared anti-detect browser profiles inside MAHI Browser.
      </p>
      <div class="meta-box">
        <div class="meta-row">
          <span class="meta-label">Workspace</span>
          <span class="meta-val">${workspaceName}</span>
        </div>
        <div class="meta-row">
          <span class="meta-label">Invited By</span>
          <span class="meta-val">${inviterName}</span>
        </div>
        <div class="meta-row">
          <span class="meta-label">Role</span>
          <span class="role-pill">${roleLabel}</span>
        </div>
        ${
          preview.targetEmailMasked
            ? `<div class="meta-row"><span class="meta-label">Invited Account</span><span class="meta-val">${escapeHtml(preview.targetEmailMasked)}</span></div>`
            : `<div class="meta-row"><span class="meta-label">Access Type</span><span class="meta-val">Direct Team Link</span></div>`
        }
        <div class="meta-row">
          <span class="meta-label">Expires</span>
          <span class="meta-val">${expiresText}</span>
        </div>
      </div>

      <a class="btn btn-primary" href="${escapeHtml(deepLinkUrl)}">Open in MAHI Browser App</a>
      <button
        type="button"
        id="accept-web-btn"
        class="btn btn-secondary"
        data-token="${escapeHtml(token.trim())}"
        data-login-url="${escapeHtml(loginUrl)}"
        data-app-url="${escapeHtml(appRedirectUrl)}"
      >
        Accept & Join Workspace on Web
      </button>
      <div id="invite-status-box" class="status-msg"></div>
      <div class="footer-note">
        Don't have the desktop app yet?
        <a class="btn-link" href="${escapeHtml(downloadUrl)}">Download MAHI Browser</a>
      </div>
    `
    : `
      <h1>Workspace Invitation</h1>
      <div class="error-state">${escapeHtml(preview.reason || 'This workspace invite link is invalid or has expired.')}</div>
      <a class="btn btn-secondary" href="${escapeHtml(site.websiteUrl)}">Return to Home</a>
    `;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Workspace Invitation — MAHI Browser</title>
  <link rel="stylesheet" href="/admin-assets/invite-page.css" />
</head>
<body>
  <main class="invite-card">
    <div class="brand-row">
      <div class="brand-badge">M</div>
      <div>
        <div class="brand-title">MAHI Browser</div>
        <div class="brand-sub">Zero-Knowledge Team Workspaces</div>
      </div>
    </div>
    ${bodyContent}
  </main>
  <script src="/admin-assets/invite-page.js" defer></script>
</body>
</html>`;
}
