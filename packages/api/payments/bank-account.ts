import { normalizePromptPayId } from './promptpay';

/** provider_name of a payment made straight into GOZIPP's own bank account and checked by staff. */
export const BANK_PROVIDER = 'BANK';

export interface BankAccount {
  promptpayId: string;
  bankName: string;
  accountName: string;
  accountNo: string | null;
  salesOpen: boolean;
  savedBy: string;
  savedAt: string;
}

const COLUMNS = `promptpay_id AS "promptpayId", bank_name AS "bankName", account_name AS "accountName", account_no AS "accountNo",
  sales_open AS "salesOpen", created_by AS "savedBy", created_at AS "savedAt"`;

type Runner = { query(sql: string, params?: any[]): Promise<any> };

/** Newest first. Rows are only ever added, so the table is also the history; the newest row is in force. */
export const readBankAccounts = (runner: Runner, limit = 1): Promise<BankAccount[]> =>
  runner.query(`SELECT ${COLUMNS} FROM bank_receiving_accounts ORDER BY id DESC LIMIT $1`, [limit]);

/**
 * A bank transfer's own reference number, in one spelling, so the same transfer cannot be used twice. Short numbers are
 * refused: Bangkok Bank also prints a 6-digit one that is not unique.
 */
export function normalizeBankRef(raw?: string | null): string | null {
  const ref = String(raw || '').replace(/[\s-]/g, '').toUpperCase();
  return /^[A-Z0-9]{10,40}$/.test(ref) ? ref : null;
}

export { normalizePromptPayId };
