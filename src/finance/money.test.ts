import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  calculateAccountBalances,
  calculateMonthlyTotals,
  calculateNetWorth,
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
})
