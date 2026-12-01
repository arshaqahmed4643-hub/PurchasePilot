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
  const matches = categoryClues.map(([category, merchant, items]) => ({
    category,
    score: Number(merchant.test(store || '')) * 2 + Number(items.test(text)),
  })).sort((a, b) => b.score - a.score);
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

export function receiptFields(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const store = lines.slice(0, 5).find(line => /[a-z]{2}/i.test(line) &&
    !/^(?:receipt|welcome|invoice|tax invoice|sales receipt|thank you|https?:|www\.|\d)\b/i.test(line));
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
  return { store: store?.slice(0, 80), date, amount, category: suggestCategory(store, lines.join(' ')),
    returnBy: returnDeadline(date, text) };
}
