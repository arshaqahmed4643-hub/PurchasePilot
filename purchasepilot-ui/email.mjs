import PostalMime, { addressParser } from 'postal-mime';
import { convert } from 'html-to-text';
import { getDocumentProxy } from 'unpdf';
import { cardAlertFields } from './card-alert.mjs';
import { paymentEmailFields } from './payment-email.mjs';
import { receiptFields, receiptTotal } from './dist/receipt-ocr.js';
import { purchaseDateDetails, returnDeadline, warrantyExpiration } from './dist/receipt-date.js';
import { localDate, today } from './dist/model.js';

export async function parseEmail(bytes) {
  const mail = await PostalMime.parse(bytes);
  if (!mail.from && !mail.subject && !mail.messageId) throw new Error('Missing email headers');
  return mail;
}

function emailDateFallback(mail, forwarded) {
  const headers = forwarded ? [] : mail.headers
    .filter(({ key, value }) => ['received', 'x-received'].includes(key) && value.includes(';'))
    .map(({ value }) => [value.slice(value.lastIndexOf(';') + 1).trim(), 'email-received']);
  headers.push([forwarded ? forwarded.date : mail.date, 'email-sent']);
  for (const [value, dateSource] of headers) {
    if (!value) continue;
    const timestamp = new Date(value);
    if (!Number.isFinite(timestamp.getTime())) continue;
    const date = localDate(timestamp);
    if (date <= today()) return { date, dateSource };
  }
  return {};
}

export async function pdfText(bytes) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const pages = [];
    for (let i = 1; i <= Math.min(pdf.numPages, 10); i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join(''));
    }
    return pages.join('\n');
  } finally {
    await pdf.cleanup();
  }
}

export function emailHtmlText(mail) {
  return mail.html ? convert(mail.html, {
    wordwrap: false, selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'td', format: 'block', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
      { selector: 'th', format: 'block', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
    ],
  }) : '';
}

export async function emailPdfTexts(mail) {
  const attachments = mail.attachments.filter(a => a.mimeType === 'application/pdf' || /\.pdf$/i.test(a.filename || '')).slice(0, 3);
  const parts = [];
  for (const file of attachments) {
    const text = await pdfText(file.content).catch(() => '');
    if (text) parts.push(text);
  }
  return parts;
}

const forwardedMarker = /^(?:[-_]+\s*)?(?:begin forwarded message|forwarded message|original message)(?:\s*:|\s*[-_]+)?$/i;
const emailHeader = /^(?:from|to|cc|date|sent|subject|reply-to):/i;
const personalMail = /^(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|aol|icloud|me|mac|proton|protonmail|pm|gmx|cox|comcast|verizon|att|sbcglobal)\./i;

function hasBusinessAddress(sender) {
  const domain = sender?.address?.split('@').at(-1);
  return Boolean(domain?.includes('.') && !personalMail.test(domain));
}

function businessSender(sender) {
  if (!hasBusinessAddress(sender)) return '';
  const name = sender.name?.trim().replace(/\s+(?:protection team|(?:customer )?(?:service|support)(?: team)?|billing team|order confirmations?|receipts?|notifications?)$/i, '');
  return name && !/^(?:orders?|receipts?|notifications?|support|customer service|billing|sales|no[- ]?reply)(?: team)?$/i.test(name) ? name : '';
}

function forwardedReceipt(text, forwardedSubject) {
  const lines = (text || '').split(/\r?\n/).map(line => line.replace(/^(?:[ \t]*>[ \t]?)+/, '').trim()).filter(Boolean);
  const marker = lines.findIndex(line => forwardedMarker.test(line));
  if (marker < 0 && !forwardedSubject) return;
  const from = lines.findIndex((line, index) => index > marker && index <= marker + 12 && /^from:/i.test(line));
  if (from < 0) return { lines: lines.slice(marker + 1) };
  let end = from + 1;
  while (end < lines.length && emailHeader.test(lines[end])) end++;
  const hasOtherHeader = end > from + 1;
  const sender = marker >= 0 || hasOtherHeader ? addressParser(lines[from].slice(5).trim())[0] : undefined;
  const subject = sender && lines.slice(from + 1, end).find(line => /^subject:/i.test(line))?.slice(8).trim();
  const date = sender && lines.slice(from + 1, end).find(line => /^(?:date|sent):/i.test(line))?.slice(5).trim();
  return { sender, subject, date, lines: lines.slice(sender ? end : marker + 1) };
}

