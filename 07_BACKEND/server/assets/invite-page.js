(() => {
  const acceptBtn = document.getElementById('accept-web-btn');
  const statusBox = document.getElementById('invite-status-box');
  if (!acceptBtn || !statusBox) return;

  const token = acceptBtn.getAttribute('data-token') || '';
  const loginUrl = acceptBtn.getAttribute('data-login-url') || '/login';
  const appUrl = acceptBtn.getAttribute('data-app-url') || '/app';

  const showStatus = (msg, isError) => {
    statusBox.textContent = msg;
    statusBox.className = `status-msg visible ${isError ? 'error' : 'success'}`;
  };

  acceptBtn.addEventListener('click', async () => {
    if (!token) {
      showStatus('Invitation token is missing.', true);
      return;
    }
    acceptBtn.setAttribute('disabled', 'true');
    acceptBtn.textContent = 'Joining Workspace...';

    try {
      const resp = await fetch('/api/v1/workspaces/invitations/accept', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });

      if (resp.status === 401) {
        window.location.href = loginUrl;
        return;
      }

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.success) {
        const errMsg = data?.error || data?.message || 'Could not accept invitation.';
        showStatus(String(errMsg), true);
        acceptBtn.removeAttribute('disabled');
        acceptBtn.textContent = 'Accept & Join Workspace on Web';
        return;
      }

      showStatus('Joined workspace! Redirecting to Web Console...', false);
      setTimeout(() => {
        window.location.href = appUrl;
      }, 700);
    } catch {
      showStatus('Network error while accepting invitation.', true);
      acceptBtn.removeAttribute('disabled');
      acceptBtn.textContent = 'Accept & Join Workspace on Web';
    }
  });
})();
