import { centsFromInput, today, validDate } from './model.js';

let scriptReady;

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
  let date;
  let amount;
  let totalPriority = -1;
  for (const [index, line] of lines.entries()) {
    if (!date) {
      const iso = line.match(/\b(20\d{2})[-/]([01]?\d)[-/]([0-3]?\d)\b/);
      const us = !iso && line.match(/\b([01]?\d)[/.-]([0-3]?\d)[/.-](20\d{2}|\d{2})\b/);
      const parts = iso ? iso.slice(1) : us && [us[3].length === 2 ? `20${us[3]}` : us[3], us[1], us[2]];
      if (parts) {
        const candidate = parts.map(part => part.padStart(2, '0')).join('-');
        if (validDate(candidate) && candidate <= today()) date = candidate;
      }
    }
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
  return { store: store?.slice(0, 80), date, amount };
}