export async function readEmail(bytes, mail = undefined) {
  mail ??= await parseEmail(bytes);
  const htmlText = emailHtmlText(mail);
  const parts = [mail.text?.trim() || htmlText];
  parts.push(...await emailPdfTexts(mail));
  const body = parts.join('\n\n').slice(0, 150000);
  const lines = body.split(/\r?\n/).map(line => line.trim());
  const warranty = lines.filter(line => /\b(warrant(?:y|ies)|guarantee)\b/i.test(line));
  const forwardedSubject = /^\s*fw(?:d)?\s*:/i.test(mail.subject || '');
  const alternatives = [mail.text, htmlText];
  const forwardedAlternatives = alternatives.map(text => forwardedReceipt(text, forwardedSubject));
  const forwards = forwardedAlternatives.filter(Boolean);
  const forward = forwards.find(message => businessSender(message.sender)) ||
    forwards.find(message => message.sender) || forwards.find(message => message.lines.length) || forwards[0];
  const alertSources = alternatives.map((source, index) => {
    if (!forward) return source;
    const message = forwardedAlternatives[index];
    return message && message.sender?.address?.toLowerCase() === forward.sender?.address?.toLowerCase()
      ? message.lines.join('\n') : '';
  }).filter(Boolean).map(source => source.slice(0, 150000));
  const sender = forward ? forward.sender : mail.from;
  const subject = forward?.subject || mail.subject || '';
  const attachments = mail.attachments.map(a => a.filename || a.mimeType);
  const preview = (evidence, content = body) =>
    [mail.subject, mail.from?.address, evidence, content, attachments.length && 'Attachments: ' + attachments.join(', ')].filter(Boolean).join('\n\n');
  const payment = paymentEmailFields(sender, subject, ...alertSources);
  if (payment) {
    const { evidence, hasDate, ...fields } = payment;
    const fallback = fields.payment && !hasDate ? emailDateFallback(mail, forward) : {};
    return { ...fields, ...fallback, preview: preview(evidence) };
  }
  const cardAlert = cardAlertFields(sender, subject, ...alertSources);
  if (cardAlert) {
    const { evidence, ...fields } = cardAlert;
    return { ...fields, cardAlert: true, preview: preview(evidence, htmlText || body) };
  }
  const embedded = mail.attachments.filter(a => ['image/jpeg','image/png','image/webp'].includes(a.mimeType))
    .sort((a,b) => b.content.byteLength - a.content.byteLength)[0];
  const merchant = businessSender(forward ? forward.sender : mail.from);
  const orderLines = (forward?.lines || lines).filter(line =>
    !emailHeader.test(line) && !/\b(warranty|deliver(?:ed|y)|ships?|estimated)\b/i.test(line));
  const cleaned = orderLines.join('\n').replace(/\border total\b/gi, 'Grand total');
  const excludedMerchants = [...(mail.to || []), ...(mail.cc || []), ...(forward || !merchant ? [mail.from] : [])]
    .map(person => person?.name).filter(Boolean);
  const fields = receiptFields(cleaned, merchant, {
    allowUnlabeledMerchant: !forward && hasBusinessAddress(mail.from), excludedMerchants, categoryHint: mail.subject,
  });
  const sources = [...parts, htmlText].map(part => part.slice(0, 150000));
  const total = receiptTotal(...sources);
  const { date: receiptDate, ambiguous } = purchaseDateDetails(...sources);
  const { date, dateSource } = receiptDate || ambiguous ? { date: receiptDate } : emailDateFallback(mail);
  return {
    ...fields, date, dateSource, returnBy: returnDeadline(date, ...sources),
    amount: total?.amount, item: fields.item || mail.subject?.slice(0,120),
    notes: warranty.join('\n').slice(0,1000), warrantyEnd: warrantyExpiration(date, ...sources) || '',
    preview: preview(total?.evidence),
    embedded: embedded && { type: embedded.mimeType, data: Buffer.from(embedded.content).toString('base64') },
  };
}
