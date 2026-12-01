import PostalMime from 'postal-mime';
import { convert } from 'html-to-text';
import { getDocumentProxy } from 'unpdf';
import { receiptFields } from './dist/receipt-ocr.js';
import { purchaseDate, returnDeadline } from './dist/receipt-date.js';
import { validDate } from './dist/model.js';

export async function parseEmail(bytes) {
  const mail = await PostalMime.parse(bytes);
  if (!mail.from && !mail.subject && !mail.messageId) throw new Error('Missing email headers');
  return mail;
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

function emailTotal(parts) {
  const candidates = [];
  const pattern = /\b(grand total|order total|total (?:charged|paid|due)|amount (?:charged|paid|due)|total)\b[\s:|=–-]*(?:(?:USD|US\$|\$)\s*){0,2}((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})(?![\d.,])/gi;
  for (const part of parts) {
    for (const match of part.matchAll(pattern)) {
      if (/(?:sub|estimated|item|tax|savings|discount|line)[ -]*$/i.test(part.slice(Math.max(0, match.index - 18), match.index))) continue;
      const amount = match[2].replaceAll(',', '');
      if (+amount <= 0 || +amount > 9999999.99) continue;
      const label = match[1].toLowerCase();
      const rank = ['grand total','order total'].includes(label) ? 3 : label === 'total' ? 1 : 2;
      candidates.push({ amount, rank, evidence: match[0].replace(/\s+/g, ' ') });
    }
  }
  const highest = Math.max(...candidates.map(c => c.rank));
  const best = candidates.filter(c => c.rank === highest);
  if (best.length && best.every(c => c.amount === best[0].amount)) return best[0];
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

export async function readEmail(bytes) {
  const mail = await parseEmail(bytes);
  const htmlText = emailHtmlText(mail);
  const parts = [mail.text?.trim() || htmlText];
  parts.push(...await emailPdfTexts(mail));
  const body = parts.join('\n\n').slice(0, 150000);
  const lines = body.split(/\r?\n/).map(line => line.trim());
  const warranty = lines.filter(line => /\b(warrant(?:y|ies)|guarantee)\b/i.test(line));
  const orderLines = lines.filter(line => !/\b(warranty|deliver(?:ed|y)|ships?|estimated)\b/i.test(line));
  const merchant = mail.from?.name || mail.from?.address?.split('@')[1] || '';
  const cleaned = orderLines.join('\n').replace(/\border total\b/gi, 'Grand total');
  const fields = receiptFields([merchant, cleaned].filter(Boolean).join('\n'));
  const total = emailTotal([...parts, htmlText].map(part => part.slice(0,150000).replace(/\u00a0/g, ' ')));
  const end = warranty.join('\n').match(/(?:expires?|ends?|valid through)\s*(?:on\s+)?[: -]*\s*(\d{4}-\d{2}-\d{2})/i)?.[1];
  const attachments = mail.attachments.map(a => a.filename || a.mimeType);
  const embedded = mail.attachments.filter(a => ['image/jpeg','image/png','image/webp'].includes(a.mimeType))
    .sort((a,b) => b.content.byteLength - a.content.byteLength)[0];
  const sources = [...parts, htmlText].map(part => part.slice(0, 150000));
  const date = purchaseDate(...sources);
  return {
    ...fields, date, returnBy: returnDeadline(date, ...sources),
    amount: total?.amount, store: merchant.slice(0, 80), item: mail.subject?.slice(0,120),
    notes: warranty.join('\n').slice(0,1000), warrantyEnd: end && validDate(end) ? end : '',
    preview: [mail.subject, mail.from?.address, total?.evidence, body, attachments.length && 'Attachments: ' + attachments.join(', ')].filter(Boolean).join('\n\n'),
    embedded: embedded && { type: embedded.mimeType, data: Buffer.from(embedded.content).toString('base64') },
  };
}
