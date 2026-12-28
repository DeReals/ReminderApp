import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  analyzeSpendingAlerts,
  buildBalanceForecast,
  buildCategorySpending,
  buildDebtMinimumEvents,
  buildFutureTransactionEvents,
  buildMonthlyCashFlow,
  buildMonthlyMinimumDueItems,
  buildRecurringEvents,
  buildSavingsContributionDates,
  buildWhatIfEvents,
  calculateSafeToSpend,
  getNextPayday,
  shiftDate,
} from './insights.ts'
import type { InsightTransaction } from './insights.ts'

const transaction = (overrides: Partial<InsightTransaction>): InsightTransaction => ({
  id: 'transaction',
  kind: 'expense',
  amount_cents: 1000,
  transaction_date: '2026-03-05',
  account_id: 'checking',
  transfer_account_id: null,
  category_id: 'food',
  notes: '',
  tags: [],
  split_lines: [],
  recurring_template_id: null,
  recurring_occurrence_date: null,
  ...overrides,
})

describe('finance insights calculations', () => {
  it('charts monthly income and expenses without counting transfers', () => {
    const transactions = [
      transaction({ id: 'income', kind: 'income', amount_cents: 50000, transaction_date: '2026-03-03' }),
      transaction({ id: 'expense', amount_cents: 12500, transaction_date: '2026-03-04' }),
      transaction({ id: 'transfer', kind: 'transfer', amount_cents: 10000, transaction_date: '2026-03-05' }),
    ]
    assert.deepEqual(buildMonthlyCashFlow(transactions, '2026-03', 1), [{
      month: '2026-03',
      incomeCents: 50000,
      expenseCents: 12500,
      netCents: 37500,
    }])
  })

  it('attributes split spending to its categories', () => {
    const transactions = [transaction({
      split_lines: [
        { category_id: 'food', amount_cents: 600 },
        { category_id: 'home', amount_cents: 400 },
      ],
    })]
    assert.deepEqual(buildCategorySpending(transactions, [
      { id: 'food', name: 'Food' },
      { id: 'home', name: 'Home' },
    ], '2026-03'), [
      { categoryId: 'food', name: 'Food', amountCents: 600 },
      { categoryId: 'home', name: 'Home', amountCents: 400 },
    ])
    assert.deepEqual(buildCategorySpending([
      transaction({ category_id: null, amount_cents: 250 }),
    ], [], '2026-03'), [
      { categoryId: 'uncategorized', name: 'Uncategorized', amountCents: 250 },
    ])
  })

  it('uses a simple dollar threshold for spikes with sparse history and matches duplicates precisely', () => {
    const transactions = [
      transaction({ id: 'old', amount_cents: 2000, transaction_date: '2026-02-03', notes: 'Cafe A' }),
      transaction({ id: 'first', amount_cents: 10000, transaction_date: '2026-03-03', notes: 'Cafe A' }),
      transaction({ id: 'second', amount_cents: 10000, transaction_date: '2026-03-04', notes: 'Cafe-A' }),
    ]
    const alerts = analyzeSpendingAlerts(transactions, [{ id: 'food', name: 'Food' }], [], '2026-03')
    assert.ok(alerts.some((alert) => alert.type === 'spending-spike'))
    assert.ok(alerts.some((alert) => alert.type === 'possible-duplicate' && alert.transactionIds.length === 2))
    assert.ok(!analyzeSpendingAlerts([
      ...transactions,
      transaction({ id: 'different-account', account_id: 'cash', amount_cents: 10000, transaction_date: '2026-03-04', notes: 'Cafe A' }),
    ], [{ id: 'food', name: 'Food' }], [], '2026-03').some((alert) =>
      alert.type === 'possible-duplicate' && alert.transactionIds.includes('different-account')))
  })

  it('generates recurrence dates, suppresses recorded occurrences, and finds the next payday', () => {
    const recurring = [{
      id: 'pay',
      name: 'Paycheck',
      kind: 'income' as const,
      amount_cents: 200000,
      cadence: 'biweekly' as const,
      next_due_date: '2026-03-01',
      day_of_month: null,
      account_id: 'checking',
      active: true,
    }]
    const recorded = transaction({
      id: 'recorded',
      kind: 'income',
      transaction_date: '2026-03-01',
      recurring_template_id: 'pay',
      recurring_occurrence_date: '2026-03-01',
    })
    assert.deepEqual(buildRecurringEvents(recurring, [recorded], '2026-03-01', '2026-03-29')
      .map((event) => event.date), ['2026-03-15', '2026-03-29'])
    assert.equal(getNextPayday(recurring, '2026-03-10'), '2026-03-15')
    assert.deepEqual(buildSavingsContributionDates([
      { id: 'goal', monthly_auto_cents: 5000, next_auto_date: '2026-03-31', auto_day_of_month: 31 },
    ], '2026-03-01', '2026-05-31').map((entry) => entry.date), ['2026-03-31', '2026-04-30', '2026-05-31'])
  })

  it('caps projected debt minimums across months and accounts for payments already recorded', () => {
    const accounts = [{
      id: 'card',
      name: 'Card',
      kind: 'credit_card',
      minimum_payment_cents: 8000,
      payment_due_day: 15,
      payment_account_id: 'checking',
    }]
    const balances = new Map([['card', -10000], ['checking', 50000]])
    const recorded = transaction({
      id: 'paid',
      kind: 'transfer',
      transaction_date: '2026-03-15',
      amount_cents: 3000,
      transfer_account_id: 'card',
    })
    assert.deepEqual(buildMonthlyMinimumDueItems(accounts, balances, '2026-03-01', '2026-05-31', [recorded]), [
      { accountId: 'card', date: '2026-03-15', amountCents: 5000, paymentAccountId: 'checking' },
      { accountId: 'card', date: '2026-04-15', amountCents: 2000, paymentAccountId: 'checking' },
    ])
    assert.equal(buildDebtMinimumEvents(accounts, balances, '2026-03-01', '2026-05-31', [recorded]).length, 4)
    const paidToday = transaction({
      id: 'paid-today',
      kind: 'transfer',
      transaction_date: '2026-03-15',
      amount_cents: 3000,
      transfer_account_id: 'card',
    })
    assert.deepEqual(buildMonthlyMinimumDueItems(
      accounts,
      new Map([['card', -7000], ['checking', 47000]]),
      '2026-03-15',
      '2026-04-30',
      [paidToday],
    ), [
      { accountId: 'card', date: '2026-03-15', amountCents: 5000, paymentAccountId: 'checking' },
      { accountId: 'card', date: '2026-04-15', amountCents: 2000, paymentAccountId: 'checking' },
    ])
  })

  it('builds safe-to-spend with floor rounding for negative values', () => {
    assert.deepEqual(calculateSafeToSpend(10000, [2500, 2500], 4), {
      obligationsCents: 5000,
      dailyCents: 1250,
    })
    assert.deepEqual(calculateSafeToSpend(0, [1000], 3), {
      obligationsCents: 1000,
      dailyCents: -334,
    })
  })

  it('projects scheduled transactions, warns on low balances, and keeps what-if events separate', () => {
    const future = transaction({ id: 'future', transaction_date: '2026-03-10', amount_cents: 15000 })
    const events = buildFutureTransactionEvents([future], '2026-03-05')
    const forecast = buildBalanceForecast([
      { id: 'checking', kind: 'checking', name: 'Checking' },
    ], new Map([['checking', 20000]]), events, '2026-03-05')
    assert.equal(forecast.snapshots[0]?.liquidCashCents, 5000)
    assert.equal(forecast.warnings[0]?.date, '2026-03-10')
    const scenario = buildWhatIfEvents([], {
      monthlyPayCutCents: 0,
      newCarPaymentCents: 0,
      extraLoanPaymentCents: 2000,
      paymentAccountId: 'checking',
      loanAccountId: 'loan',
      startDate: '2026-03-05',
      endDate: '2026-06-03',
    }, new Map([['loan', -1000]]))
    assert.deepEqual(scenario.map((event) => event.amount_cents), [-1000, 1000])
    assert.equal(shiftDate('2026-03-05', 90), '2026-06-03')
  })

  it('applies a monthly pay cut once across all paychecks in each forecast month', () => {
    const incomeEvents = [
      { date: '2026-03-10', account_id: 'checking', amount_cents: 100000, source: 'recurring-income' as const },
      { date: '2026-03-24', account_id: 'checking', amount_cents: 100000, source: 'recurring-income' as const },
      { date: '2026-04-07', account_id: 'checking', amount_cents: 100000, source: 'recurring-income' as const },
    ]
    assert.deepEqual(buildWhatIfEvents(incomeEvents, {
      monthlyPayCutCents: 10000,
      newCarPaymentCents: 0,
      extraLoanPaymentCents: 0,
      paymentAccountId: 'checking',
      loanAccountId: null,
      startDate: '2026-03-05',
      endDate: '2026-06-03',
    }, new Map()).map((event) => event.amount_cents), [-10000, -10000])
  })
})
