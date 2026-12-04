import { today, validDate } from './model.js';

const monthNames = 'January February March April May June July August September October November December'.split(' ');
const monthPattern = monthNames.flatMap(name => [name, name.slice(0, 3)]).concat('Sept').join('|');
const dayPattern = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const dates = new RegExp([
  String.raw`\b(?<isoYear>20\d{2})(?<isoSep>[-/])(?<isoMonth>\d{1,2})\k<isoSep>(?<isoDay>\d{1,2})\b`,
  String.raw`(?<![\w/.-])(?<first>\d{1,2})(?<sep>[/.-])(?<second>\d{1,2})\k<sep>(?<year>20\d{2}|\d{2})(?![\w/.-])`,
  String.raw`\b(?<month>${monthPattern})\.?\s+(?<day>${dayPattern}),?\s+(?<monthYear>20\d{2})\b`,
  String.raw`\b(?<dayFirst>${dayPattern})[\s-]+(?<namedMonth>${monthPattern})\.?(?:,\s*|[\s-]+)(?<dayYear>20\d{2})\b`,
].join('|'), 'gi');

const purchaseLabel = /\b(?:(?:order|purchase|transaction|sale|receipt|invoice)\s+date|date\s+(?:ordered|purchased|of\s+purchase)|order\s+placed(?:\s+on)?|(?:placed|purchased|ordered)\s+on)\b/gi;
const returnLabel = /^(?:[-•*]\s+)?(?:return\s+(?:by|deadline|window\s+ends(?:\s+on)?)|returns?\s+accepted\s+(?:until|through)|last\s+day\s+to\s+return|eligible\s+for\s+return\s+(?:until|through))\b/i;
const warrantyEndLabel = /^(?:(?:manufacturer(?:['’]s)?|limited(?:\s+(?:electronics|hardware|product))?|product)\s+)?warranty\s+(?:expires?|expiration(?:\s+date)?|expiry(?:\s+date)?|ends?|end\s+date|valid\s+(?:through|until))\b/i;
const noReturns = /\b(?:final sale|no returns|non[- ]returnable|cannot be returned)\b/i;
const otherDate = /\b(?:ship(?:ping|s|ped|ment)?|deliver(?:y|ed|s)?|arriv(?:al|es|ing)|estimated|expected|return(?:s|ed)?|refund(?:ed)?|warrant(?:y|ies)|expir(?:es|ation|y)|valid\s+(?:through|until)|copyright)\b/i;
const splitDateLabel = /(?:\b(?:date|by|until|through)|[:|])\s*[:|]?\s*$/i;
const datePrefix = /^[\s:|=–—-]*(?:(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?),?\s+)?$/i;

function dateValue({ groups }) {
  const name = groups.month || groups.namedMonth;
  const year = groups.isoYear || groups.monthYear || groups.dayYear || groups.year.padStart(4, '20');
  // Prefer month/day for ambiguous numeric dates, consistent with existing imports.
  const dayFirst = Number(groups.first) > 12;
  const month = groups.isoMonth || (name && monthNames.findIndex(value =>
    value.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase()) + 1) ||
    (dayFirst ? groups.second : groups.first);
  const day = groups.isoDay || groups.day || groups.dayFirst || (dayFirst ? groups.first : groups.second);
  return [year, month, Number.parseInt(day, 10)].map(value => String(value).padStart(2, '0')).join('-');
}

export function leadingDate(text) {
  const match = text.matchAll(dates).next().value;
  if (!match || !datePrefix.test(text.slice(0, match.index))) return;
  const value = dateValue(match);
  if (validDate(value)) return value;
}

function findPurchaseDate(sources, includeFallback) {
  const labeled = new Set();
  const fallback = new Set();
  const currentDate = today();
  for (const source of sources) {
    const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (const [index, line] of lines.entries()) {
      for (const label of line.matchAll(purchaseLabel)) {
        const afterLabel = line.slice(label.index + label[0].length);
        const context = datePrefix.test(afterLabel) ? afterLabel + ' ' + (lines[index + 1] || '') : afterLabel;
        const match = context.matchAll(dates).next().value;
        if (match && datePrefix.test(context.slice(0, match.index))) {
          const value = dateValue(match);
          if (validDate(value) && value <= currentDate) labeled.add(value);
        }
      }
      if (!includeFallback) continue;
      const previousLine = lines[index - 1] || '';
      if (otherDate.test(line) || returnLabel.test(previousLine) ||
          (otherDate.test(previousLine) && splitDateLabel.test(previousLine))) continue;
      for (const match of line.matchAll(dates)) {
        const value = dateValue(match);
        if (validDate(value) && value <= currentDate) fallback.add(value);
      }
    }
  }
  const candidates = labeled.size ? labeled : fallback;
  return { date: candidates.size === 1 ? candidates.values().next().value : undefined, ambiguous: candidates.size > 1 };
}

export function purchaseDate(...sources) {
  return purchaseDateDetails(...sources).date;
}

export function purchaseDateDetails(...sources) {
  return findPurchaseDate(sources, true);
}

export function explicitPurchaseDate(...sources) {
  return explicitPurchaseDateDetails(...sources).date;
}

export function explicitPurchaseDateDetails(...sources) {
  return findPurchaseDate(sources, false);
}

const termNumbers = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

export function coverageTerm(value = '') {
  const matches = [...value.matchAll(/(?<![\d.,])\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)[\s-]+(year|month)s?\b/gi)];
  if (matches.length !== 1) return;
  const match = matches[0];
  const prefix = value.slice(0, match.index);
  if (/(?:\b(?:up to|maximum|between)|(?:\d|years?|months?|\b(?:one|two|three|four|five|six|seven|eight|nine|ten))\s*(?:[-–—]|\bto|\band))\s*$/i.test(prefix)) return;
  const count = Number(match[1]) || termNumbers[match[1].toLowerCase()];
  if (!count) return;
  const unit = match[2].toLowerCase();
  return { months: count * (unit === 'year' ? 12 : 1), label: `${count} ${unit}${count === 1 ? '' : 's'}` };
}

export function expirationFromTerm({ starts, purchased, term }, linkedDate, savedBase) {
  const duration = coverageTerm(term);
  if (!duration) return;
  const anchor = [
    [starts, 'coverage start date'], [purchased, 'plan purchase date'],
    [linkedDate, 'linked purchase date'], [savedBase, 'previously used date'],
  ].find(([value]) => value && validDate(value));
  if (!anchor) return;
  const [base, source] = anchor;
  const date = new Date(base + 'T12:00:00Z');
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + duration.months);
  const last = new Date(date);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, last.getUTCDate()));
  const ends = date.toISOString().slice(0, 10);
  if (validDate(ends)) return { ends, base, source };
}

