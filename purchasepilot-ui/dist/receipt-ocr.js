import { centsFromInput } from './model.js';
import { purchaseDate, returnDeadline } from './receipt-date.js';

let scriptReady;

const categoryClues = [
  ['Electronics', /\b(electronics|best buy|micro center|gamestop)\b/i, /\b(usb(?:-c)?|hdmi|earbuds|headphones|charger|laptop|keyboard|monitor)\b/i],
  ['Clothing', /\b(clothing|apparel|outfitters|old navy|uniqlo)\b/i, /\b(shirts?|jeans|socks|pullover|hoodie|jacket|sneakers)\b/i],
  ['Home', /\b(home|hardware|furniture|ikea|lowe'?s)\b/i, /\b(desk lamp|desk mat|bedding|curtains|cookware|paint roller|bath towel)\b/i],
  ['Groceries', /\b(grocer(?:y|ies)?|supermarket|aldi|kroger|trader joe'?s|whole foods)\b/i, /\b(rolled oats|yogurt|apples|bananas|eggs|milk|produce|ground beef)\b/i],
  ['Food', /\b(restaurant|pizzeria|cafe|coffee shop|diner|taqueria|bistro)\b/i, /\b(pizza|burritos?|cheeseburgers?|lattes?|cappuccinos?|espressos?|dine[- ]in|takeout)\b/i],
  ['Health', /\b(pharmacy|health supply|cvs|walgreens|rite aid)\b/i, /\b(thermometer|cold pack|bandages|vitamins|ibuprofen|acetaminophen|first aid)\b/i],
];

function suggestCategory(store, text) {
  const name = (store || '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/[’']/g, '').toLowerCase();
  const chains = [
    ['Food', /\b(starbucks|dunkin|mcdonalds|chipotle|panera|burger king|subway)\b/],
    ['Groceries', /\b(publix|safeway|wegmans|stop [&+] shop|market basket|food lion)\b/],
    ['Clothing', /\b(nike|adidas|gap|h&m|marshalls)\b/],
    ['Home', /\b(home depot|ace hardware|lowes)\b/],
    ['Electronics', /\b(best\s*buy|micro\s*center)\b/],
  ];
  const known = chains.find(([, pattern]) => pattern.test(name));
  if (known) return known[0];
  const itemLines = text.split('\n').filter(line => !/\b(?:survey|coupon|next purchase|returns? policy|visit us|savings club)\b/i.test(line));
  const matches = categoryClues.map(([category, merchant, items]) => ({
    category,
    merchant: merchant.test(name),
    score: new Set(itemLines.join(' ').toLowerCase().match(new RegExp(items.source, 'gi')) || []).size,
  })).sort((a, b) => b.score - a.score);
  const byName = matches.filter(match => match.merchant);
  if (byName.length === 1) return byName[0].category;
  if (matches[0].score > matches[1].score) return matches[0].category;
}

function loadTesseract() {
  if (!scriptReady) {
    scriptReady = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/ocr/tesseract.min.js';
      script.onload = () => {
        if (globalThis.Tesseract) resolve(globalThis.Tesseract);
        else reject(new Error('The text recognition engine did not start.'));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error('The text recognition engine could not be loaded.'));
      };
      document.head.append(script);
    }).catch(error => {
      scriptReady = undefined;
      throw error;
    });
  }
  return scriptReady;
}

export async function scanReceipt(image, setProgress) {
  const tesseract = await loadTesseract();
  const assets = new URL('/ocr/', location.origin);
  const worker = await new Promise((resolve, reject) => {
    // Language initialization failures can surface through errorHandler without settling createWorker.
    tesseract.createWorker('eng', tesseract.OEM.LSTM_ONLY, {
      corePath: assets.href,
      langPath: assets.href,
      workerPath: new URL('worker.min.js', assets).href,
      workerBlobURL: false,
      errorHandler: reject,
      logger: ({ status, progress }) => {
        if (status === 'recognizing text') setProgress(`Reading receipt… ${Math.round(progress * 100)}%`);
      },
    }).then(resolve, reject);
  });
  try {
    const { data } = await worker.recognize(image);
    return receiptFields(data.text);
  } finally {
    await worker.terminate();
  }
}

function merchantName(lines, sender) {
  function clean(line) {
    const name = line.replace(/^[\s*#=~|_-]+|[\s*#=~|_-]+$/g, '')
      .replace(/\s+(?:store\s*)?#\s*\d+.*$/i, '').trim();
    if (name.length > 80 || !/\p{L}{2}/u.test(name) ||
        /(?:@|https?:|www\.|\$|\d[.,]\d{2}\b|\d{3}[- )]+\d{3}|^\d+\s|\.(?:com|net|org)\b)/i.test(name) ||
        /^(?:welcome|thank you|thanks|receipt|customer copy|merchant copy|sales receipt|tax invoice|invoice|order|cashier|register|terminal|transaction|store\s*(?:no|number|\d)|date|tel|phone|total|subtotal|qty|item|description|payment|no.?reply|notifications?|dear|hello|hi)\b/i.test(name) ||
        /\b(?:avenue|street|boulevard|road)\s*$/i.test(name) || /,\s*[A-Z]{2}\s+\d{5}/i.test(name)) return;
    return name;
  }
  const labeled = /^(?:merchant(?: name)?\s*[:=]|sold by\s*:?|welcome to\s+|receipt from\s+|store name\s*:)\s*(.+)$/i;
  const header = [];
  for (const line of lines.slice(0, 14)) {
    if (/^(?:sub\s*total|total|qty|description|item\s+price)\b/i.test(line) || /\d[.,]\d{2}\s*$/.test(line)) break;
    header.push(line);
  }
  for (const line of header) {
    const match = labeled.exec(line);
    if (match && clean(match[1])) return clean(match[1]);
  }
  if (sender && !/\b(?:square|paypal|stripe|clover|toast|shop pay)\b/i.test(sender)) {
    const candidate = clean(sender.replace(/\s+(?:order confirmations?|receipts?|notifications?)$/i, ''));
    if (candidate) return candidate;
  }
  return header.map(clean).find(Boolean);
}

export function receiptFields(text, sender) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const store = merchantName(lines, sender);
  let amount;
  let totalPriority = -1;
  for (const [index, line] of lines.entries()) {
    const label = line.match(/^(grand\s+total|amount\s+(?:due|paid)|total\s+(?:due|paid|sale)|total)\b(?!\s+(?:tax|savings|items|discount|tender|change)\b)\s*[:=]?\s*(.*)$/i);
    if (!label) continue;
    const remainder = label[2] || lines[index + 1] || '';
    const candidate = remainder.match(/^\$?\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})\s*(?:USD)?$/i)?.[1].replaceAll(',', '');
    const priority = label[1].toLowerCase() === 'total' ? 0 : 1;
    const cents = centsFromInput(candidate || '');
    if (priority >= totalPriority && cents > 0 && cents <= 999999999) {
      amount = candidate;
      totalPriority = priority;
    }
  }
  const date = purchaseDate(text);
  return { store, date, amount, category: suggestCategory(store, text),
    returnBy: returnDeadline(date, text) };
}
