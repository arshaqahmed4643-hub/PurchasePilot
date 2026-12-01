let username;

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

window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});
