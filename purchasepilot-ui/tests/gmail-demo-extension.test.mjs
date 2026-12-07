import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('the shortcut routes only an explicitly requested Gmail email download', async () => {
  let incoming, determining, changed, toolbar, tabCreated;
  const notifications = [];
  const activations = [];
  const popupChanges = [];
  const gmail = 'https://mail.google.com/mail/u/0/';
  const origin = { frameId: 0, tab: { id: 11 }, url: gmail };
  const target = { id: 5, filename: 'Receipt.eml', url: gmail,
    startTime: new Date(Date.now() + 5).toISOString() };
  const savedPath = 'C:\\Downloads\\PurchasePilot Gmail Imports\\Receipt.eml';
  const chrome = {
    action: {
      onClicked: { addListener: listener => { toolbar = listener; } },
      setBadgeText: async () => {},
      setTitle: async () => {},
    },
    runtime: { onMessage: { addListener: listener => { incoming = listener; } } },
    contentSettings: { popups: {
      get: async () => ({ setting: 'block' }),
      set: async ({ primaryPattern, setting }) => popupChanges.push([primaryPattern, setting]),
      clear: async () => popupChanges.push('clear'),
    } },
    tabs: {
      sendMessage: async (tab, response) => { notifications.push({ tab, ...response }); },
      update: async (tab, change) => { activations.push([tab, change.active]); },
      onCreated: { addListener: listener => { tabCreated = listener; } },
    },
    downloads: {
      onDeterminingFilename: { addListener: listener => { determining = listener; } },
      onChanged: { addListener: listener => { changed = listener; } },
      search: async () => [{ filename: savedPath }],
    },
  };
  runInNewContext(readFileSync(new URL('../gmail-demo-extension/downloads.js', import.meta.url), 'utf8'), {
    chrome, URL, setTimeout, clearTimeout,
  });
  function suggest(item) {
    let response;
    determining(item, proposed => { response = proposed; });
    return response?.filename;
  }
  assert.equal(suggest(target), undefined);
  incoming({ action: 'purchasepilot-click-download', id: 'old' }, origin, allowed => assert.equal(allowed, false));
  const arm = { action: 'purchasepilot-arm', id: 'test' };
  incoming(arm, { ...origin, url: 'https://example.test' }, () => assert.fail('Unexpected origin received permission'));
  incoming(arm, origin, allowed => assert.equal(allowed, true));
  assert.equal(suggest(target), undefined);
  const preparePopup = { action: 'purchasepilot-prepare-popup', id: 'test' };
  incoming(preparePopup, { ...origin, tab: { id: 22 } }, allowed => assert.equal(allowed, false));
  assert.equal(await new Promise(resolve => incoming(preparePopup, origin, resolve)), true);
  assert.deepEqual(popupChanges, ['clear', ['https://mail.google.com/*', 'allow']]);
  tabCreated({ openerTabId: 11, active: true });
  incoming({ action: 'purchasepilot-click-download', id: 'test' }, origin, allowed => assert.equal(allowed, true));
  tabCreated({ openerTabId: 22, active: true });
  tabCreated({ openerTabId: 11, active: true });
  assert.deepEqual(activations, [[11, true]]);
  target.startTime = new Date().toISOString();
  assert.equal(suggest({ ...target, url: 'https://example.test/file' }), undefined);
  assert.equal(suggest({ ...target, filename: 'Report.pdf' }), undefined);
  assert.equal(suggest(target), 'PurchasePilot Gmail Imports/Receipt.eml');
  assert.equal(suggest(target), undefined);
  changed({ id: target.id, state: { current: 'complete' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(popupChanges, ['clear', ['https://mail.google.com/*', 'allow'], 'clear']);
  assert.equal(notifications.at(-1).message, 'Downloaded. Check PurchasePilot for the import result.');
  assert.equal(notifications.at(-1).tab, origin.tab.id);
  toolbar({ id: origin.tab.id, url: gmail });
  assert.equal(notifications.at(-1).action, 'purchasepilot-toolbar');
});

test('the conversation shortcut downloads all three messages in order, including collapsed rows', async () => {
  const shown = { getClientRects: () => [1], checkVisibility: () => true };
  const rows = [0, 1, 2].map(index => ({
    ...shown, expanded: index === 2, contains: () => false,
    querySelectorAll(selector) { return this.expanded && selector.includes('More') ? [this.menu] : []; },
    matches: selector => selector === '.kv' && index < 2,
    querySelector: () => null,
  }));
  let activeMenu;
  let listener;
  const downloads = [];
  const menus = rows.map((row, index) => row.menu = {
    ...shown, isConnected: true, closest: () => row.menu, click: () => { activeMenu = index; },
  });
  const expand = { ...shown, closest: () => expand, matches: () => !rows[0].expanded,
    click() { for (const row of rows) row.expanded = true; } };
  const subject = { ...shown, after(control) { this.nextElementSibling = control; } };
  const main = { ...shown, querySelectorAll(selector) {
    if (selector.includes('Expand all')) return [expand];
    if (selector.includes('.kv')) return rows;
    if (selector.includes('h2')) return [subject];
    if (selector.includes('More')) return menus.filter((_, i) => rows[i].expanded);
    return [];
  } };
  let job;
  const item = { ...shown, isConnected: true, getAttribute: () => 'Download message',
    closest: () => null, querySelector: () => null, click() {
      downloads.push(activeMenu);
      activeMenu = undefined;
      listener({ action: 'purchasepilot-status', id: job, message: 'Downloaded. Check PurchasePilot for the import result.' });
    } };
  const elements = [];
  let owner;
  const document = {
    documentElement: { setAttribute: (_, value) => { owner = value; }, getAttribute: () => owner },
    createElement() {
      const node = { matches: () => false, classList: { toggle() {} }, append() {}, setAttribute() {}, addEventListener() {} };
      elements.push(node);
      return node;
    },
    querySelectorAll(selector) {
      if (selector.includes('role="main"')) return [main];
      if (selector.includes('menuitem')) return activeMenu === undefined ? [] : [item];
      return [];
    },
  };
  let nextId = 0;
  runInNewContext(readFileSync(new URL('../gmail-demo-extension/gmail.js', import.meta.url), 'utf8'), {
    document, location: new URL('https://mail.google.com/mail/u/0/#inbox/longthreadexample'),
    crypto: { randomUUID: () => String(++nextId) }, window: { addEventListener() {} },
    chrome: { runtime: { getURL: () => '', onMessage: { addListener: fn => { listener = fn; } },
      sendMessage: async message => { job = message.id; return true; } } },
    MutationObserver: class { observe() {} }, setTimeout, clearTimeout,
  });
  listener({ action: 'purchasepilot-toolbar' }, {}, () => {});
  const button = elements[1];
  for (let i = 0; button.disabled && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(downloads, [0, 1, 2]);
  assert.equal(button.disabled, false);
});

test('the toolbar reconnects an open Gmail tab without reloading it', async () => {
  let toolbar;
  let attempts = 0;
  let allowInjection = true;
  let receiver = false;
  const calls = [];
  const noop = { addListener() {} };
  const chrome = {
    action: {
      onClicked: { addListener: listener => { toolbar = listener; } },
      setBadgeText: async ({ text }) => calls.push(text),
      setTitle: async ({ title }) => calls.push(title),
    },
    runtime: { onMessage: noop },
    tabs: {
      onCreated: noop,
      sendMessage: async (tabId, message, options) => {
        assert.equal(tabId, 11);
        assert.equal(options.frameId, 0);
        assert.equal(message.action, 'purchasepilot-toolbar');
        attempts++;
        if (!receiver) throw new Error('Receiving end does not exist');
      },
    },
    scripting: {
      insertCSS: async ({ target, files }) => {
        assert.equal(target.tabId, 11);
        calls.push(files[0]);
        if (!allowInjection) throw new Error('Tab is unavailable');
      },
      executeScript: async ({ target, files }) => {
        assert.equal(target.tabId, 11);
        calls.push(files[0]);
        receiver = true;
      },
    },
    downloads: { onDeterminingFilename: noop, onChanged: noop },
  };
  runInNewContext(readFileSync(new URL('../gmail-demo-extension/downloads.js', import.meta.url), 'utf8'), { chrome, URL });

  const gmail = { id: 11, url: 'https://mail.google.com/mail/u/0/#inbox/example' };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  toolbar(gmail);
  await settle();
  assert.equal(attempts, 2);
  assert.deepEqual(calls.splice(0), ['gmail.css', 'gmail.js', '', 'Add open Gmail message to PurchasePilot']);
  toolbar(gmail);
  await settle();
  assert.equal(attempts, 3);
  assert.deepEqual(calls.splice(0), ['', 'Add open Gmail message to PurchasePilot']);

  toolbar({ ...gmail, url: 'https://example.test/' });
  await settle();
  assert.equal(attempts, 3);
  assert.deepEqual(calls.splice(0), ['!', 'Open a message in Gmail to use PurchasePilot']);

  receiver = allowInjection = false;
  toolbar(gmail);
  await settle();
  assert.deepEqual(calls, ['gmail.css', '!', 'Could not reconnect the PurchasePilot shortcut. Reload this Gmail tab and try again.']);
});
