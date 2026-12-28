import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  calculateAccountBalances,
  calculateAccountBalancesAsOf,
  calculateBudgetSpent,
  calculateInterestCents,
  calculateMonthlyInterestCents,
  calculateRoundUpCents,
  calculateSavingsGoalProgress,
  calculateMonthlyTotals,
  calculateNetWorth,
  calculateUtilization,
  getBudgetCycle,
  getEffectiveRateBps,
  advanceRecurringDate,
  simulateDebtPayoff,
  openingBalanceCents,
  parseMoneyInput,
  validateSplits,
} from './money.ts'
import type { MoneyTransaction } from './money.ts'

describe('finance money calculations', () => {
  it('parses dollars as safe integer cents and rejects invalid precision', () => {
    assert.equal(parseMoneyInput('$1,234.50'), 123450)
    assert.equal(parseMoneyInput('0.4'), 40)
    assert.equal(parseMoneyInput('12.345'), null)
    assert.equal(parseMoneyInput('-2'), null)
    assert.equal(parseMoneyInput(''), null)
  })

  it('keeps liabilities negative in net-worth balances', () => {
    assert.equal(openingBalanceCents('loan', 90000), -90000)
    const balances = calculateAccountBalances([
      { id: 'checking', kind: 'checking', opening_balance_cents: 50000 },
      { id: 'card', kind: 'credit_card', opening_balance_cents: -20000 },
    ], [
      { kind: 'expense', account_id: 'card', transfer_account_id: null, amount_cents: 3000 },
      { kind: 'transfer', account_id: 'checking', transfer_account_id: 'card', amount_cents: 5000 },
    ])
    assert.deepEqual([...balances], [['checking', 45000], ['card', -18000]])
    assert.equal(calculateNetWorth(balances.values()), 27000)
  })

  it('keeps future-dated transactions out of current account balances', () => {
    const accounts = [{ id: 'checking', kind: 'checking' as const, opening_balance_cents: 50000 }]
    const transactions: MoneyTransaction[] = [
      { kind: 'expense', account_id: 'checking', transfer_account_id: null, amount_cents: 10000, transaction_date: '2026-12-20' },
      { kind: 'expense', account_id: 'checking', transfer_account_id: null, amount_cents: 5000, transaction_date: '2026-12-30' },
    ]
    assert.equal(calculateAccountBalances(accounts, transactions).get('checking'), 35000)
    assert.equal(calculateAccountBalancesAsOf(accounts, transactions, '2026-12-27').get('checking'), 40000)
  })

  it('does not count transfers in monthly income or expense totals', () => {
    const transactions: MoneyTransaction[] = [
      { kind: 'income', account_id: 'a', transfer_account_id: null, amount_cents: 10000, transaction_date: '2026-12-10' },
      { kind: 'expense', account_id: 'a', transfer_account_id: null, amount_cents: 3000, transaction_date: '2026-12-10' },
      { kind: 'transfer', account_id: 'a', transfer_account_id: 'b', amount_cents: 5000, transaction_date: '2026-12-10' },
    ]
    assert.deepEqual(calculateMonthlyTotals(transactions, '2026-12'), {
      incomeCents: 10000,
      expenseCents: 3000,
    })
  })

  it('requires positive integer split lines to equal the transaction total', () => {
    assert.equal(validateSplits([
      { category_id: 'food', amount_cents: 250 },
      { category_id: 'home', amount_cents: 750 },
    ], 1000), true)
    assert.equal(validateSplits([{ category_id: 'food', amount_cents: 999 }], 1000), false)
    assert.equal(validateSplits([{ category_id: 'food', amount_cents: 1000.5 }], 1000), false)
  })

  it('rejects totals outside JavaScript safe integer precision', () => {
    assert.throws(() => calculateNetWorth([Number.MAX_SAFE_INTEGER, 1]), RangeError)
    assert.equal(validateSplits([
      { category_id: 'food', amount_cents: Number.MAX_SAFE_INTEGER },
      { category_id: 'home', amount_cents: 1 },
    ], Number.MAX_SAFE_INTEGER), false)
  })

  it('calculates monthly and anchored custom budget cycles', () => {
    assert.deepEqual(getBudgetCycle('2026-03-05', 'monthly', null, null), {
      startDate: '2026-03-01',
      endDate: '2026-04-01',
    })
    assert.deepEqual(getBudgetCycle('2026-03-05', 'custom', '2026-02-20', 14), {
      startDate: '2026-02-20',
      endDate: '2026-03-06',
    })
  })

  it('counts budgeted direct and split expenses, excluding income and out-of-cycle entries', () => {
    const transactions = [
      { kind: 'expense' as const, amount_cents: 5000, account_id: 'a', transfer_account_id: null, transaction_date: '2026-03-03', category_id: 'food', split_lines: [] },
      { kind: 'expense' as const, amount_cents: 4000, account_id: 'a', transfer_account_id: null, transaction_date: '2026-03-04', category_id: null, split_lines: [{ category_id: 'food', amount_cents: 1500 }, { category_id: 'home', amount_cents: 2500 }] },
      { kind: 'income' as const, amount_cents: 10000, account_id: 'a', transfer_account_id: null, transaction_date: '2026-03-05', category_id: 'food', split_lines: [] },
      { kind: 'expense' as const, amount_cents: 3000, account_id: 'a', transfer_account_id: null, transaction_date: '2026-04-01', category_id: 'food', split_lines: [] },
    ]
    assert.equal(calculateBudgetSpent(transactions, 'food', '2026-03-01', '2026-04-01'), 6500)
  })

  it('advances weekly, biweekly, and month-end recurring dates without drifting', () => {
    assert.equal(advanceRecurringDate('2026-02-27', 'weekly'), '2026-03-06')
    assert.equal(advanceRecurringDate('2026-02-27', 'biweekly'), '2026-03-13')
    assert.equal(advanceRecurringDate('2026-02-28', 'monthly', 31), '2026-03-31')
  })

  it('calculates savings goal progress and caps it at the target', () => {
    assert.deepEqual(calculateSavingsGoalProgress(10000, [2500, 3000]), {
      savedCents: 5500,
      remainingCents: 4500,
      percentage: 55,
    })
    assert.equal(calculateSavingsGoalProgress(10000, [12000]).percentage, 100)
  })

  it('calculates interest using integer cents and recognizes promotional expiry', () => {
    assert.equal(calculateInterestCents(120000, 1200, 30), 1184)
    assert.equal(calculateMonthlyInterestCents(120000, 1200), 1200)
    const debt = { id: 'card', balance_cents: 100000, interest_rate_bps: 2400, promotional_rate_bps: 0, promo_expiry_date: '2026-07-01', minimum_payment_cents: 2000 }
    assert.equal(getEffectiveRateBps(debt, '2026-06-30'), 0)
    assert.equal(getEffectiveRateBps(debt, '2026-07-01'), 2400)
  })

  it('orders avalanche and snowball differently and rolls freed budget into the next debt', () => {
    const debts = [
      { id: 'large-low-rate', balance_cents: 10000, interest_rate_bps: 500, promotional_rate_bps: null, promo_expiry_date: null, minimum_payment_cents: 1000 },
      { id: 'small-high-rate', balance_cents: 3000, interest_rate_bps: 2400, promotional_rate_bps: null, promo_expiry_date: null, minimum_payment_cents: 1000 },
    ]
    const options = { monthlyBudgetCents: 2500, startDate: '2026-01-31' }
    const avalanche = simulateDebtPayoff(debts, { ...options, strategy: 'avalanche' })
    const snowball = simulateDebtPayoff(debts, { ...options, strategy: 'snowball' })
    const custom = simulateDebtPayoff(debts, {
      ...options,
      strategy: 'custom',
      customOrder: ['large-low-rate', 'small-high-rate'],
    })
    const minimum = simulateDebtPayoff(debts, { ...options, strategy: 'minimum' })
    assert.ok(avalanche.totalInterestCents < minimum.totalInterestCents)
    assert.ok(snowball.totalInterestCents < minimum.totalInterestCents)
    assert.ok(custom.totalInterestCents > avalanche.totalInterestCents)
    assert.ok(avalanche.months !== null && avalanche.months > 0)
    assert.ok(snowball.months !== null && snowball.months > 0)
    assert.equal(minimum.debtFreeDate, '2026-12-31')
  })

  it('earmarks round-ups and a one-off snowflake payment to the selected debt', () => {
    const debt = [{ id: 'card', balance_cents: 5000, interest_rate_bps: 0, promotional_rate_bps: null, promo_expiry_date: null, minimum_payment_cents: 1000 }]
    const result = simulateDebtPayoff(debt, {
      strategy: 'avalanche',
      monthlyBudgetCents: 1000,
      monthlyRoundUpsCents: 100,
      roundUpTargetId: 'card',
      snowflakeCents: 1500,
      snowflakeTargetId: 'card',
      startDate: '2026-01-01',
    })
    assert.equal(result.months, 4)
    assert.equal(calculateRoundUpCents([
      { kind: 'expense', amount_cents: 125, account_id: 'a', transfer_account_id: null, transaction_date: '2026-01-05', category_id: null, split_lines: [] },
      { kind: 'expense', amount_cents: 300, account_id: 'a', transfer_account_id: null, transaction_date: '2026-01-06', category_id: null, split_lines: [] },
      { kind: 'transfer', amount_cents: 450, account_id: 'a', transfer_account_id: 'b', transaction_date: '2026-01-07', category_id: null, split_lines: [] },
    ], '2026-01-01'), 75)
  })

  it('flags credit utilization above 30 percent and requires minimum payments', () => {
    assert.deepEqual(calculateUtilization(3100, 10000), { percentage: 31, aboveThirtyPercent: true })
    assert.equal(calculateUtilization(3000, 10000)?.aboveThirtyPercent, false)
    const noMinimum = simulateDebtPayoff([
      { id: 'loan', balance_cents: 10000, interest_rate_bps: 1200, promotional_rate_bps: null, promo_expiry_date: null, minimum_payment_cents: 0 },
    ], { strategy: 'avalanche', monthlyBudgetCents: 1000, startDate: '2026-01-01' })
    assert.equal(noMinimum.insufficientMinimum, true)
  })

  it('switches from a promotional rate to the regular APR in the payoff forecast', () => {
    const promo = {
      id: 'card',
      balance_cents: 10000,
      interest_rate_bps: 2400,
      promotional_rate_bps: 0,
      promo_expiry_date: '2026-02-01',
      minimum_payment_cents: 1000,
    }
    const regular = { ...promo, promotional_rate_bps: null, promo_expiry_date: null }
    const options = { strategy: 'avalanche' as const, monthlyBudgetCents: 2000, startDate: '2026-01-01' }
    const promoResult = simulateDebtPayoff([promo], options)
    const regularResult = simulateDebtPayoff([regular], options)
    assert.ok(promoResult.totalInterestCents > 0)
    assert.ok(promoResult.totalInterestCents < regularResult.totalInterestCents)
  })
})
