function showReceiptHome() {
  return receiptCard_('Open a receipt or warranty email to add it to PurchasePilot.', false, Boolean(hostedConnector_()));
}

function showReceiptCard() {
  const connected = Boolean(connector_());
  const canPair = Boolean(hostedConnector_());
  return receiptCard_(connected
    ? 'Send this email and its attachments to PurchasePilot. It will appear under Pending Receipts when PurchasePilot syncs.'
    : canPair ? 'Connect Gmail to PurchasePilot once to start saving emails.' : 'Gmail setup is unavailable right now.', connected, canPair);
}

function receiptCard_(description, connected, canPair) {
  const section = CardService.newCardSection()
    .addWidget(CardService.newTextParagraph().setText(description));
  if (connected) {
    section.addWidget(CardService.newTextButton().setText('Add to Receipt Library')
      .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
      .setOnClickAction(CardService.newAction().setFunctionName('saveOpenReceipt')));
  }
  if (canPair) {
    section.addWidget(CardService.newTextButton().setText('Get pairing code')
      .setOnClickAction(CardService.newAction().setFunctionName('getPairingCode')));
  }
  return CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle('PurchasePilot'))
    .addSection(section)
    .build();
}

function hostedConnector_() {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('PURCHASEPILOT_RECEIPT_URL') || '';
  const token = props.getProperty('PURCHASEPILOT_GMAIL_ADDON_TOKEN') || '';
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?\/gmail\/receipts$/i.test(url) ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(token)) return null;
  return { url, token };
}

function connector_() {
  const hosted = hostedConnector_();
  if (hosted) {
    const token = PropertiesService.getUserProperties().getProperty('PURCHASEPILOT_GMAIL_UPLOAD_TOKEN') || '';
    return /^[A-Za-z0-9_-]{43,128}$/.test(token) ? { url: hosted.url, token, hosted: true } : null;
  }
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('PURCHASEPILOT_RECEIPT_URL') || '';
  const token = props.getProperty('PURCHASEPILOT_IMPORT_TOKEN') || '';
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?\/gmail\/receipts$/i.test(url) ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(token)) return null;
  return { url, token };
}

function getPairingCode() {
  const connector = hostedConnector_();
  if (!connector) return receiptNotification_('Gmail setup is unavailable right now.');
  const lock = LockService.getUserLock();
  if (!lock.tryLock(3000)) return receiptNotification_('A pairing request is already in progress.');
  try {
    const properties = PropertiesService.getUserProperties();
    const uploadToken = properties.getProperty('PURCHASEPILOT_GMAIL_UPLOAD_TOKEN');
    const url = connector.url.replace(/\/receipts$/, '/connections');
    if (uploadToken) {
      const status = UrlFetchApp.fetch(url, {
        headers: { Authorization: 'Bearer ' + uploadToken }, followRedirects: false, muteHttpExceptions: true,
      });
      if (status.getResponseCode() === 200 && JSON.parse(status.getContentText()).connected) {
        return receiptNotification_('Gmail is already connected. Disconnect it in PurchasePilot before pairing again.');
      }
      if (![200, 401].includes(status.getResponseCode())) return receiptNotification_('Could not check your connection. Try again.');
      const code = properties.getProperty('PURCHASEPILOT_GMAIL_PAIR_CODE');
      const expires = Number(properties.getProperty('PURCHASEPILOT_GMAIL_PAIR_EXPIRY'));
      if (status.getResponseCode() === 200 && expires > Date.now() && /^[A-Za-z0-9_-]{22}$/.test(code || '')) {
        return pairingCard_(code);
      }
    }
    const response = UrlFetchApp.fetch(url, {
      method: 'post', headers: { Authorization: 'Bearer ' + connector.token },
      followRedirects: false, muteHttpExceptions: true,
    });
    if (response.getResponseCode() !== 201) return receiptNotification_('Could not get a pairing code. Try again.');
    const { token, code, expires } = JSON.parse(response.getContentText());
    if (!/^[A-Za-z0-9_-]{22}$/.test(code || '') || !/^[A-Za-z0-9_-]{43,128}$/.test(token || '')) {
      return receiptNotification_('Could not get a pairing code. Try again.');
    }
    properties.setProperties({
      PURCHASEPILOT_GMAIL_UPLOAD_TOKEN: token,
      PURCHASEPILOT_GMAIL_PAIR_CODE: code,
      PURCHASEPILOT_GMAIL_PAIR_EXPIRY: String(expires),
    });
    return pairingCard_(code);
  } catch {
    return receiptNotification_('Could not contact PurchasePilot. Try again.');
  } finally {
    lock.releaseLock();
  }
}

function pairingCard_(code) {
  const section = CardService.newCardSection()
    .addWidget(CardService.newTextParagraph().setText('Copy this code into Settings → Gmail in PurchasePilot. It expires after 10 minutes.'))
    .addWidget(CardService.newTextInput().setFieldName('purchasePilotPairingCode').setTitle('Pairing code').setValue(code));
  const card = CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle('Connect PurchasePilot'))
    .addSection(section).build();
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(card)).build();
}

function saveOpenReceipt(event) {
  const connector = connector_();
  const { messageId, accessToken } = event?.gmail || {};
  if (!connector) return receiptNotification_('Connect PurchasePilot before saving receipts.');
  if (!messageId || !accessToken) return receiptNotification_('Reopen the receipt email and try again.');

  try {
    GmailApp.setCurrentMessageAccessToken(accessToken);
    const message = GmailApp.getMessageById(messageId);
    const subject = message.getSubject().replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 150);
    const name = (subject || 'Gmail receipt') + '.eml';
    const bytes = Utilities.newBlob(message.getRawContent(), 'message/rfc822').getBytes();
    if (bytes.length > 12 * 1024 * 1024) return receiptNotification_('This email exceeds the 12 MiB receipt upload limit.');
    const response = UrlFetchApp.fetch(connector.url, {
      method: 'post',
      contentType: 'message/rfc822',
      payload: bytes,
      headers: {
        Authorization: 'Bearer ' + connector.token,
        'X-Receipt-Name': encodeURIComponent(name),
      },
      followRedirects: false,
      muteHttpExceptions: true,
    });
    const status = response.getResponseCode();
    if (status === 202) return receiptNotification_('Queued for PurchasePilot. Check Purchases or Pending Receipts after the app syncs.');
    if (status === 200) {
      try {
        if (JSON.parse(response.getContentText()).imported) return receiptNotification_('Duplicate email: PurchasePilot already received this message.');
      } catch {}
      return receiptNotification_('This email is already queued for PurchasePilot.');
    }
    if (status === 409) return receiptNotification_('Paste your pairing code into Settings → Gmail in PurchasePilot first.');
    if (status === 401 && connector.hosted) return receiptNotification_('Gmail is disconnected. Select Get pairing code to connect again.');
    if (status === 413) return receiptNotification_('This email exceeds the receipt upload limit.');
    if (status === 429) return receiptNotification_('The PurchasePilot queue is full. Open the app to sync, then try again.');
  } catch {
    return receiptNotification_('Could not read the email or reach PurchasePilot. Try again.');
  }
  return receiptNotification_('PurchasePilot could not save this email. Check the connector and try again.');
}

function receiptNotification_(text) {
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(text))
    .build();
}