export function warrantyExpiration(purchased, ...sources) {
  const candidates = new Set();
  for (const source of sources) {
    const lines = source.split(/\r?\n/).map(line => line.replace(/^(?:[ \t]*>[ \t]?)+/, '').trim()).filter(Boolean);
    for (const [index, line] of lines.entries()) {
      const label = warrantyEndLabel.exec(line);
      if (!label) continue;
      const after = line.slice(label[0].length).replace(/^\s*[:|=–—-]?\s*on\b/i, '');
      const value = datePrefix.test(after) ? (lines[index + 1] || '') : after;
      const date = leadingDate(value);
      if (!date || (purchased && date < purchased) ||
          [...value.matchAll(dates)].length > 1 || /\b(?:whichever|unless|subject to|or)\b/i.test(value)) continue;
      candidates.add(date);
    }
  }
  if (candidates.size === 1) return candidates.values().next().value;
}

export function returnDeadline(purchased, ...sources) {
  const candidates = new Set();
  for (const source of sources) {
    if (noReturns.test(source)) return;
    const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (const [index, line] of lines.entries()) {
      const label = returnLabel.exec(line);
      if (!label) continue;
      const afterLabel = line.slice(label[0].length);
      const context = datePrefix.test(afterLabel) ? afterLabel + ' ' + (lines[index + 1] || '') : afterLabel;
      const matches = [...context.matchAll(dates)];
      if (!matches.length || !datePrefix.test(context.slice(0, matches[0].index))) continue;
      if (matches.length !== 1) return;
      const match = matches[0];
      if (/\b(?:or|unless|whichever|if)\b/i.test(context.slice(match.index + match[0].length))) return;
      // A short numeric date with two possible month/day orders is ambiguous.
      const { first, second } = match.groups;
      if (first && Number(first) <= 12 && Number(second) <= 12 && Number(first) !== Number(second)) return;
      const value = dateValue(match);
      if (!validDate(value) || (purchased && value < purchased)) return;
      candidates.add(value);
    }
  }
  if (candidates.size === 1) return candidates.values().next().value;
}
