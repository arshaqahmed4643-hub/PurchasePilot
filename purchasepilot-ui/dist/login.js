const $ = id => document.getElementById(id);
const form = $('account-form');
const username = $('account-username');
const password = $('account-password');
const confirmation = form.elements.passwordConfirmation;
const confirmLegacy = $('account-confirm-legacy');
const remember = $('account-remember');
const submit = $('account-submit');
const toggle = $('account-toggle');
const error = $('account-error');
const mfaForm = $('mfa-login-form');
const code = $('mfa-login-code');
const mfaError = $('mfa-login-error');
let challenge;
let registering = false;
let hasLegacyData = false;
let submitting = false;

function setMode(register) {
  registering = register;
  $('account-title').textContent = register ? 'Create an account' : 'Sign in';
  $('account-description').textContent = register ?
    'Create a local account to keep your receipts and purchase history together.' :
    'Sign in to access your receipts and purchase history on this device.';
  password.autocomplete = register ? 'new-password' : 'current-password';
  password.value = '';
  confirmation.value = '';
  $('account-username-label').textContent = register ? 'Username' : 'Username or email';
  username.maxLength = register ? 32 : 254;
  if (register && username.value.includes('@')) {
    form.elements.email.value = username.value;
    username.value = '';
  }
  for (const label of form.querySelectorAll('[data-register-only]')) {
    label.hidden = !register;
    label.querySelector('input').disabled = !register;
  }
  const needsConfirmation = register && hasLegacyData;
  $('account-legacy').hidden = !needsConfirmation;
  confirmLegacy.required = needsConfirmation;
  submit.textContent = register ? 'Create account' : 'Sign in';
  toggle.textContent = register ? 'Back to sign in' : 'Create an account';
  error.hidden = true;
}

toggle.addEventListener('click', () => {
  setMode(!registering);
  (registering ? form.elements.firstName : username).focus();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submitting) return;
  submitting = submit.disabled = toggle.disabled = true;
  error.hidden = true;
  try {
    const data = registering ? Object.fromEntries(new FormData(form)) :
      { identifier: username.value, password: password.value };
    data.remember = remember.checked;
    const response = await fetch(registering ? '/api/account/register' : '/api/account/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(confirmLegacy.checked && { 'X-Confirm-Legacy': 'yes' }) },
      body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    const result = await response.json();
    if (result.challenge) {
      challenge = result.challenge;
      $('mfa-remember').checked = data.remember;
      password.value = code.value = '';
      $('account-title').textContent = 'Two-step verification';
      $('account-description').textContent = 'Enter the six-digit code from your authenticator app or use a recovery code.';
      form.hidden = toggle.hidden = true;
      mfaForm.hidden = false;
      submitting = submit.disabled = toggle.disabled = false;
      code.focus();
      return;
    }
    location.replace('/');
  } catch (failure) {
    if (!registering) password.value = '';
    error.textContent = failure.message || 'Could not sign in. Please try again.';
    error.hidden = false;
    (registering && password.value !== confirmation.value ? confirmation : password).focus();
    submitting = submit.disabled = toggle.disabled = false;
  }
});

$('mfa-login-back').addEventListener('click', () => {
  challenge = undefined;
  code.value = '';
  mfaError.hidden = true;
  mfaForm.hidden = true;
  form.hidden = toggle.hidden = false;
  setMode(false);
  password.focus();
});

mfaForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!challenge || submitting) return;
  const verify = $('mfa-login-submit');
  const back = $('mfa-login-back');
  submitting = verify.disabled = back.disabled = true;
  mfaError.hidden = true;
  try {
    const response = await fetch('/api/account/mfa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge, code: code.value, remember: $('mfa-remember').checked }),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    location.replace('/');
  } catch (failure) {
    code.value = '';
    mfaError.textContent = failure.message || 'Could not verify the code.';
    mfaError.hidden = false;
    submitting = verify.disabled = back.disabled = false;
    code.focus();
  }
});

try {
  const response = await fetch('/api/account/status');
  if (response.ok) {
    const status = await response.json();
    hasLegacyData = status.hasLegacyData;
    setMode(!status.registered);
  }
} catch {
  error.textContent = 'Could not connect to PurchasePilot. Reopen the app to try again.';
  error.hidden = false;
}
submit.disabled = toggle.disabled = false;
(registering ? form.elements.firstName : username).focus();
document.documentElement.dataset.appReady = '';
window.dispatchEvent(new Event('purchasepilot-ready'));
