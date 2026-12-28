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

export type BudgetTransaction = MoneyTransaction & {
  transaction_date: string
  category_id: string | null
  split_lines: TransactionSplit[]
}

export type BudgetCycle = 'monthly' | 'custom'
export type RecurrenceCadence = 'weekly' | 'biweekly' | 'monthly'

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

export function getBudgetCycle(
  date: string,
  cycle: BudgetCycle,
  customStartDate: string | null,
  customCycleDays: number | null,
): { startDate: string; endDate: string } {
  if (cycle === 'monthly') {
    const [year, month] = date.split('-').map(Number)
    return {
      startDate: `${year}-${String(month).padStart(2, '0')}-01`,
      endDate: new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10),
    }
  }
  if (!customStartDate || !Number.isInteger(customCycleDays) || (customCycleDays ?? 0) < 1) {
    throw new RangeError('A custom budget requires a start date and positive cycle length.')
  }
  const dayMilliseconds = 24 * 60 * 60 * 1000
  const dateMilliseconds = Date.parse(`${date}T00:00:00Z`)
  const startMilliseconds = Date.parse(`${customStartDate}T00:00:00Z`)
  const offset = Math.floor((dateMilliseconds - startMilliseconds) / dayMilliseconds / customCycleDays!) * customCycleDays!
  const start = new Date(startMilliseconds + offset * dayMilliseconds)
  const end = new Date(start.getTime() + customCycleDays! * dayMilliseconds)
  return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) }
}

export function calculateBudgetSpent(
  transactions: BudgetTransaction[],
  categoryId: string,
  startDate: string,
  endDate: string,
): number {
  let spent = 0
  for (const transaction of transactions) {
    if (transaction.kind !== 'expense' || transaction.transaction_date < startDate || transaction.transaction_date >= endDate) continue
    const splitAmount = transaction.split_lines
      .filter((split) => split.category_id === categoryId)
      .reduce((total, split) => addCents(total, split.amount_cents), 0)
    const amount = transaction.split_lines.length
      ? splitAmount
      : transaction.category_id === categoryId ? transaction.amount_cents : 0
    spent = addCents(spent, amount)
  }
  return spent
}

export function advanceRecurringDate(
  date: string,
  cadence: RecurrenceCadence,
  dayOfMonth?: number | null,
): string {
  const current = new Date(`${date}T00:00:00Z`)
  if (cadence === 'weekly' || cadence === 'biweekly') {
    current.setUTCDate(current.getUTCDate() + (cadence === 'weekly' ? 7 : 14))
  } else {
    const desiredDay = dayOfMonth ?? current.getUTCDate()
    const nextMonth = new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1))
    const lastDay = new Date(Date.UTC(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, 0)).getUTCDate()
    nextMonth.setUTCDate(Math.min(desiredDay, lastDay))
    return nextMonth.toISOString().slice(0, 10)
  }
  return current.toISOString().slice(0, 10)
}

export function calculateSavingsGoalProgress(targetCents: number, contributionsCents: number[]): {
  savedCents: number
  remainingCents: number
  percentage: number
} {
  if (!Number.isSafeInteger(targetCents) || targetCents <= 0) {
    throw new RangeError('Savings goal targets must be positive integer cents.')
  }
  const savedCents = contributionsCents.reduce((total, amount) => addCents(total, amount), 0)
  return {
    savedCents,
    remainingCents: Math.max(0, targetCents - savedCents),
    percentage: Math.min(100, Math.round((savedCents / targetCents) * 1000) / 10),
  }
}
