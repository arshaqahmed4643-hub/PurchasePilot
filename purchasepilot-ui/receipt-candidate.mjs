import { emailHtmlText, parseEmail, readEmail } from './email.mjs';
import { receiptTotal } from './dist/receipt-ocr.js';
import { validatePurchase } from './dist/model.js';

const receiptSubject = /\b(?:(?:e-?)?receipt|proof of payment|tax invoice paid)\b/i;
const orderSubject = /\b(?:order (?:confirmation|confirmed|placed)|order(?:\s*(?:#|number)\s*[\w-]+)?\s+(?:has been )?processed|your order (?:at|from))\b/i;
const alertSubject = /\b(?:(?:transaction|purchase|charge) (?:alert|notification|confirmation|details)|card (?:was |has been )?used)\b/i;
const paidSubject = /\b(?:payment (?:received|confirmed|successful)|(?:we |you )?(?:have )?received your payment|(?:thanks|thank you) for (?:your )?(?:payment|purchase|donation)|(?:you were|we) charged)\b/i;
const statusSubject = /\b(?:shipped|out for delivery|delivered|tracking update|ready for (?:pickup|collection)|pickup order is ready|refund(?:s|ed)?|return (?:label|confirmation)|declined|cancell?ed|failed|payment (?:due|reminder|scheduled|pending)|invoice (?:due|reminder)|abandoned cart|back in stock)\b/i;
const promotionSubject = /\b(?:next purchase|coupon|(?:promo|discount) code|flash sale|receipt preview|sample receipt|shop (?:now|today)|(?:save|spend|get)\s+(?:up to\s+)?(?:\$|\d+%))\b/i;
const paidTotal = /^\s*(?:amount|total) (?:paid|charged)\b/i;
const purchaseStatus = /^\s*(?:(?:payment|transaction) status\s*[:=]\s*(?:unpaid|pending|processing|scheduled|awaiting payment)|(?:payment|transaction|order) status\s*[:=]\s*(?:failed|declined|cancell?ed|refunded|reversed))\b/im;
const promotionalOffer = /^\s*(?:estimated (?:grand |order )?total|cart total|price estimate|quote total|(?:use|enter) (?:promo|discount|coupon) code)\b/im;
const paidLine = /^\s*(?:(?:your )?payment (?:was |has been )?(?:received|completed|successful)|(?:we |you )?(?:have )?received your payment|we charged (?:your|the)|paid on\s+\S+|payment status\s*[:=]\s*paid\b)/im;
const outsideUsd = /(?:^|\n)\s*(?:(?:currency|price currency)\s*[:=]\s*(?!USD\b)[A-Z]{3}\b|(?:(?:grand|order|final) total|(?:amount|total) (?:paid|charged)|total|amount)\s*[:=]?\s*(?:[€£¥₹]|(?:[ACNZ]|HK|SG)\$|RM\s*\d|(?:EUR|GBP|CAD|AUD|NZD|JPY|INR|MYR|SGD|HKD|MXN|CHF|BRL|CNY|SEK|NOK|DKK|PLN)\b|(?:\$\s*)?[\d,.]+\s+(?:EUR|GBP|CAD|AUD|NZD|JPY|INR|MYR|SGD|HKD|MXN|CHF|BRL|CNY|SEK|NOK|DKK|PLN)\b))/i;
const directTransfer = /\b(?:between your own accounts|to your (?:linked |own )?(?:bank|checking|savings) account|bank transfer|balance transfer|cash out|funds available for investing|payment to your (?:credit )?card)\b/i;
const cardBill = /\b(?:available credit|card balance|minimum payment due|payment towards your (?:credit )?card|payment applied to your account balance)\b/i;
const orderReference = /\b(?:order|invoice|receipt)\s*(?:#|(?:number|no\.?|id)\s*[:#]?)\s*([a-z\d][a-z\d-]{2,63})\b/gi;

function originalText(source = '') {
  return source.replace(/\u00a0/g, ' ').split(/^\s*(?:On .+wrote:|-+\s*(?:Original|Forwarded) Message\s*-+)\s*$/im)[0]
    .split(/\r?\n/).filter(line => !/^\s*>/.test(line)).join('\n').slice(0, 150000);
}

function hasStructuredOrder(html) {
  if (typeof html !== 'string') return false;
  if (/<[a-z][^>]*\bitemtype\s*=\s*["']https?:\/\/schema\.org\/Order["']/i.test(html)) return true;
  for (const [, source] of html.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(source);
      const entries = Array.isArray(data) ? data : [data, ...(Array.isArray(data?.['@graph']) ? data['@graph'] : [])];
      if (entries.some(entry => [entry?.['@type']].flat().some(type =>
        typeof type === 'string' && /^(?:https?:\/\/schema\.org\/)?Order$/i.test(type)))) return true;
    } catch {
      // Some senders include invalid JSON-LD. The visible subject and body still provide evidence.
    }
  }
  return false;
}

// The automatic importer can use this before writing anything to PurchasePilot.
// A review result is a candidate receipt with details that need human confirmation.
export async function classifyReceiptEmail(bytes, parsedMail) {
  const mail = parsedMail ?? await parseEmail(bytes).catch(() => null);
  if (!mail) return { action: 'skip', reason: 'invalid-email' };
  const subject = (mail.subject || '').trim();
  const topic = subject.replace(/^(?:(?:re|fw|fwd)\s*:\s*)+/i, '');
  const text = [originalText(mail.text), originalText(emailHtmlText(mail))].join('\n');
  const skip = reason => ({ action: 'skip', reason });
  const receipt = receiptSubject.test(topic);
  const order = orderSubject.test(topic) || hasStructuredOrder(mail.html);
  const alert = alertSubject.test(topic);
  const lines = text.split('\n');
  const charged = lines.flatMap((line, index) => {
    if (!paidTotal.test(line)) return [];
    const next = lines[index + 1] || '';
    const total = receiptTotal(line) || (/^\s*(?:USD\s*|US\$|\$)?\s*\d/i.test(next) && receiptTotal(line + '\n' + next));
    return total ? [total.amount] : [];
  });
  const paid = paidSubject.test(topic) || paidLine.test(text) || charged.length > 0;
  const receiptAttachment = mail.attachments.some(attachment =>
    /\breceipt\b/i.test(attachment.filename || '') && /^(?:application\/pdf|image\/(?:jpeg|png|webp))$/i.test(attachment.mimeType));

  if (statusSubject.test(topic) || purchaseStatus.test(text)) return skip('non-purchase-status');
  if (promotionSubject.test(topic) || (!receipt && !order && !alert && !paid && promotionalOffer.test(text))) return skip('promotion');
  if (directTransfer.test(topic) ||
      (!receipt && !order && !alert && (cardBill.test(text) || directTransfer.test(text.slice(0, 1200))))) {
    return skip('account-payment-or-transfer');
  }
  if (!(receipt || order || alert || paid || receiptAttachment || /^you (?:have )?paid\b/i.test(topic))) {
    return skip('no-purchase-evidence');
  }
  const parsed = await readEmail(bytes, mail);
  const fields = { ...parsed, category: parsed.category || 'Other' };
  if (fields.store && /^(?:your receipt|receipt|order confirmation|thank you for your order)[.!]?$/i.test(fields.item?.trim() || '')) {
    fields.item = 'Purchase at ' + fields.store;
  }
  const review = reason => ({ action: 'review', reason, fields });
  if (fields.cardAlert && !fields.store && !fields.amount && !fields.date) return skip('unrecognized-card-activity');
  if (fields.payment && !receipt && !order && !alert) return review('merchant-payment-not-confirmed');
  if (outsideUsd.test(text)) return review('currency');
  if (/^(?:re|fw|fwd)\s*:/i.test(subject)) return review('quoted-or-forwarded');
  if (validatePurchase(fields)) return review('missing-or-ambiguous-fields');
  if (charged.some(amount => amount !== fields.amount)) return review('conflicting-totals');
  if (!fields.cardAlert && !paid && /\b(?:amount|total|balance) due\b/i.test(text)) return review('payment-not-confirmed');
  const references = new Set([...(topic + '\n' + text).matchAll(orderReference)]
    .map(match => match[1].toLowerCase()).filter(id => /\d/.test(id)));
  return { action: 'save', reason: 'purchase-confirmed', fields,
    reference: references.size === 1 ? { number: references.values().next().value, sender: mail.from?.address } : undefined };
}
