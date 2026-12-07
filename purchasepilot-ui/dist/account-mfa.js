import { fetchAccountData } from './account-session.js';

export function setupAccountMfa() {
  const get = id => document.getElementById(id);
  const dialog = get('mfa-dialog');
  const form = get('mfa-settings-form');
  const password = get('mfa-password');
  const code = get('mfa-code');
  const submit = get('mfa-save');
  const cancel = get('mfa-close');
  const open = get('mfa-open');
  const error = get('mfa-settings-error');
  const recovery = get('mfa-recovery-codes');
  let enabled = false;
  let step;
  let busy = false;

  function setEnabled(value) {
    enabled = value;
    get('card-authenticator-hint').hidden = value;
    if (value) get('settings-email').value = '';
    get('mfa-status').textContent = value
      ? 'On. One authenticator check unlocks protected actions for this session. A remembered sign-in can resume the unlock within 60 minutes of closing the app.'
      : 'Add a six-digit authenticator code to sign-in.';
    open.textContent = value ? 'Turn off two-step verification' : 'Set up authenticator';
  }

  function showStep(next) {
    step = next;
    get('mfa-dialog-title').textContent = ({
      setup: 'Set up authenticator', enable: 'Confirm your authenticator',
      disable: 'Turn off two-step verification', recovery: 'Save recovery codes',
    })[step];
    get('mfa-enrollment').hidden = step !== 'enable';
    get('mfa-password-label').hidden = password.disabled = step === 'enable' || step === 'recovery';
    get('mfa-code-label').hidden = code.disabled = step === 'setup' || step === 'recovery';
    get('mfa-code-description').textContent = step === 'disable' ? 'Authenticator or recovery code' : 'Six-digit authenticator code';
    code.inputMode = step === 'enable' ? 'numeric' : 'text';
    get('mfa-recovery').hidden = step !== 'recovery';
    submit.hidden = step === 'recovery';
    submit.textContent = ({ setup: 'Continue', enable: 'Turn on', disable: 'Turn off' })[step] || '';
    cancel.textContent = step === 'recovery' ? 'Done' : 'Cancel';
    code.value = '';
    error.hidden = true;
  }

  open.addEventListener('click', () => {
    showStep(enabled ? 'disable' : 'setup');
    dialog.showModal();
    password.focus();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || step === 'recovery') return;
    busy = submit.disabled = cancel.disabled = true;
    error.hidden = true;
    try {
      const response = await fetchAccountData('/api/account/mfa/' + step, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password.value, code: code.value }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 410) {
          password.value = '';
          showStep('setup');
          password.focus();
        }
        throw new Error(result.error);
      }
      if (step === 'setup') {
        get('mfa-qr').src = result.qr;
        get('mfa-key').textContent = result.key;
        showStep('enable');
        code.focus();
      } else if (step === 'enable') {
        password.value = '';
        get('mfa-qr').removeAttribute('src');
        get('mfa-key').textContent = '';
        recovery.textContent = result.recoveryCodes.join('\n');
        setEnabled(true);
        showStep('recovery');
        get('mfa-download').focus();
      } else {
        setEnabled(false);
        dialog.close();
      }
    } catch (failure) {
      error.textContent = failure.message || 'Could not change two-step verification.';
      error.hidden = false;
    } finally {
      busy = submit.disabled = cancel.disabled = false;
    }
  });

  get('mfa-download').addEventListener('click', () => {
    const file = new Blob(['PurchasePilot recovery codes\n\n', recovery.textContent, '\n'], { type: 'text/plain' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'PurchasePilot recovery codes.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    password.value = code.value = '';
    recovery.textContent = get('mfa-key').textContent = '';
    get('mfa-qr').removeAttribute('src');
  });

  return setEnabled;
}
