import { advanceRecurringDate, formatMoney } from './money.ts'
import type { RecurrenceCadence, TransactionSplit } from './money.ts'

export type InsightTransaction = {
  id: string
  kind: 'income' | 'expense' | 'transfer'
  amount_cents: number
  transaction_date: string
  account_id: string
  transfer_account_id: string | null
  category_id: string | null
  notes: string
  tags: string[]
  split_lines: TransactionSplit[]
  recurring_template_id: string | null
  recurring_occurrence_date: string | null
}

export type InsightCategory = { id: string; name: string }

export type RecurringPlan = {
  id: string
  name: string
  kind: 'income' | 'expense'
  amount_cents: number
  cadence: RecurrenceCadence
  next_due_date: string
  day_of_month: number | null
  account_id: string
  active: boolean
}

export type SavingsPlan = {
  id: string
  monthly_auto_cents: number
  next_auto_date: string | null
  auto_day_of_month: number | null
}

export type ForecastEvent = {
  date: string
  account_id: string
  amount_cents: number
  source: 'transaction' | 'recurring-income' | 'recurring-expense' | 'debt-minimum' | 'scenario'
}

export type InsightAlert = {
  id: string
  type: 'spending-spike' | 'possible-duplicate' | 'subscription-increase'
  title: string
  detail: string
  transactionIds: string[]
}

export type ForecastAccount = { id: string; kind: string; name: string }

export type WhatIfScenario = {
  monthlyPayCutCents: number
  newCarPaymentCents: number
  extraLoanPaymentCents: number
  paymentAccountId: string | null
  loanAccountId: string | null
  startDate: string
  endDate: string
}

function addCents(left: number, right: number) {
  const total = left + right
  if (!Number.isSafeInteger(total)) throw new RangeError('Insight totals exceed the safe integer range.')
  return total
}

export function sumCents(values: number[]) {
  return values.reduce((total, value) => addCents(total, value), 0)
}

