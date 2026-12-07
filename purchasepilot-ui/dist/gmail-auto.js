import { fetchAccountData } from './account-session.js';

export function setupAutomaticGmail(onImport, isSaving) {
  const get = id => document.getElementById('gmail-auto-' + id);
  const status = get('status');
  const toggle = get('enabled');
  const connect = get('connect');
  const disconnect = get('disconnect');
  const syncNow = get('now');
  const file = get('client');
  const choose = get('choose');
  const filename = get('filename');
  let state = {};
  let timer;
  let busy = false;

  async function request(method = 'GET', data, suffix = '') {
    const response = await fetchAccountData('/api/gmail/auto' + suffix, {
      method, ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Automatic Gmail import is unavailable.');
    return result;
  }

  function render() {
    const { available, connected, enabled, needsClient, email, lastSync, since, connecting, error, guideUrl } = state;
    const selected = file.files[0];
    get('switch').hidden = !(available && connected);
    toggle.checked = Boolean(enabled);
    get('credentials').hidden = !available || connected || !needsClient || connecting;
    get('guide').href = guideUrl || '';
    get('account').hidden = !email;
    get('account').textContent = email ? 'Connected as ' + email : '';
    get('cutoff').textContent = enabled && since
      ? 'Importing emails received after ' + new Date(since).toLocaleString() + '.'
      : 'Each time you start automatic import, it begins with emails that arrive after that time.';
    connect.hidden = !available || connected || connecting;
    disconnect.hidden = !available || (!connected && !connecting);
    disconnect.textContent = connecting ? 'Cancel connection' : 'Disconnect';
    syncNow.hidden = !available || !connected || !enabled;
    for (const control of [toggle, syncNow, disconnect, choose]) control.disabled = busy;
    connect.disabled = busy || (needsClient && (!selected || selected.size > 8_192));
    filename.textContent = selected?.name || 'No file selected';
    status.textContent = error || (!available ? 'Open the desktop app to connect Gmail.' :
      connecting ? 'Finish connecting in your browser, then return to PurchasePilot.' :
        !connected ? 'Gmail is not connected.' :
        !enabled ? 'Automatic sync is off. Turning it back on starts a new import window.' :
          lastSync ? 'Last checked ' + new Date(lastSync).toLocaleString() + '.' :
          'Waiting for the first check.');
  }

  function schedule(delay) {
    clearTimeout(timer);
    if (state.connecting) timer = setTimeout(load, delay ?? 2_000);
    else if (state.enabled) timer = setTimeout(sync, delay ?? 90_000);
  }

  async function load() {
    if (busy) return schedule(2_000);
    try {
      state = await request();
      render();
      schedule(state.enabled ? 0 : undefined);
    } catch (error) {
      status.textContent = error.message;
      if (state.connecting) schedule(5_000);
    }
  }

  async function sync() {
    if (busy || isSaving()) return schedule(2_000);
    if (!state.enabled) return;
    busy = true;
    render();
    status.textContent = 'Checking Gmail for new receipts…';
    let next;
    try {
      const result = await request('POST', undefined, '/sync');
      state = { ...state, enabled: result.enabled, lastSync: result.lastSync ?? state.lastSync, error: result.error };
      const message = await onImport(result);
      next = result.more ? 300 : undefined;
      if (message) state = { ...state, error: message };
    } catch (error) {
      state = { ...state, error: error.message };
    } finally {
      busy = false;
      render();
      schedule(next);
    }
  }

  async function change(method, readData) {
    if (busy) return;
    clearTimeout(timer);
    busy = true;
    render();
    try {
      state = await request(method, await readData?.());
      if (method === 'POST') file.value = '';
    } catch (error) {
      state = { ...state, error: error.message };
    } finally {
      busy = false;
      render();
      schedule(state.enabled ? 0 : undefined);
    }
  }

  choose.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    state = { ...state, error: file.files[0]?.size > 8_192 ? 'Choose a Google Desktop app JSON file up to 8 KB.' : undefined };
    render();
  });
  connect.addEventListener('click', () => void change('POST', async () => {
    if (!state.needsClient) return {};
    const selected = file.files[0];
    if (!selected || selected.size > 8_192) throw new Error('Choose a Google Desktop OAuth JSON file up to 8 KB.');
    try { return JSON.parse(await selected.text()); }
    catch { throw new Error('Could not read the Google OAuth configuration.'); }
  }));
  toggle.addEventListener('change', () => {
    const enabled = toggle.checked;
    void change('PATCH', () => ({ enabled }));
  });
  syncNow.addEventListener('click', () => void sync());
  disconnect.addEventListener('click', () => void change('DELETE'));
  return load;
}
