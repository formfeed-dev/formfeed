import { TZDate } from '@date-fns/tz';
import { isValid, parseISO } from 'date-fns';
import type { Day, Locale, Month } from 'date-fns';
import { de, enGB, enUS, es, fr, it, nl } from 'date-fns/locale';

const dateLocales: Record<string, Locale> = {
  de,
  en: enGB,
  'en-GB': enGB,
  'en-US': enUS,
  fr,
  es,
  it,
  nl,
};

export function dateLocale(locale: string): Locale {
  return dateLocales[locale] ?? dateLocales[locale.split('-')[0] ?? ''] ?? enGB;
}

/**
 * The names of months with their numbers and the names of weekdays, in every language the `date` helper
 * writes. Those listed here are spellings that date-fns does not use.
 */
const months = new Map([
  ['jänner', 1],
  ['jän', 1],
  ['feber', 2],
  ['maerz', 3],
  ['mrz', 3],
]);
const weekdays = new Set(['tues', 'weds', 'thur', 'thurs']);
const nameOf = (text: string): string => text.toLowerCase().replace(/\.$/, '');
for (const { localize } of Object.values(dateLocales)) {
  for (const width of ['wide', 'abbreviated'] as const)
    for (let month = 0; month < 12; month++)
      months.set(nameOf(localize.month(month as Month, { width })), month + 1);
  for (const width of ['wide', 'abbreviated', 'short'] as const)
    for (let day = 0; day < 7; day++)
      weekdays.add(nameOf(localize.day(day as Day, { width })));
}

/**
 * A date as it is written in Germany and in much of Europe: "12.03.2024", "Di., 12.3.24, 10:00 Uhr",
 * "Dienstag, den 12. März 2024 um 10:00", "12 mars 2024". Without a day the year has four digits
 * ("Mai 2024"), because "April 24" may be the 24th.
 */
const WRITTEN_DATE =
  /^(?:(?<weekday>\p{L}+)\.?,?\s+)??(?:den\s+)?(?:(?<day>\d{1,2})\.\s*(?<month>\d{1,2})\.|(?:(?<dayOfName>\d{1,2})\.?\s*|(?=\p{L}+\.?\s*\d{4}))(?<name>\p{L}+)\.?)\s*(?<year>\d{4}|\d{2})(?:,?(?:\s+um)?\s+(?<time>\d{1,2}:\d{2}(?::\d{2})?)(?:\s*Uhr)?)?$/iu;

/** The parts of a written date as ISO 8601; empty when a word in it is no month or no weekday. */
function isoOf(parts: Record<string, string | undefined>): string {
  const { weekday, dayOfName = '1', name = '', year = '', time } = parts;
  const { day = dayOfName, month = months.get(name.toLowerCase()) } = parts;
  if (!month || (weekday && !weekdays.has(weekday.toLowerCase()))) return '';
  const century = year.length === 4 ? '' : Number(year) < 50 ? '20' : '19';
  const date = [century + year, month, day]
    .map((n) => String(n).padStart(2, '0'))
    .join('-');
  // "9:30" is "09:30" in ISO 8601
  return time ? `${date}T${time.replace(/^\d:/, '0$&')}` : date;
}

/**
 * Whether JavaScript would make up a date from a text. It reads "12.5." month first, tells a month by three
 * letters, in English, and skips every other word before the first number: "KW 12" became 1 December 2001
 * and "Mai 2024" 1 January. A year that is missing is 2001 ("1. September"), and a number too many is left
 * out ("12.-14. April 2024" became 12 April 2014). So it gets only a text that holds one date with its year.
 */
function isMisread(text: string): boolean {
  // `Date#toString` ends with the zone's name in brackets, which JavaScript skips anywhere
  const bare = text.toLowerCase().replace(/\([^()]*\)/g, ' ');
  // "10:00-12:00" is how long an appointment takes, and no offset of minus twelve hours
  if (/(?<![\d:])\d{1,2}:\d{2}-\d{1,2}:/.test(bare)) return true;
  const isMonth = (word: string) =>
    /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(word);
  const skipped = /^\D*/.exec(bare)?.[0].match(/\p{L}+/gu) ?? [];
  if (!skipped.every((word) => weekdays.has(word) || isMonth(word)))
    return true;
  // the date without its time and the time's offset
  const date = bare.replace(
    /\d{1,2}:[\d:.,]+(?:\s*(?:(?:gmt|utc?)\s*)?[+-]\d{1,2}(?::?\d{2})?)?/g,
    ' ',
  );
  if (/^\D*\d{1,2}\.\s*\d{1,2}(?!\d)/.test(date)) return true;
  const names = (date.match(/\p{L}+/gu) ?? []).filter(isMonth);
  const numbers = date.match(/\d+/g) ?? [];
  // day, month and year, or a month and its year in four digits
  const parts = names.length + numbers.length;
  return (
    names.length > 1 ||
    !names.every((name) => months.has(name)) ||
    (parts !== 3 && !(parts === 2 && numbers[0]?.length === 4))
  );
}

/** The date a text names, and whether it names a time as well; null for a text that is no date. */
function readDate(text: string): { date: Date; hasTime: boolean } | null {
  const iso = parseISO(text);
  if (isValid(iso)) return { date: iso, hasTime: /[TZ ]/i.test(text) };
  const written = WRITTEN_DATE.exec(text)?.groups;
  if (written) {
    const date = parseISO(isoOf(written));
    return isValid(date) ? { date, hasTime: !!written['time'] } : null;
  }
  if (isMisread(text)) return null;
  const date = new Date(text);
  const hasTime = /:|\b(?:utc?|gmt|z|[ecmp][sd]t)\b/i.test(text);
  return isValid(date) ? { date, hasTime } : null;
}

export function toDate(value: unknown, tz: string): Date | null {
  if (value === 'now' || value === undefined || value === null || value === '')
    return new TZDate(Date.now(), tz);
  if (value instanceof Date) return new TZDate(value.getTime(), tz);
  if (typeof value === 'number')
    return new TZDate(value < 1e12 ? value * 1000 : value, tz);
  if (typeof value === 'string') {
    // "ä" may arrive as "a" and a combining mark, and has to match the month names all the same
    const read = readDate(value.trim().normalize());
    if (!read) return null;
    const { date, hasTime } = read;
    // A date without a time is that day in the render timezone, however it is written ("2026-09-07",
    // "7 September 2026", "09/07/2026"). The parsers answer with midnight where the code runs, which is
    // the day before further west.
    return hasTime
      ? new TZDate(date.getTime(), tz)
      : new TZDate(date.getFullYear(), date.getMonth(), date.getDate(), tz);
  }
  return null;
}
