/**
 * Several banks write the time of the transfer into its reference number. These layouts were worked out from a handful
 * of real slips, not from bank documents, so a mismatch is a reason for staff to look closer and never a refusal.
 */
export interface TransferTime {
  from: Date;
  /** Equal to `from` plus a minute, or a day when the number holds only the date. */
  to: Date;
  dateOnly: boolean;
}
export type TimeWarning = 'FORMAT' | 'BEFORE_PURCHASE' | 'FUTURE';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SLACK = 5 * MINUTE; // clocks differ, and a bank may stamp the start of the transfer
const BANGKOK = 7 * 60 * MINUTE;

/** year, month, day, hour, minute in Thailand. Impossible values such as 31 February give null. */
function bangkok(y: number, mo: number, d: number, h?: number, mi?: number): TransferTime | null {
  const local = new Date(Date.UTC(y, mo - 1, d, h ?? 0, mi ?? 0));
  if (local.getUTCMonth() !== mo - 1 || local.getUTCDate() !== d || (h ?? 0) > 23 || (mi ?? 0) > 59) return null;
  const from = new Date(local.getTime() - BANGKOK);
  const dateOnly = h === undefined;
  return { from, to: new Date(from.getTime() + (dateOnly ? DAY : MINUTE)), dateOnly };
}

const LAYOUTS: Record<string, { re: RegExp; read: (n: number[], near: Date) => TransferTime | null }> = {
  '002': { re: /^(20\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/, read: ([y, mo, d, h, mi]) => bangkok(y, mo, d, h, mi) },
  // last digit of the year, then the day of the year
  '004': {
    re: /^01(\d)(\d{3})(\d\d)(\d\d)[0-5]\d/,
    read: ([digit, day, h, mi], near) => {
      const now = new Date(near.getTime() + BANGKOK).getUTCFullYear();
      const year = [now, now - 1, now + 1].find((y) => y % 10 === digit);
      if (!year || day < 1) return null;
      const date = new Date(Date.UTC(year, 0, day));
      return date.getUTCFullYear() === year ? bangkok(year, date.getUTCMonth() + 1, date.getUTCDate(), h, mi) : null;
    },
  },
  '014': { re: /^(20\d\d)(\d\d)(\d\d)/, read: ([y, mo, d]) => bangkok(y, mo, d) },
  '022': { re: /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/, read: ([y, mo, d, h, mi]) => bangkok(2000 + y, mo, d, h, mi) },
  '069': { re: /^069(20\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/, read: ([y, mo, d, h, mi]) => bangkok(y, mo, d, h, mi) },
};

/** When the transfer happened according to its number, and what is odd about that for a purchase made at `bought`. */
export function checkTransferTime(
  bank: string | null, transRef: string | null, bought: Date, attached: Date,
): { time: TransferTime | null; warning: TimeWarning | null } {
  const layout = bank ? LAYOUTS[bank] : undefined;
  if (!layout || !transRef) return { time: null, warning: null }; // a bank we know nothing about
  const m = layout.re.exec(transRef);
  const time = m && layout.read(m.slice(1).map(Number), attached);
  if (!time) return { time: null, warning: 'FORMAT' };
  if (time.to.getTime() + SLACK < bought.getTime()) return { time, warning: 'BEFORE_PURCHASE' };
  if (time.from.getTime() - SLACK > attached.getTime()) return { time, warning: 'FUTURE' };
  return { time, warning: null };
}
