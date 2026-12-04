let username;
let verification;
let verificationScope;

export async function loadAccount() {
  const response = await fetch('/api/account/session');
  if (response.status === 401) {
    location.replace('/login');
    return null;
  }
  if (!response.ok) throw new Error('Could not load your account.');
  const account = await response.json();
  username = account.username;
  return account;
}

export async function fetchAccountData(input, options) {
  const headers = new Headers(options?.headers);
  headers.set('X-PurchasePilot-Account', username);
  const response = await fetch(input, { ...options, headers });
  if (response.status === 401) location.replace('/');
  return response;
}

export function requireSensitiveAccess(scope = 'sensitive') {
  if (verification && verificationScope !== scope) return verification.then(() => requireSensitiveAccess(scope));
  verificationScope = scope;
  verification ??= verifySensitiveAccess(scope).finally(() => { verification = undefined; });
  return verification;
}

async function verifySensitiveAccess(scope) {
  const dialog = document.getElementById('sensitive-dialog');
  const form = document.getElementById('sensitive-form');
  const error = document.getElementById('sensitive-error');
  const password = form.elements.password;
  let needsPassword = false;
  function showPassword(required) {
    document.getElementById('sensitive-password-label').hidden = password.disabled = !required;
    document.getElementById('sensitive-description').textContent = scope === 'cards'
      ? (required ? 'Enter your password and a fresh authenticator code to unlock saved cards for one hour.' :
        'Enter a fresh authenticator code to unlock saved cards for one hour.')
      : required ? 'Enter your password once to restore code-only verification on this device.'
        : scope === 'library' ? 'Verification allows viewing and deleting receipts for one hour.'
          : 'Verification unlocks sensitive actions for 10 minutes.';
  }
  try {
    const response = await fetchAccountData('/api/account/sensitive-access?scope=' + scope);
    if (!response.ok) return false;
    const status = await response.json();
    if (status.allowed) return true;
    if (status.setupRequired) return false;
    needsPassword = status.needsPassword;
  } catch {
    window.alert('Could not check verification. Try again.');
    return false;
  }
  return new Promise(resolve => {
    const cancel = document.getElementById('sensitive-cancel');
    const submit = form.querySelector('[type="submit"]');
    form.reset();
    dialog.returnValue = '';
    error.hidden = true;
    showPassword(needsPassword);
    cancel.onclick = () => dialog.close();
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      error.hidden = true;
      try {
        const response = await fetchAccountData('/api/account/sensitive-access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), scope }),
        });
        if (!response.ok) {
          const result = await response.json();
          if (result.needsPassword) {
            showPassword(true);
            password.focus();
          }
          throw new Error(result.error);
        }
        if (dialog.open) dialog.close('verified');
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
      } finally {
        submit.disabled = false;
      }
    };
    dialog.addEventListener('close', () => {
      form.reset();
      resolve(dialog.returnValue === 'verified');
    }, { once: true });
    dialog.showModal();
    if (needsPassword) password.focus();
  });
}

export async function downloadSensitive(event, scope) {
  event.preventDefault();
  const { href, download } = event.currentTarget;
  if (!await requireSensitiveAccess(scope)) return;
  const link = document.createElement('a');
  link.href = href;
  link.download = download;
  link.click();
}

window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
