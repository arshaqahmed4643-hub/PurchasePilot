const gmailOrigin = 'https://mail.google.com';
const importFolder = 'PurchasePilot Gmail Imports';
const gmailPopupPattern = gmailOrigin + '/*';
let pending;
const routed = new Map();
let popupTimer;
// Clear any rule left by an interrupted extension session. clear() only removes this extension's rules.
let popupOperation = chrome.contentSettings?.popups.clear({ scope: 'regular' }).catch(() => {}) ?? Promise.resolve();

function releasePopupPermission() {
  if (popupTimer === undefined) return;
  clearTimeout(popupTimer);
  popupTimer = undefined;
  popupOperation = popupOperation.then(() => chrome.contentSettings?.popups.clear({ scope: 'regular' })).catch(() => {});
}

function allowDownloadPopup(job) {
  const operation = popupOperation.then(async () => {
    const popups = chrome.contentSettings.popups;
    if ((await popups.get({ primaryUrl: gmailOrigin })).setting === 'allow') return true;
    if (pending !== job || job.expires <= Date.now()) return false;
    await popups.set({ primaryPattern: gmailPopupPattern, setting: 'allow', scope: 'regular' });
    if (pending !== job || job.expires <= Date.now()) {
      await popups.clear({ scope: 'regular' });
      return false;
    }
    popupTimer = setTimeout(releasePopupPermission, 5_000);
    return true;
  });
  popupOperation = operation.catch(() => {});
  return operation;
}

chrome.action.onClicked.addListener(tab => {
  if (tab.id !== undefined) void activateShortcut(tab).catch(() => {});
});

function isGmailUrl(value) {
  try { return new URL(value).origin === gmailOrigin; }
  catch { return false; }
}

async function activateShortcut(tab) {
  const tabId = tab.id;
  let title = 'Add open Gmail message to PurchasePilot';
  let text = '';
  if (!isGmailUrl(tab.url) || !new URL(tab.url).pathname.startsWith('/mail/')) {
    title = 'Open a message in Gmail to use PurchasePilot';
    text = '!';
  } else {
    const send = () => chrome.tabs.sendMessage(tabId, { action: 'purchasepilot-toolbar' }, { frameId: 0 });
    try {
      await send();
    } catch {
      try {
        // Chrome does not attach a new content script to an already open page after an extension reload.
        const target = { tabId };
        await chrome.scripting.insertCSS({ target, files: ['gmail.css'] });
        await chrome.scripting.executeScript({ target, files: ['gmail.js'] });
        await send();
      } catch {
        title = 'Could not reconnect the PurchasePilot shortcut. Reload this Gmail tab and try again.';
        text = '!';
      }
    }
  }
  await Promise.all([chrome.action.setBadgeText({ tabId, text }), chrome.action.setTitle({ tabId, title })]);
}

function notify(tabId, id, message) {
  void chrome.tabs.sendMessage(tabId, { action: 'purchasepilot-status', id, message }).catch(() => {});
}

chrome.tabs.onCreated.addListener(tab => {
  if (!pending?.openingUntil || pending.openingUntil < Date.now() || tab.openerTabId !== pending.tabId || !tab.active) return;
  // Gmail may briefly activate a download tab. Restore focus but let Chrome close its tab.
  void chrome.tabs.update(pending.tabId, { active: true }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.frameId !== 0 || sender.tab?.id === undefined || !isGmailUrl(sender.url) || typeof message.id !== 'string') return;
  if (message.action === 'purchasepilot-arm') {
    if (pending && pending.expires > Date.now()) {
      respond(false);
      return;
    }
    pending = { id: message.id, tabId: sender.tab.id, expires: Date.now() + 12_000 };
    respond(true);
  } else if (message.action === 'purchasepilot-click-download') {
    const ready = pending?.id === message.id && pending.tabId === sender.tab.id && pending.expires > Date.now();
    if (ready) pending.openingUntil = Date.now() + 800;
    respond(ready);
  } else if (message.action === 'purchasepilot-prepare-popup') {
    if (sender.tab.incognito || pending?.id !== message.id || pending.tabId !== sender.tab.id) {
      respond(false);
      return;
    }
    void allowDownloadPopup(pending).then(respond, () => respond(false));
    return true;
  } else if (message.action === 'purchasepilot-cancel' && pending?.id === message.id && pending.tabId === sender.tab.id) {
    pending = undefined;
    releasePopupPermission();
  }
});

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const name = item.filename.split(/[\\/]/).at(-1);
  if (!pending?.openingUntil || pending.expires < Date.now() || !/\.eml$/i.test(name) ||
      ![item.url, item.finalUrl, item.referrer].some(isGmailUrl) ||
      Date.parse(item.startTime) < pending.expires - 12_000) {
    suggest();
    return;
  }
  const safeName = name.slice(0, -4).replace(/[<>:"|?*\u0000-\u001f]/g, '_').trim().slice(0, 140) || 'Gmail message';
  const { tabId, id } = pending;
  pending = undefined;
  releasePopupPermission();
  routed.set(item.id, { tabId, id });
  suggest({ filename: importFolder + '/' + safeName + '.eml', conflictAction: 'uniquify' });
  notify(tabId, id, 'Sending to PurchasePilot…');
});

chrome.downloads.onChanged.addListener(change => {
  const job = routed.get(change.id);
  if (!job || !['complete', 'interrupted'].includes(change.state?.current)) return;
  routed.delete(change.id);
  if (change.state.current === 'interrupted') {
    notify(job.tabId, job.id, 'Gmail couldn’t finish downloading this message.');
    return;
  }
  void chrome.downloads.search({ id: change.id }).then(([item]) => {
    const delivered = item?.filename.split(/[\\/]/).at(-2) === importFolder;
    notify(job.tabId, job.id, delivered ? 'Downloaded. Check PurchasePilot for the import result.' : 'Chrome saved the message outside the PurchasePilot folder.');
  }).catch(() => notify(job.tabId, job.id, 'Check Pending Receipts in PurchasePilot.'));
});
