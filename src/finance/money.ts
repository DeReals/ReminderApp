export type AccountKind = 'checking' | 'savings' | 'credit_card' | 'cash' | 'loan' | 'investment'

export type MoneyAccount = {
  id: string
  kind: AccountKind
  opening_balance_cents: number
}

export type MoneyTransaction = {
  kind: 'income' | 'expense' | 'transfer'
  account_id: string
  transfer_account_id: string | null
  amount_cents: number
  transaction_date?: string
}

export type TransactionSplit = {
  category_id: string
  amount_cents: number
}

function addCents(left: number, right: number): number {
  const total = left + right
  if (!Number.isSafeInteger(total)) throw new RangeError('Money total exceeds the safe integer range.')
  return total
}

export function parseMoneyInput(value: string): number | null {
  const normalized = value.trim().replace(/[$,\s]/g, '')
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null
  const [whole, fraction = ''] = normalized.split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return Number.isSafeInteger(cents) ? cents : null
}

export function formatMoney(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
  }).format(cents / 100)
}

export function openingBalanceCents(kind: AccountKind, enteredCents: number): number {
  if (!Number.isSafeInteger(enteredCents) || enteredCents < 0) {
    throw new RangeError('Account balances must be non-negative integer cents.')
  }
  return kind === 'credit_card' || kind === 'loan' ? -Math.abs(enteredCents) : enteredCents
}

export function calculateAccountBalances(
  accounts: MoneyAccount[],
  transactions: MoneyTransaction[],
): Map<string, number> {
  const balances = new Map(accounts.map((account) => {
    if (!Number.isSafeInteger(account.opening_balance_cents)) {
      throw new RangeError('Account balances must be safe integer cents.')
    }
    return [account.id, account.opening_balance_cents]
  }))

  for (const transaction of transactions) {
    if (!Number.isSafeInteger(transaction.amount_cents) || transaction.amount_cents <= 0) {
      throw new RangeError('Transaction amounts must be positive safe integer cents.')
    }
    if (transaction.kind === 'transfer') {
      balances.set(transaction.account_id, addCents(balances.get(transaction.account_id) ?? 0, -transaction.amount_cents))
      if (transaction.transfer_account_id) {
        balances.set(
          transaction.transfer_account_id,
          addCents(balances.get(transaction.transfer_account_id) ?? 0, transaction.amount_cents),
        )
      }
    } else {
      const effect = transaction.kind === 'income' ? transaction.amount_cents : -transaction.amount_cents
      balances.set(transaction.account_id, addCents(balances.get(transaction.account_id) ?? 0, effect))
    }
  }

  return balances
}

export function calculateNetWorth(balances: Iterable<number>): number {
  return [...balances].reduce((total, balance) => addCents(total, balance), 0)
}

export function calculateMonthlyTotals(
  transactions: MoneyTransaction[],
  month: string,
): { incomeCents: number; expenseCents: number } {
  return transactions.reduce((totals, transaction) => {
    if (transaction.kind === 'transfer' || !transaction.transaction_date?.startsWith(month)) return totals
    if (transaction.kind === 'income') totals.incomeCents = addCents(totals.incomeCents, transaction.amount_cents)
    else totals.expenseCents = addCents(totals.expenseCents, transaction.amount_cents)
    return totals
  }, { incomeCents: 0, expenseCents: 0 })
}

export function validateSplits(splits: TransactionSplit[], totalCents: number): boolean {
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0 || splits.length === 0) return false
  let total = 0
  for (const split of splits) {
    if (!split.category_id || !Number.isSafeInteger(split.amount_cents) || split.amount_cents <= 0) return false
    total += split.amount_cents
    if (!Number.isSafeInteger(total)) return false
  }
  return total === totalCents
}
