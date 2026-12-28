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
export type DebtStrategy = 'avalanche' | 'snowball' | 'custom' | 'minimum'

export type DebtAccount = {
  id: string
  balance_cents: number
  interest_rate_bps: number
  promotional_rate_bps: number | null
  promo_expiry_date: string | null
  minimum_payment_cents: number
}

export type DebtPayoffResult = {
  months: number | null
  debtFreeDate: string | null
  totalInterestCents: number
  insufficientMinimum: boolean
  calculationLimitReached?: boolean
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

export function calculateAccountBalancesAsOf(
  accounts: MoneyAccount[],
  transactions: MoneyTransaction[],
  asOfDate: string,
): Map<string, number> {
  return calculateAccountBalances(accounts, transactions.filter((transaction) =>
    !transaction.transaction_date || transaction.transaction_date <= asOfDate))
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

export function calculateInterestCents(balanceCents: number, annualRateBps: number, days: number): number {
  if (!Number.isSafeInteger(balanceCents) || balanceCents < 0
    || !Number.isInteger(annualRateBps) || annualRateBps < 0
    || !Number.isInteger(days) || days < 0) {
    throw new RangeError('Interest inputs must be non-negative integer cents, basis points, and days.')
  }
  const numerator = BigInt(balanceCents) * BigInt(annualRateBps) * BigInt(days)
  const cents = Number((numerator + 1825000n) / 3650000n)
  if (!Number.isSafeInteger(cents)) throw new RangeError('Interest exceeds the safe integer range.')
  return cents
}

export function calculateMonthlyInterestCents(balanceCents: number, annualRateBps: number): number {
  if (!Number.isSafeInteger(balanceCents) || balanceCents < 0
    || !Number.isInteger(annualRateBps) || annualRateBps < 0) {
    throw new RangeError('Interest inputs must be non-negative integer cents and basis points.')
  }
  const numerator = BigInt(balanceCents) * BigInt(annualRateBps)
  const cents = Number((numerator + 60000n) / 120000n)
  if (!Number.isSafeInteger(cents)) throw new RangeError('Interest exceeds the safe integer range.')
  return cents
}

export function getEffectiveRateBps(debt: DebtAccount, date: string): number {
  return debt.promo_expiry_date && debt.promotional_rate_bps !== null && date < debt.promo_expiry_date
    ? debt.promotional_rate_bps
    : debt.interest_rate_bps
}

export function calculateUtilization(balanceCents: number, limitCents: number): {
  percentage: number
  aboveThirtyPercent: boolean
} | null {
  if (!Number.isSafeInteger(balanceCents) || !Number.isSafeInteger(limitCents)
    || balanceCents < 0 || limitCents <= 0) return null
  const balance = BigInt(balanceCents)
  const limit = BigInt(limitCents)
  const percentageTenths = (balance * 1000n + limit / 2n) / limit
  return {
    percentage: Number(percentageTenths) / 10,
    aboveThirtyPercent: balance * 100n > limit * 30n,
  }
}

export function calculateRoundUpCents(transactions: BudgetTransaction[], sinceDate: string): number {
  let total = 0
  for (const transaction of transactions) {
    if (transaction.kind !== 'expense' || transaction.transaction_date < sinceDate) continue
    const remainder = transaction.amount_cents % 100
    if (remainder) total = addCents(total, 100 - remainder)
  }
  return total
}

export function simulateDebtPayoff(
  debts: DebtAccount[],
  options: {
    strategy: DebtStrategy
    monthlyBudgetCents: number
    customOrder?: string[]
    monthlyRoundUpsCents?: number
    roundUpTargetId?: string | null
    snowflakeCents?: number
    snowflakeTargetId?: string | null
    startDate: string
    maxMonths?: number
  },
): DebtPayoffResult {
  if (debts.some((debt) =>
    !Number.isSafeInteger(debt.balance_cents) || debt.balance_cents < 0
    || !Number.isSafeInteger(debt.minimum_payment_cents) || debt.minimum_payment_cents < 0
    || !Number.isInteger(debt.interest_rate_bps) || debt.interest_rate_bps < 0 || debt.interest_rate_bps > 100000
    || (debt.promotional_rate_bps !== null
      && (!Number.isInteger(debt.promotional_rate_bps)
        || debt.promotional_rate_bps < 0
        || debt.promotional_rate_bps > 100000)))) {
    throw new RangeError('Debt balances, rates, and minimum payments must be valid integer values.')
  }
  if (!Number.isSafeInteger(options.monthlyBudgetCents) || options.monthlyBudgetCents < 0) {
    throw new RangeError('Monthly debt payment budget must be non-negative integer cents.')
  }
  if ((options.monthlyRoundUpsCents !== undefined
      && (!Number.isSafeInteger(options.monthlyRoundUpsCents) || options.monthlyRoundUpsCents < 0))
    || (options.snowflakeCents !== undefined
      && (!Number.isSafeInteger(options.snowflakeCents) || options.snowflakeCents < 0))
    || !Number.isFinite(Date.parse(`${options.startDate}T00:00:00Z`))
    || !Number.isInteger(options.maxMonths ?? 1200) || (options.maxMonths ?? 1200) < 1) {
    throw new RangeError('Debt payoff dates and extra payments must be valid.')
  }

  const activeDebts = debts.filter((debt) => debt.balance_cents > 0)
  if (!activeDebts.length) return { months: 0, debtFreeDate: options.startDate, totalInterestCents: 0, insufficientMinimum: false }
  if (activeDebts.some((debt) => debt.minimum_payment_cents <= 0)) {
    return { months: null, debtFreeDate: null, totalInterestCents: 0, insufficientMinimum: true }
  }
  const balances = new Map(activeDebts.map((debt) => [debt.id, debt.balance_cents]))
  const snowflake = Math.max(0, options.snowflakeCents ?? 0)
  const snowflakeTarget = options.snowflakeTargetId
  if (snowflake && snowflakeTarget) {
    const balance = balances.get(snowflakeTarget) ?? 0
    balances.set(snowflakeTarget, Math.max(0, balance - Math.min(balance, snowflake)))
  }
  const maxMonths = options.maxMonths ?? 1200
  let totalInterestCents = 0

  try {
    for (let month = 0; month < maxMonths; month += 1) {
      const periodDate = addMonths(options.startDate, month)
      if ([...balances.values()].every((balance) => balance <= 0)) {
        return {
          months: month,
          debtFreeDate: addMonths(options.startDate, month),
          totalInterestCents,
          insufficientMinimum: false,
        }
      }

      for (const debt of activeDebts) {
        const balance = balances.get(debt.id) ?? 0
        if (!balance) continue
        const interest = calculateMonthlyInterestCents(balance, getEffectiveRateBps(debt, periodDate))
        balances.set(debt.id, addCents(balance, interest))
        totalInterestCents = addCents(totalInterestCents, interest)
      }

      const minimums = activeDebts.map((debt) => ({
        debt,
        payment: Math.min(balances.get(debt.id) ?? 0, debt.minimum_payment_cents),
      }))
      const minimumsTotal = minimums.reduce((total, item) => addCents(total, item.payment), 0)
      if (options.strategy !== 'minimum' && minimumsTotal > options.monthlyBudgetCents) {
        return { months: null, debtFreeDate: null, totalInterestCents, insufficientMinimum: true }
      }
      for (const { debt, payment } of minimums) {
        balances.set(debt.id, (balances.get(debt.id) ?? 0) - payment)
      }

      if (options.strategy === 'minimum') {
        if ([...balances.values()].every((balance) => balance <= 0)) {
          const months = month + 1
          return { months, debtFreeDate: addMonths(options.startDate, months), totalInterestCents, insufficientMinimum: false }
        }
        continue
      }

      let extra = addCents(options.monthlyBudgetCents - minimumsTotal, options.monthlyRoundUpsCents ?? 0)
      const roundUpTarget = options.roundUpTargetId
      if (roundUpTarget && extra > 0) {
        const targetBalance = balances.get(roundUpTarget) ?? 0
        const payment = Math.min(targetBalance, options.monthlyRoundUpsCents ?? 0, extra)
        balances.set(roundUpTarget, targetBalance - payment)
        extra -= payment
      }

      let priorityDebts = [...activeDebts]
      if (options.strategy === 'avalanche') {
        priorityDebts.sort((a, b) => {
          const rateA = getEffectiveRateBps(a, periodDate)
          const rateB = getEffectiveRateBps(b, periodDate)
          const balanceA = balances.get(a.id) ?? 0
          const balanceB = balances.get(b.id) ?? 0
          return (rateA === rateB ? 0 : rateA > rateB ? -1 : 1)
            || (balanceA === balanceB ? 0 : balanceA > balanceB ? -1 : 1)
            || a.id.localeCompare(b.id)
        })
      } else if (options.strategy === 'snowball') {
        priorityDebts.sort((a, b) => {
          const balanceA = balances.get(a.id) ?? 0
          const balanceB = balances.get(b.id) ?? 0
          const rateA = getEffectiveRateBps(a, periodDate)
          const rateB = getEffectiveRateBps(b, periodDate)
          return (balanceA === balanceB ? 0 : balanceA < balanceB ? -1 : 1)
            || (rateA === rateB ? 0 : rateA > rateB ? -1 : 1)
            || a.id.localeCompare(b.id)
        })
      } else if (options.strategy === 'custom') {
        const order = new Map((options.customOrder ?? []).map((id, index) => [id, index]))
        priorityDebts.sort((a, b) => {
          const orderA = order.get(a.id) ?? Number.MAX_SAFE_INTEGER
          const orderB = order.get(b.id) ?? Number.MAX_SAFE_INTEGER
          return (orderA === orderB ? 0 : orderA < orderB ? -1 : 1) || a.id.localeCompare(b.id)
        })
      }

      for (const debt of priorityDebts) {
        if (!extra) break
        const balance = balances.get(debt.id) ?? 0
        const payment = Math.min(balance, extra)
        balances.set(debt.id, balance - payment)
        extra -= payment
      }
      if ([...balances.values()].every((balance) => balance <= 0)) {
        const months = month + 1
        return { months, debtFreeDate: addMonths(options.startDate, months), totalInterestCents, insufficientMinimum: false }
      }
    }
  } catch (error) {
    if (error instanceof RangeError) {
      return {
        months: null,
        debtFreeDate: null,
        totalInterestCents,
        insufficientMinimum: false,
        calculationLimitReached: true,
      }
    }
    throw error
  }
  return {
    months: null,
    debtFreeDate: null,
    totalInterestCents,
    insufficientMinimum: false,
    calculationLimitReached: true,
  }
}

function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number)
  const targetMonth = new Date(Date.UTC(year, month - 1 + months, 1))
  const lastDay = new Date(Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0)).getUTCDate()
  targetMonth.setUTCDate(Math.min(day, lastDay))
  return targetMonth.toISOString().slice(0, 10)
}
