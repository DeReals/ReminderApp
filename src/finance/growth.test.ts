import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  allocateSurplusCents,
  buildNetWorthTrend,
  calculateEmergencyFundMonths,
  calculateEssentialMonthlyAverage,
  evaluateSweepRules,
  findIdleCash,
} from './growth.ts'
import type { GrowthAccount, GrowthTransaction, SweepRule } from './growth.ts'

const transaction = (overrides: Partial<GrowthTransaction>): GrowthTransaction => ({
  id: 'transaction',
  kind: 'expense',
  amount_cents: 1000,
  transaction_date: '2026-10-10',
  account_id: 'checking',
  transfer_account_id: null,
  category_id: 'housing',
  split_lines: [],
  ...overrides,
})

const account = (overrides: Partial<GrowthAccount>): GrowthAccount => ({
  id: 'checking',
  name: 'Checking',
  kind: 'checking',
  opening_balance_cents: 0,
  ...overrides,
})

describe('finance growth calculations', () => {
  it('averages essential spending across months with transaction history', () => {
    const transactions = [
      transaction({ id: 'oct', transaction_date: '2026-10-10', amount_cents: 10000 }),
      transaction({ id: 'nov', transaction_date: '2026-11-10', amount_cents: 20000 }),
      transaction({
        id: 'dec-split',
        transaction_date: '2026-12-10',
        amount_cents: 15000,
        category_id: null,
        split_lines: [
          { category_id: 'housing', amount_cents: 12000 },
          { category_id: 'fun', amount_cents: 3000 },
        ],
      }),
      transaction({ id: 'nonessential', transaction_date: '2026-11-15', category_id: 'fun', amount_cents: 50000 }),
    ]
    assert.deepEqual(calculateEssentialMonthlyAverage(transactions, ['housing'], '2027-01'), {
      averageMonthlyCents: 14000,
      historyMonths: 3,
      totalCents: 42000,
    })
  })

  it('reports emergency fund coverage in whole tenths without rounding up', () => {
    assert.equal(calculateEmergencyFundMonths(25000, 10000), 25)
    assert.equal(calculateEmergencyFundMonths(25999, 10000), 25)
    assert.equal(calculateEmergencyFundMonths(1000, 0), null)
    assert.throws(() => calculateEmergencyFundMonths(-1, 100), RangeError)
  })

  it('allocates every surplus cent across percentages summing to 100', () => {
    assert.deepEqual(allocateSurplusCents(1001, { debt: 33, emergency: 33, investing: 34 }), {
      debtCents: 330,
      emergencyCents: 330,
      investingCents: 341,
    })
    assert.throws(() => allocateSurplusCents(100, { debt: 50, emergency: 30, investing: 30 }), RangeError)
  })

  it('flags only liquid account balances above the idle-cash threshold', () => {
    const accounts = [
      account({ id: 'checking', kind: 'checking' }),
      account({ id: 'savings', name: 'Savings', kind: 'savings' }),
      account({ id: 'cash', name: 'Cash', kind: 'cash' }),
      account({ id: 'loan', name: 'Loan', kind: 'loan' }),
    ]
    assert.deepEqual(findIdleCash(accounts, new Map([
      ['checking', 20000],
      ['savings', 9000],
      ['cash', 12000],
      ['loan', -50000],
    ]), 10000), [
      { accountId: 'checking', name: 'Checking', balanceCents: 20000, idleCents: 10000 },
      { accountId: 'cash', name: 'Cash', balanceCents: 12000, idleCents: 2000 },
    ])
  })

  it('evaluates sweep rules in order without sweeping below the trigger balance', () => {
    const rules: SweepRule[] = [
      {
        id: 'fixed',
        name: 'Move a set amount',
        source_account_id: 'checking',
        destination_account_id: 'savings',
        threshold_balance_cents: 5000,
        sweep_mode: 'fixed',
        fixed_amount_cents: 7000,
        active: true,
      },
      {
        id: 'excess',
        name: 'Move remaining excess',
        source_account_id: 'checking',
        destination_account_id: 'savings',
        threshold_balance_cents: 5000,
        sweep_mode: 'excess',
        fixed_amount_cents: null,
        active: true,
      },
    ]
    assert.deepEqual(evaluateSweepRules(rules, new Map([['checking', 20000], ['savings', 0]])), [
      { ruleId: 'fixed', ruleName: 'Move a set amount', sourceAccountId: 'checking', destinationAccountId: 'savings', amountCents: 7000 },
      { ruleId: 'excess', ruleName: 'Move remaining excess', sourceAccountId: 'checking', destinationAccountId: 'savings', amountCents: 8000 },
    ])
  })

  it('trends assets and liabilities from historical transactions while treating transfers as balance-neutral', () => {
    const accounts = [
      account({ id: 'checking', opening_balance_cents: 100000 }),
      account({ id: 'card', name: 'Card', kind: 'credit_card', opening_balance_cents: -30000 }),
      account({ id: 'new-savings', name: 'New savings', kind: 'savings', opening_balance_cents: 50000, created_at: '2026-12-01T10:00:00Z' }),
    ]
    const transactions = [
      transaction({ id: 'expense', amount_cents: 10000, transaction_date: '2026-11-02' }),
      transaction({
        id: 'payment',
        kind: 'transfer',
        amount_cents: 5000,
        account_id: 'checking',
        transfer_account_id: 'card',
        category_id: null,
        transaction_date: '2026-12-05',
      }),
      transaction({ id: 'future', kind: 'income', amount_cents: 25000, transaction_date: '2027-01-02' }),
    ]
    const trend = buildNetWorthTrend(accounts, transactions, '2026-12-20', 3)
    assert.deepEqual(trend, [
      { month: '2026-10', assetsCents: 100000, liabilitiesCents: 30000, netWorthCents: 70000 },
      { month: '2026-11', assetsCents: 90000, liabilitiesCents: 30000, netWorthCents: 60000 },
      { month: '2026-12', assetsCents: 135000, liabilitiesCents: 25000, netWorthCents: 110000 },
    ])
  })
})