function previousMonth(month: string, offset: number) {
  const [year, value] = month.split('-').map(Number)
  const date = new Date(Date.UTC(year, value - 1 - offset, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

export function shiftDate(date: string, days: number) {
  const shifted = new Date(`${date}T00:00:00Z`)
  shifted.setUTCDate(shifted.getUTCDate() + days)
  return shifted.toISOString().slice(0, 10)
}

export function daysBetweenDates(startDate: string, endDate: string) {
  return Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000)
}

function addMonthTotals(target: Map<string, number>, key: string, amount: number) {
  target.set(key, addCents(target.get(key) ?? 0, amount))
}

export function buildMonthlyCashFlow(
  transactions: InsightTransaction[],
  currentMonth: string,
  monthCount = 6,
) {
  return Array.from({ length: monthCount }, (_, index) => {
    const month = previousMonth(currentMonth, monthCount - index - 1)
    let incomeCents = 0
    let expenseCents = 0
    for (const transaction of transactions) {
      if (!transaction.transaction_date.startsWith(month) || transaction.kind === 'transfer') continue
      if (transaction.kind === 'income') incomeCents = addCents(incomeCents, transaction.amount_cents)
      else expenseCents = addCents(expenseCents, transaction.amount_cents)
    }
    return { month, incomeCents, expenseCents, netCents: addCents(incomeCents, -expenseCents) }
  })
}

export function buildCategorySpending(
  transactions: InsightTransaction[],
  categories: InsightCategory[],
  month: string,
) {
  const categoryNames = new Map(categories.map((category) => [category.id, category.name]))
  const totals = new Map<string, number>()
  for (const transaction of transactions) {
    if (transaction.kind !== 'expense' || !transaction.transaction_date.startsWith(month)) continue
    if (transaction.split_lines.length) {
      for (const split of transaction.split_lines) addMonthTotals(totals, split.category_id, split.amount_cents)
    } else {
      addMonthTotals(totals, transaction.category_id ?? 'uncategorized', transaction.amount_cents)
    }
  }
  return [...totals.entries()]
    .map(([categoryId, amountCents]) => ({ categoryId, name: categoryNames.get(categoryId) ?? 'Uncategorized', amountCents }))
    .sort((a, b) => b.amountCents - a.amountCents)
}

function categoryMonthlyTotals(transactions: InsightTransaction[], month: string) {
  const totals = new Map<string, number>()
  for (const transaction of transactions) {
    if (transaction.kind !== 'expense' || !transaction.transaction_date.startsWith(month)) continue
    if (transaction.split_lines.length) {
      for (const split of transaction.split_lines) addMonthTotals(totals, split.category_id, split.amount_cents)
    } else {
      addMonthTotals(totals, transaction.category_id ?? 'uncategorized', transaction.amount_cents)
    }
  }
  return totals
}

export function analyzeSpendingAlerts(
  transactions: InsightTransaction[],
  categories: InsightCategory[],
  recurring: RecurringPlan[],
  currentMonth: string,
): InsightAlert[] {
  const alerts: InsightAlert[] = []
  const currentTotals = categoryMonthlyTotals(transactions, currentMonth)
  const historyMonths = [1, 2, 3].map((offset) => previousMonth(currentMonth, offset))
  const monthsWithHistory = historyMonths.filter((month) =>
    transactions.some((transaction) => transaction.kind === 'expense' && transaction.transaction_date.startsWith(month))).length
  for (const [categoryId, currentCents] of currentTotals) {
    const historyValues = historyMonths.map((month) => categoryMonthlyTotals(transactions, month).get(categoryId) ?? 0)
    const comparisonCents = monthsWithHistory >= 3
      ? Math.round(sumCents(historyValues) / 3)
      : historyValues[0] ?? 0
    const spikeThreshold = monthsWithHistory >= 3
      ? Math.max(Math.round(comparisonCents * 1.5), comparisonCents + 5000)
      : comparisonCents + 5000
    if (currentCents > spikeThreshold) {
      alerts.push({
        id: `spike:${categoryId}`,
        type: 'spending-spike',
        title: `Spending spike: ${categories.find((category) => category.id === categoryId)?.name ?? 'Category'}`,
        detail: `${formatMoney(currentCents - comparisonCents)} above ${monthsWithHistory >= 3 ? 'the recent 3-month average' : 'the previous month'} so far.`,
        transactionIds: [],
      })
    }
  }

  const merchants = transactions
    .filter((transaction) => transaction.kind === 'expense' && transaction.notes.trim())
    .map((transaction) => ({
      transaction,
      merchant: transaction.notes.toLowerCase().replace(/[^a-z0-9]/g, ''),
    }))
    .filter((entry) => entry.merchant)
    .sort((a, b) => a.transaction.transaction_date.localeCompare(b.transaction.transaction_date))
  const duplicatePairs = new Set<string>()
  for (let index = 0; index < merchants.length; index += 1) {
    const current = merchants[index]!
    for (let priorIndex = index - 1; priorIndex >= 0; priorIndex -= 1) {
      const prior = merchants[priorIndex]!
      const age = daysBetweenDates(prior.transaction.transaction_date, current.transaction.transaction_date)
      if (age > 3) break
      if (prior.merchant !== current.merchant
        || prior.transaction.account_id !== current.transaction.account_id
        || prior.transaction.amount_cents !== current.transaction.amount_cents) continue
      const pair = [prior.transaction.id, current.transaction.id].sort().join(':')
      if (duplicatePairs.has(pair)) continue
      duplicatePairs.add(pair)
      alerts.push({
        id: `duplicate:${pair}`,
        type: 'possible-duplicate',
        title: `Possible duplicate: ${current.transaction.notes.trim()}`,
        detail: `Two ${formatMoney(current.transaction.amount_cents)} charges hit the same account within ${age} ${age === 1 ? 'day' : 'days'}.`,
        transactionIds: [prior.transaction.id, current.transaction.id],
      })
    }
  }

  const recurringById = new Map(recurring.map((item) => [item.id, item]))
  const recurringCharges = new Map<string, InsightTransaction[]>()
  for (const transaction of transactions) {
    if (transaction.kind !== 'expense' || !transaction.recurring_template_id) continue
    const items = recurringCharges.get(transaction.recurring_template_id) ?? []
    items.push(transaction)
    recurringCharges.set(transaction.recurring_template_id, items)
  }
  for (const [recurringId, charges] of recurringCharges) {
    const template = recurringById.get(recurringId)
    if (!template || template.kind !== 'expense') continue
    charges.sort((a, b) => b.transaction_date.localeCompare(a.transaction_date))
    const latest = charges[0]!
    const previous = charges[1]
    const priorAmount = previous?.amount_cents ?? latest.amount_cents
    const currentAmount = Math.max(template.amount_cents, latest.amount_cents)
    const delta = currentAmount - priorAmount
    if (delta >= Math.max(500, Math.round(priorAmount * 0.05))) {
      alerts.push({
        id: `subscription:${recurringId}`,
        type: 'subscription-increase',
        title: `Recurring price increase: ${template.name}`,
        detail: previous
          ? `The latest charge is ${formatMoney(delta)} higher than its previous charge.`
          : `The scheduled amount is ${formatMoney(delta)} above its most recent charge.`,
        transactionIds: previous ? [previous.id, latest.id] : [latest.id],
      })
    }
  }
  return alerts.sort((a, b) => a.type.localeCompare(b.type) || a.title.localeCompare(b.title))
}

export function getNextPayday(recurring: RecurringPlan[], today: string): string | null {
  const paydays = recurring.filter((item) => item.active && item.kind === 'income')
  const candidates = paydays.map((item) => {
    let date = item.next_due_date
    let attempts = 0
    while (date < today && attempts < 120) {
      date = advanceRecurringDate(date, item.cadence, item.day_of_month)
      attempts += 1
    }
    return date
  }).filter((date) => date >= today)
  return candidates.sort()[0] ?? null
}

export function buildRecurringEvents(
  recurring: RecurringPlan[],
  transactions: InsightTransaction[],
  startDate: string,
  endDate: string,
): ForecastEvent[] {
  const events: ForecastEvent[] = []
  for (const item of recurring.filter((plan) => plan.active)) {
    let occurrence = item.next_due_date
    let count = 0
    while (occurrence <= endDate && count < 400) {
      const date = occurrence < startDate ? startDate : occurrence
      const alreadyRecorded = transactions.some((transaction) =>
        transaction.recurring_template_id === item.id
        && transaction.recurring_occurrence_date === occurrence)
      if (!alreadyRecorded) {
        events.push({
          date,
          account_id: item.account_id,
          amount_cents: item.kind === 'income' ? item.amount_cents : -item.amount_cents,
          source: item.kind === 'income' ? 'recurring-income' : 'recurring-expense',
        })
      }
      occurrence = advanceRecurringDate(occurrence, item.cadence, item.day_of_month)
      count += 1
    }
  }
  return events
}

export function buildFutureTransactionEvents(transactions: InsightTransaction[], afterDate: string): ForecastEvent[] {
  const events: ForecastEvent[] = []
  for (const transaction of transactions) {
    if (transaction.transaction_date <= afterDate) continue
    if (transaction.kind === 'transfer') {
      events.push({ date: transaction.transaction_date, account_id: transaction.account_id, amount_cents: -transaction.amount_cents, source: 'transaction' })
      if (transaction.transfer_account_id) {
        events.push({ date: transaction.transaction_date, account_id: transaction.transfer_account_id, amount_cents: transaction.amount_cents, source: 'transaction' })
      }
    } else {
      events.push({
        date: transaction.transaction_date,
        account_id: transaction.account_id,
        amount_cents: transaction.kind === 'income' ? transaction.amount_cents : -transaction.amount_cents,
        source: 'transaction',
      })
    }
  }
  return events
}

export function buildSavingsContributionDates(goals: SavingsPlan[], startDate: string, endDate: string) {
  return goals.flatMap((goal) => {
    if (!goal.monthly_auto_cents || !goal.next_auto_date || !goal.auto_day_of_month) return []
    let occurrence = goal.next_auto_date
    let count = 0
    const dates: string[] = []
    while (occurrence <= endDate && count < 400) {
      if (occurrence >= startDate) dates.push(occurrence)
      occurrence = advanceRecurringDate(occurrence, 'monthly', goal.auto_day_of_month)
      count += 1
    }
    return dates.map((date) => ({ goalId: goal.id, date, amountCents: goal.monthly_auto_cents }))
  })
}

export type DebtDueAccount = ForecastAccount & {
  kind: string
  minimum_payment_cents: number
  payment_due_day: number | null
  payment_account_id: string | null
}

export function buildMonthlyMinimumDueItems(
  accounts: DebtDueAccount[],
  balances: Map<string, number>,
  startDate: string,
  endDate: string,
  transactions: InsightTransaction[] = [],
) {
  const dueItems: { accountId: string; date: string; amountCents: number; paymentAccountId: string | null }[] = []
  const [year, month] = startDate.split('-').map(Number)
  let currentMonth = new Date(Date.UTC(year, month - 1, 1))
  const remaining = new Map(accounts.map((account) => [account.id, Math.max(0, -(balances.get(account.id) ?? 0))]))
  let count = 0
  while (currentMonth.toISOString().slice(0, 7) <= endDate.slice(0, 7) && count < 4) {
    for (const debt of accounts) {
      if (!['credit_card', 'loan'].includes(debt.kind)
        || !debt.minimum_payment_cents
        || !debt.payment_due_day) continue
      const monthEnd = new Date(Date.UTC(currentMonth.getUTCFullYear(), currentMonth.getUTCMonth() + 1, 0)).getUTCDate()
      const day = Math.min(debt.payment_due_day, monthEnd)
      const dueDate = `${currentMonth.getUTCFullYear()}-${String(currentMonth.getUTCMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      if (dueDate < startDate || dueDate > endDate) continue
      const outstanding = remaining.get(debt.id) ?? 0
      if (!outstanding) continue
      const paymentsForDueDate = transactions
        .filter((transaction) => transaction.kind === 'transfer'
          && transaction.transaction_date === dueDate
          && transaction.transfer_account_id === debt.id)
        .reduce((total, transaction) => addCents(total, transaction.amount_cents), 0)
      const paidBeforeForecast = dueDate <= startDate ? paymentsForDueDate : 0
      const plannedPayment = dueDate > startDate ? paymentsForDueDate : 0
      const balanceBeforeDue = Math.max(0, outstanding - plannedPayment)
      const amountCents = Math.min(
          balanceBeforeDue,
          Math.max(0, debt.minimum_payment_cents - paidBeforeForecast - plannedPayment),
      )
      remaining.set(debt.id, Math.max(0, balanceBeforeDue - amountCents))
      if (!amountCents) continue
      dueItems.push({ accountId: debt.id, date: dueDate, amountCents, paymentAccountId: debt.payment_account_id })
    }
    currentMonth = new Date(Date.UTC(currentMonth.getUTCFullYear(), currentMonth.getUTCMonth() + 1, 1))
    count += 1
  }
  return dueItems
}

export function buildDebtMinimumEvents(
  accounts: (ForecastAccount & {
    kind: string
    minimum_payment_cents: number
    payment_due_day: number | null
    payment_account_id: string | null
  })[],
  balances: Map<string, number>,
  startDate: string,
  endDate: string,
  transactions: InsightTransaction[] = [],
): ForecastEvent[] {
  const events: ForecastEvent[] = []
  for (const due of buildMonthlyMinimumDueItems(accounts, balances, startDate, endDate, transactions)) {
    if (!due.paymentAccountId) continue
    events.push({ date: due.date, account_id: due.paymentAccountId, amount_cents: -due.amountCents, source: 'debt-minimum' })
    events.push({ date: due.date, account_id: due.accountId, amount_cents: due.amountCents, source: 'debt-minimum' })
  }
  return events
}

export function calculateSafeToSpend(
  liquidCashCents: number,
  obligationsCents: number[],
  daysUntilPayday: number,
): { obligationsCents: number; dailyCents: number } {
  if (!Number.isSafeInteger(liquidCashCents) || !Number.isInteger(daysUntilPayday) || daysUntilPayday < 1) {
    throw new RangeError('Safe-to-spend needs integer cents and at least one day until payday.')
  }
  const obligations = sumCents(obligationsCents)
  const numerator = BigInt(liquidCashCents) - BigInt(obligations)
  const days = BigInt(daysUntilPayday)
  let daily = numerator / days
  if (numerator < 0 && numerator % days !== 0n) daily -= 1n
  const dailyCents = Number(daily)
  if (!Number.isSafeInteger(dailyCents)) throw new RangeError('Safe-to-spend exceeds the safe integer range.')
  return { obligationsCents: obligations, dailyCents }
}

export function buildBalanceForecast(
  accounts: ForecastAccount[],
  startingBalances: Map<string, number>,
  events: ForecastEvent[],
  startDate: string,
  horizons = [30, 60, 90],
  lowBalanceThresholdCents = 10000,
) {
  const balances = new Map(startingBalances)
  const orderedEvents = [...events].sort((a, b) => a.date.localeCompare(b.date))
  const warnings = new Map<string, { accountId: string; date: string; balanceCents: number }>()
  for (const account of accounts.filter((entry) => ['checking', 'savings', 'cash'].includes(entry.kind))) {
    const balance = balances.get(account.id) ?? 0
    if (balance < lowBalanceThresholdCents) {
      warnings.set(account.id, { accountId: account.id, date: startDate, balanceCents: balance })
    }
  }
  const snapshots = []
  let eventIndex = 0
  for (const horizon of [...horizons].sort((a, b) => a - b)) {
    const endDate = shiftDate(startDate, horizon)
    while (eventIndex < orderedEvents.length && orderedEvents[eventIndex]!.date <= endDate) {
      const event = orderedEvents[eventIndex]!
      const next = addCents(balances.get(event.account_id) ?? 0, event.amount_cents)
      balances.set(event.account_id, next)
      const account = accounts.find((entry) => entry.id === event.account_id)
      if (account && ['checking', 'savings', 'cash'].includes(account.kind)
        && next < lowBalanceThresholdCents && !warnings.has(account.id)) {
        warnings.set(account.id, { accountId: account.id, date: event.date, balanceCents: next })
      }
      eventIndex += 1
    }
    const liquidCashCents = sumCents(accounts
      .filter((account) => ['checking', 'savings', 'cash'].includes(account.kind))
      .map((account) => balances.get(account.id) ?? 0))
    const netWorthCents = sumCents([...balances.values()])
    snapshots.push({ horizonDays: horizon, date: endDate, liquidCashCents, netWorthCents, balances: new Map(balances) })
  }
  return { snapshots, warnings: [...warnings.values()] }
}

export function buildWhatIfEvents(
  recurringEvents: ForecastEvent[],
  scenario: WhatIfScenario,
  currentBalances: Map<string, number>,
): ForecastEvent[] {
  const events: ForecastEvent[] = []
  if (scenario.monthlyPayCutCents > 0) {
    const incomeByMonth = new Map<string, ForecastEvent[]>()
    for (const event of recurringEvents.filter((entry) => entry.source === 'recurring-income')) {
      const month = event.date.slice(0, 7)
      const monthEvents = incomeByMonth.get(month) ?? []
      monthEvents.push(event)
      incomeByMonth.set(month, monthEvents)
    }
    for (const monthEvents of incomeByMonth.values()) {
      let cutRemaining = scenario.monthlyPayCutCents
      for (const event of monthEvents) {
        if (!cutRemaining) break
        const reduction = Math.min(cutRemaining, event.amount_cents)
        if (reduction > 0) {
          events.push({ ...event, amount_cents: -reduction, source: 'scenario' })
          cutRemaining -= reduction
        }
      }
    }
  }
  if (scenario.newCarPaymentCents > 0 && scenario.paymentAccountId) {
    let date = scenario.startDate
    const anchorDay = Number(scenario.startDate.slice(8))
    for (let count = 0; count < 4; count += 1) {
      date = advanceRecurringDate(date, 'monthly', anchorDay)
      if (date > scenario.endDate) break
      events.push({ date, account_id: scenario.paymentAccountId, amount_cents: -scenario.newCarPaymentCents, source: 'scenario' })
    }
  }
  if (scenario.extraLoanPaymentCents > 0 && scenario.paymentAccountId && scenario.loanAccountId) {
    const debtBalance = Math.max(0, -(currentBalances.get(scenario.loanAccountId) ?? 0))
    const payment = Math.min(debtBalance, scenario.extraLoanPaymentCents)
    if (payment > 0) {
      events.push({ date: scenario.startDate, account_id: scenario.paymentAccountId, amount_cents: -payment, source: 'scenario' })
      events.push({ date: scenario.startDate, account_id: scenario.loanAccountId, amount_cents: payment, source: 'scenario' })
    }
  }
  return events
}
