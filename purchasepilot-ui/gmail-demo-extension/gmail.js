(() => {
  if (location.origin !== 'https://mail.google.com' || !location.pathname.startsWith('/mail/')) return;
  const ownerAttribute = 'data-purchasepilot-shortcut';
  const owner = crypto.randomUUID();
  document.documentElement.setAttribute(ownerAttribute, owner);
  const ownsShortcut = () => document.documentElement.getAttribute(ownerAttribute) === owner;
  const moreButtons = [
    '[aria-label^="More" i]', '[data-tooltip^="More" i]', '[title^="More" i]',
    '[data-tooltip-text^="More" i]', '.ajv',
  ].join(',');
  const clickTarget = 'button, [role="button"], [aria-haspopup]:not([aria-haspopup="false"]), [tabindex="0"]';
  const replyButtons = '[aria-label^="Reply" i], [data-tooltip^="Reply" i], [title^="Reply" i]';
  const messageBody = '[data-message-id], [data-legacy-message-id], .adn';
  const controls = document.createElement('div');
  controls.className = 'purchasepilot-gmail-control';
  const button = document.createElement('button');
  button.type = 'button';
  button.title = 'Add this conversation to PurchasePilot';
  button.setAttribute('aria-label', button.title);
  const icon = document.createElement('img');
  icon.src = chrome.runtime.getURL('cap-circle.svg');
  icon.alt = '';
  icon.width = icon.height = 30;
  button.append(icon);
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  controls.append(button, status);
  let current;
  let importingThread = false;
  let scheduled = false;
  let previousView;

  function messageMore(button) {
    if (button.closest(messageBody)) return true;
    let container = button.parentElement;
    for (let depth = 0; container && depth < 5; depth++, container = container.parentElement) {
      if (container.matches('[role="main"], body')) break;
      if (container.querySelector(replyButtons)) return true;
    }
    return false;
  }

  const visible = element => element.getClientRects().length && element.checkVisibility({ visibilityProperty: true });
  const clickable = element => element.closest(clickTarget) || element.querySelector(clickTarget) || element;

  function menuNextToReply(main) {
    for (const label of [...main.querySelectorAll(replyButtons)].reverse()) {
      const reply = clickable(label);
      if (!visible(reply)) continue;
      const bounds = reply.getBoundingClientRect();
      let row = reply.parentElement;
      for (let depth = 0; row && depth < 5 && row !== main; depth++, row = row.parentElement) {
        const menus = [...row.querySelectorAll('[aria-haspopup]:not([aria-haspopup="false"]), .ajv')].map(clickable);
        for (const candidate of row.querySelectorAll('button, [role="button"]')) {
          const dots = [...candidate.querySelectorAll('svg circle')];
          if (dots.length === 3 && new Set(dots.map(dot => dot.getAttribute('cx'))).size === 1) menus.push(candidate);
        }
        const match = menus.findLast(menu => {
          if (!visible(menu) || menu === reply || reply.contains(menu) || menu.contains(reply)) return false;
          const box = menu.getBoundingClientRect();
          return box.left >= bounds.right - 2 && box.left - bounds.right < 100 && Math.abs(box.top - bounds.top) < 12;
        });
        if (match) return match;
      }
    }
  }

  function findMessageMenu(main) {
    return [...main.querySelectorAll(moreButtons)].map(clickable)
      .findLast(element => visible(element) && messageMore(element)) || menuNextToReply(main);
  }

  function openEmail() {
    const mains = [...document.querySelectorAll('[role="main"], main')].filter(visible);
    for (const main of mains.reverse()) {
      const subject = [...main.querySelectorAll('h2.hP, h2[tabindex="-1"], h2')].find(visible);
      const menu = findMessageMenu(main);
      const threadRoute = /\/[\w-]{12,}(?:\?|$)/.test(location.hash);
      if (menu || (subject && threadRoute)) return { main, subject, menu };
    }
  }

  function finish(id, text, clear = true) {
    if (current?.id !== id) return;
    current.status.textContent = text;
    if (clear) {
      clearTimeout(current.timeout);
      current.resolve(text.startsWith('Downloaded.'));
      current = undefined;
    }
  }

  async function cancelDownload(id) {
    try { await chrome.runtime.sendMessage({ action: 'purchasepilot-cancel', id }); }
    catch { /* The tab may still hold a script from a previous extension session. */ }
  }

  function downloadItems() {
    return [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')].filter(item =>
      visible(item) && (item.getAttribute('aria-label') || item.innerText).trim() === 'Download message');
  }

  async function download(message, button, status, resolve) {
    if (current) return;
    const id = crypto.randomUUID();
    current = { id, button, status, resolve };
    button.disabled = true;
    status.textContent = 'Preparing message…';
    try {
      const arm = () => chrome.runtime.sendMessage({ action: 'purchasepilot-arm', id });
      const confirm = () => chrome.runtime.sendMessage({ action: 'purchasepilot-click-download', id });
      if (!await arm()) {
        finish(id, 'Wait a moment and try again.');
        return;
      }
      const openItems = new Set(downloadItems());
      message.click();
      let item;
      for (let attempt = 0; attempt < 25 && !item; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 60));
        item = downloadItems().find(candidate => !openItems.has(candidate));
      }
      if (!item) {
        void cancelDownload(id);
        finish(id, 'Gmail didn’t offer a download for this message.');
        return;
      }
      const link = item.closest('a[download]') || item.querySelector('a[download]');
      if (link && new URL(link.href).origin === location.origin) {
        link.target = '_self';
      } else if (!await chrome.runtime.sendMessage({ action: 'purchasepilot-prepare-popup', id })) {
        void cancelDownload(id);
        finish(id, 'Chrome couldn’t allow Gmail’s download window. Check the extension’s permissions and try again.');
        return;
      }
      if (!await confirm() && (!await arm() || !await confirm())) {
        void cancelDownload(id);
        finish(id, 'The shortcut is busy. Wait a moment and try again.');
        return;
      }
      if (!item.isConnected) {
        void cancelDownload(id);
        finish(id, 'Gmail closed the message menu. Click the shortcut again.');
        return;
      }
      current.timeout = setTimeout(() => {
        void cancelDownload(id);
        finish(id, 'Check Chrome’s downloads and PurchasePilot’s Pending Receipts.');
      }, 20_000);
      item.click();
    } catch {
      void cancelDownload(id);
      finish(id, 'Click the PurchasePilot icon in Chrome’s toolbar to reconnect this Gmail tab.');
    }
  }

  async function startDownload() {
    if (!ownsShortcut() || importingThread) return;
    const email = openEmail();
    positionButton(true);
    if (!email?.menu) {
      status.textContent = email ? 'PurchasePilot couldn’t find Gmail’s message menu.' : 'Open a Gmail message first.';
      return;
    }
    const route = location.href;
    importingThread = button.disabled = true;
    let completed = 0;
    try {
      const expandSelector = '[aria-label="Expand all" i], [data-tooltip="Expand all" i], [title="Expand all" i]';
      const expand = [...email.main.querySelectorAll(expandSelector)].find(visible);
      const rows = () => {
        const nodes = [...email.main.querySelectorAll(messageBody + ', .kv')].filter(visible);
        return nodes.filter(node => !nodes.some(parent => parent !== node && parent.contains(node)));
      };
      const expected = rows().length;
      if (expand) clickable(expand).click();
      let menus;
      for (let attempt = 0; attempt < 60; attempt++) {
        if (route !== location.href || !ownsShortcut()) return;
        const messages = rows();
        const collapsed = messages.filter(row => !findMessageMenu(row))
          .map(row => row.matches('.kv') ? row : row.querySelector('.kv')).filter(Boolean);
        if (!expand && collapsed.length && attempt % 10 === 0) {
          for (const row of collapsed) if (row.isConnected && visible(row)) row.click();
        }
        const candidates = messages.map(findMessageMenu);
        if (!collapsed.length && candidates.length >= Math.max(expected, expand ? 2 : 0) && candidates.every(Boolean) &&
            (!expand || !expand.matches(expandSelector) || !visible(expand))) {
          menus = candidates.length ? candidates : [email.menu];
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!menus) {
        status.textContent = 'Could not open every message. Expand the conversation and try again.';
        return;
      }
      for (const menu of menus) {
        if (location.href !== route || !menu.isConnected || !ownsShortcut()) break;
        const delivered = await new Promise(resolve => download(menu, button, status, resolve));
        if (!delivered) break;
        completed++;
      }
      if (completed === menus.length && completed > 1) status.textContent = `Downloaded all ${completed} messages to PurchasePilot.`;
      else if (completed < menus.length) status.textContent = `Downloaded ${completed} of ${menus.length}. ` + status.textContent;
    } finally {
      importingThread = button.disabled = false;
    }
  }

  button.addEventListener('click', event => {
    event.stopPropagation();
    if (event.isTrusted) startDownload();
  });
  function receiveMessage(message, sender, respond) {
    if (!ownsShortcut()) return;
    if (message.action === 'purchasepilot-status') finish(message.id, message.message, message.message !== 'Sending to PurchasePilot…');
    if (message.action === 'purchasepilot-toolbar') {
      respond(true);
      startDownload();
    }
  }

  function positionButton(force = false) {
    scheduled = false;
    if (!ownsShortcut()) {
      observer.disconnect();
      window.removeEventListener('hashchange', schedule);
      try { chrome.runtime.onMessage.removeListener(receiveMessage); } catch {}
      controls.remove();
      return;
    }
    if (location.hash !== previousView) {
      previousView = location.hash;
      if (!current) status.textContent = '';
    }
    const email = openEmail();
    for (const other of document.querySelectorAll('.purchasepilot-gmail-control')) {
      if (other !== controls) other.hidden = true;
    }
    if (!email && !current && !force && !status.textContent) {
      controls.remove();
      return;
    }
    controls.classList.toggle('purchasepilot-gmail-floating', !email?.subject);
    if (email?.subject) {
      let anchor = email.subject;
      // A script from before the upgrade may still position its hidden button after the subject.
      while (anchor.nextElementSibling?.matches('.purchasepilot-gmail-control[hidden]')) anchor = anchor.nextElementSibling;
      if (anchor.nextElementSibling !== controls) anchor.after(controls);
    } else if (controls.parentElement !== document.body) {
      document.body.append(controls);
    }
  }
  function schedule() {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(() => positionButton());
    }
  }
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: [ownerAttribute] });
  chrome.runtime.onMessage.addListener(receiveMessage);
  window.addEventListener('hashchange', schedule);
  positionButton();
})();
