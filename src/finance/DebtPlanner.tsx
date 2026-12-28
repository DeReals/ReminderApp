import { useEffect, useMemo, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { AlertTriangle, ChevronDown, ChevronUp, CreditCard, Pencil, ShieldCheck } from 'lucide-react'
import {
  calculateInterestCents,
  calculateMonthlyInterestCents,
  calculateNetWorth,
  calculateRoundUpCents,
  calculateUtilization,
  formatMoney,
  getEffectiveRateBps,
  parseMoneyInput,
  simulateDebtPayoff,
  type DebtAccount,
  type DebtPayoffResult,
  type DebtStrategy,
  type BudgetTransaction,
} from './money'

type Account = Omit<DebtAccount, 'balance_cents'> & {
  name: string
  kind: string
  credit_limit_cents: number | null
}

type DebtSettings = {
  monthly_payment_budget_cents: number | null
  roundups_enabled: boolean
  snowflake_cents: number
  snowflake_target_account_id: string | null
  round_up_target_account_id: string | null
  custom_order: string[]
}

type Props = {
  client: SupabaseClient
  userId: string
  accounts: Account[]
  balances: Map<string, number>
  transactions: BudgetTransaction[]
  onEditAccount: (accountId: string) => void
}

const todayKey = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function subtractDays(date: string, days: number) {
  const result = new Date(`${date}T00:00:00Z`)
  result.setUTCDate(result.getUTCDate() - days)
  return result.toISOString().slice(0, 10)
}

function formatRate(rateBps: number) {
  return `${(rateBps / 100).toFixed(2)}%`
}

function dateLabel(date: string) {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    .format(new Date(`${date}T12:00:00`))
}

function payoffLabel(result: DebtPayoffResult) {
  if (result.insufficientMinimum) return 'Below minimums'
  if (result.debtFreeDate) return result.months === 0 ? 'Already clear' : dateLabel(result.debtFreeDate)
  return '100+ years'
}

export default function DebtPlanner({ client, userId, accounts, balances, transactions, onEditAccount }: Props) {
  const [paymentDraft, setPaymentDraft] = useState('')
  const [snowflakeDraft, setSnowflakeDraft] = useState('')
  const [roundupsEnabled, setRoundupsEnabled] = useState(false)
  const [roundUpTarget, setRoundUpTarget] = useState('')
  const [snowflakeTarget, setSnowflakeTarget] = useState('')
  const [customOrder, setCustomOrder] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const debts = useMemo(() => accounts.flatMap((account) => {
    const balance = Math.max(0, -(balances.get(account.id) ?? 0))
    return balance > 0 ? [{ ...account, balance_cents: balance }] : []
  }), [accounts, balances])
  const today = todayKey()
  const roundUps = calculateRoundUpCents(transactions, subtractDays(today, 30))
  const cards = accounts.filter((account) => account.kind === 'credit_card')
  const cardBalance = calculateNetWorth(cards.map((account) => Math.max(0, -(balances.get(account.id) ?? 0))))
  const totalCreditLimit = calculateNetWorth(cards.map((account) => account.credit_limit_cents ?? 0))
  const allCardsHaveLimits = cards.length > 0 && cards.every((account) => (account.credit_limit_cents ?? 0) > 0)
  const overallUtilization = allCardsHaveLimits ? calculateUtilization(cardBalance, totalCreditLimit) : null
  const paymentBudgetCents = parseMoneyInput(paymentDraft)
  const snowflakeCents = snowflakeDraft.trim() ? parseMoneyInput(snowflakeDraft) : 0
  const minimumTotal = calculateNetWorth(debts.map((debt) => debt.minimum_payment_cents))
  const appliedRoundUps = roundupsEnabled ? roundUps : 0
  const strategies: { value: DebtStrategy; label: string }[] = [
    { value: 'avalanche', label: 'Avalanche' },
    { value: 'snowball', label: 'Snowball' },
    { value: 'custom', label: 'Custom order' },
  ]
  const simulations = paymentBudgetCents !== null && paymentBudgetCents >= 0 && snowflakeCents !== null
    ? strategies.map((strategy) => ({
      ...strategy,
      result: simulateDebtPayoff(debts, {
        strategy: strategy.value,
        monthlyBudgetCents: paymentBudgetCents,
        customOrder,
        monthlyRoundUpsCents: appliedRoundUps,
        roundUpTargetId: roundUpTarget,
        snowflakeCents,
        snowflakeTargetId: snowflakeTarget,
        startDate: today,
      }),
    }))
    : []
  const minimumOnly = simulateDebtPayoff(debts, {
    strategy: 'minimum',
    monthlyBudgetCents: 0,
    startDate: today,
  })

  useEffect(() => {
    let active = true
    async function loadSettings() {
      setLoading(true)
      const { data, error: settingsError } = await client.from('finance_debt_settings')
        .select('*').eq('user_id', userId).maybeSingle()
      if (!active) return
      if (settingsError) {
        setError(`Could not load debt payoff settings: ${settingsError.message}`)
        setLoading(false)
        return
      }
      const defaultOrder = debts.map((debt) => debt.id)
      if (data) {
        const saved = data as DebtSettings
        const storedOrder = saved.custom_order.filter((id) => defaultOrder.includes(id))
        setPaymentDraft(saved.monthly_payment_budget_cents === null
          ? (calculateNetWorth(debts.map((debt) => debt.minimum_payment_cents)) / 100).toFixed(2)
          : (saved.monthly_payment_budget_cents / 100).toFixed(2))
        setSnowflakeDraft(saved.snowflake_cents ? (saved.snowflake_cents / 100).toFixed(2) : '')
        setRoundupsEnabled(saved.roundups_enabled)
        setRoundUpTarget(defaultOrder.includes(saved.round_up_target_account_id ?? '')
          ? saved.round_up_target_account_id ?? '' : defaultOrder[0] ?? '')
        setSnowflakeTarget(defaultOrder.includes(saved.snowflake_target_account_id ?? '')
          ? saved.snowflake_target_account_id ?? '' : defaultOrder[0] ?? '')
        setCustomOrder([...storedOrder, ...defaultOrder.filter((id) => !storedOrder.includes(id))])
      } else {
        setPaymentDraft((calculateNetWorth(debts.map((debt) => debt.minimum_payment_cents)) / 100).toFixed(2))
        setRoundUpTarget(defaultOrder[0] ?? '')
        setSnowflakeTarget(defaultOrder[0] ?? '')
        setCustomOrder(defaultOrder)
      }
      setLoading(false)
    }
    void loadSettings()
    return () => { active = false }
  }, [client, userId, debts])

  async function saveSettings() {
    if (paymentBudgetCents === null || paymentBudgetCents < 0) {
      setError('Enter a monthly payment amount with up to two decimal places.')
      return
    }
    if (snowflakeCents === null || snowflakeCents < 0) {
      setError('Enter a one-off payment with up to two decimal places.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    const payload = {
      user_id: userId,
      monthly_payment_budget_cents: paymentBudgetCents,
      roundups_enabled: roundupsEnabled,
      snowflake_cents: snowflakeCents,
      snowflake_target_account_id: snowflakeTarget || null,
      round_up_target_account_id: roundUpTarget || null,
      custom_order: customOrder.filter((id) => debts.some((debt) => debt.id === id)),
    }
    const { error: saveError } = await client.from('finance_debt_settings').upsert(payload, { onConflict: 'user_id' })
    setSaving(false)
    if (saveError) setError(`Could not save payoff settings: ${saveError.message}`)
    else {
      setNotice('Payoff settings saved.')
    }
  }

  function moveCustomDebt(id: string, direction: -1 | 1) {
    const order = debts.map((debt) => debt.id)
      .sort((a, b) => customOrder.indexOf(a) - customOrder.indexOf(b))
    const index = order.indexOf(id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= order.length) return
    ;[order[index], order[target]] = [order[target], order[index]]
    setCustomOrder(order)
  }

  function getSavedInterest(result: DebtPayoffResult) {
    if (result.insufficientMinimum || result.months === null || minimumOnly.insufficientMinimum || minimumOnly.months === null) return null
    return Math.max(0, minimumOnly.totalInterestCents - result.totalInterestCents)
  }

  if (loading) return <section className="finance-section"><div className="loading-state"><span className="loader" /> Loading debt planner…</div></section>
  if (!debts.length) return <section className="finance-section debt-planner-section">
    <div className="finance-section-heading"><div><span className="eyebrow"><CreditCard size={13} /> PAY DOWN DEBT</span><h2>Debt payoff planner</h2></div></div>
    <div className="finance-empty finance-empty-compact"><span className="finance-empty-icon"><ShieldCheck size={20} /></span><strong>No debt balances to plan for</strong><p>Add a credit card or loan account, then record its balance and repayment terms.</p></div>
    {error && <div className="error-banner" role="alert">{error}</div>}
  </section>

  return <section className="finance-section debt-planner-section">
    <div className="finance-section-heading"><div><span className="eyebrow"><CreditCard size={13} /> PAY DOWN DEBT</span><h2>Debt payoff planner</h2></div><span>What-if only · real transactions are unchanged</span></div>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {notice && <p className="finance-success-note" role="status">{notice}</p>}

    <div className="debt-stats">
      {debts.map((debt) => {
        const effectiveRate = getEffectiveRateBps(debt, today)
        const dailyInterest = calculateInterestCents(debt.balance_cents, effectiveRate, 1)
        const monthlyInterest = calculateMonthlyInterestCents(debt.balance_cents, effectiveRate)
        const utilization = debt.kind === 'credit_card' && debt.credit_limit_cents
          ? calculateUtilization(debt.balance_cents, debt.credit_limit_cents)
          : null
        const dailyLabel = dailyInterest ? formatMoney(dailyInterest) : effectiveRate > 0 ? '<$0.01' : formatMoney(0)
        return <article className="debt-stat-card" key={debt.id}>
          <div className="debt-stat-top"><div><strong>{debt.name}</strong><span>{debt.kind === 'credit_card' ? 'Credit card' : 'Loan'}</span></div><button className="icon-button" aria-label={`Edit ${debt.name} interest settings`} onClick={() => onEditAccount(debt.id)}><Pencil size={13} /></button></div>
          <strong className="debt-stat-balance">{formatMoney(debt.balance_cents)} owed</strong>
          <div className="debt-stat-details"><span>{formatRate(effectiveRate)} APR{debt.promo_expiry_date && debt.promotional_rate_bps !== null && today < debt.promo_expiry_date ? ` · promo through ${dateLabel(debt.promo_expiry_date)}` : ''}</span><span>Min {formatMoney(debt.minimum_payment_cents)}/mo</span></div>
          <div className="debt-cost-row"><span>Interest/day <strong>{dailyLabel}</strong></span><span>Interest/month <strong>{formatMoney(monthlyInterest)}</strong></span></div>
          {utilization && <div className={`utilization-row ${utilization.aboveThirtyPercent ? 'high-utilization' : ''}`}><span>Utilization <strong>{utilization.percentage}%</strong></span>{utilization.aboveThirtyPercent && <small><AlertTriangle size={11} /> Above 30%</small>}</div>}
          {debt.kind === 'credit_card' && !debt.credit_limit_cents && <div className="utilization-row"><span>Set a credit limit to calculate utilization.</span></div>}
        </article>
      })}
    </div>
    {overallUtilization && <div className={`overall-utilization ${overallUtilization.aboveThirtyPercent ? 'high-utilization' : ''}`}>
      <span>Overall credit utilization <strong>{overallUtilization.percentage}%</strong> <small>({formatMoney(cardBalance)} of {formatMoney(totalCreditLimit)})</small></span>
      {overallUtilization.aboveThirtyPercent && <strong><AlertTriangle size={13} /> Above 30%</strong>}
    </div>}
    {cards.length > 0 && !allCardsHaveLimits && <p className="finance-help">Add a credit limit to each card to calculate overall utilization.</p>}

    <div className="debt-planner-layout">
      <div className="debt-settings-card">
        <div className="planning-card-heading"><div><span className="eyebrow">SIMULATION INPUTS</span><h3>Set your payoff plan</h3></div></div>
        <label>Monthly amount available for debt<input inputMode="decimal" value={paymentDraft} onChange={(event) => setPaymentDraft(event.target.value)} placeholder="0.00" /></label>
        <p className="finance-help">Must cover at least {formatMoney(minimumTotal)} in minimums. Any extra is rolled into the current target until it is paid off.</p>
        <div className="debt-extra-setting">
          <label className="debt-checkbox"><input type="checkbox" checked={roundupsEnabled} onChange={(event) => setRoundupsEnabled(event.target.checked)} /> Add monthly expense round-ups</label>
          <p>Trailing 30-day estimate: <strong>{formatMoney(roundUps)}</strong></p>
          {roundupsEnabled && <label>Round-ups target<select value={roundUpTarget} onChange={(event) => setRoundUpTarget(event.target.value)}>{debts.map((debt) => <option key={debt.id} value={debt.id}>{debt.name}</option>)}</select></label>}
        </div>
        <div className="debt-extra-setting">
          <label>One-off snowflake payment<input inputMode="decimal" value={snowflakeDraft} onChange={(event) => setSnowflakeDraft(event.target.value)} placeholder="0.00" /></label>
          <label>Snowflake target<select value={snowflakeTarget} onChange={(event) => setSnowflakeTarget(event.target.value)}>{debts.map((debt) => <option key={debt.id} value={debt.id}>{debt.name}</option>)}</select></label>
          <p>The snowflake is applied once at the start of each scenario.</p>
        </div>
        {debts.length > 1 && <div className="custom-order-editor"><strong>Custom payoff order</strong><span>Move debts to set the order for the custom comparison.</span>
          {debts.map((debt) => <div key={debt.id}><span>{customOrder.indexOf(debt.id) + 1}. {debt.name}</span><div><button className="icon-button" aria-label={`Move ${debt.name} up`} onClick={() => moveCustomDebt(debt.id, -1)}><ChevronUp size={14} /></button><button className="icon-button" aria-label={`Move ${debt.name} down`} onClick={() => moveCustomDebt(debt.id, 1)}><ChevronDown size={14} /></button></div></div>)}
        </div>}
        <button className="button button-secondary debt-save-button" onClick={() => void saveSettings()} disabled={saving}>{saving ? 'Saving…' : 'Save payoff settings'}</button>
      </div>

      <div className="debt-comparison-card">
        <div className="planning-card-heading"><div><span className="eyebrow">SIDE-BY-SIDE</span><h3>Payoff strategies</h3></div></div>
        <div className="debt-results-table-wrap"><table className="debt-results-table">
          <thead><tr><th>Plan</th><th>Debt-free date</th><th>Total interest</th><th>Saved vs min.</th></tr></thead>
          <tbody>
            {simulations.map(({ value, label, result }) => <tr key={value}>
              <td><strong>{label}</strong></td>
              <td>{paymentBudgetCents !== null && paymentBudgetCents < minimumTotal ? 'Below minimums' : payoffLabel(result)}</td>
              <td>{result.insufficientMinimum ? 'Increase budget' : result.months === null ? `100+ yr · ${formatMoney(result.totalInterestCents)}+` : formatMoney(result.totalInterestCents)}</td>
              <td>{getSavedInterest(result) === null ? '—' : formatMoney(getSavedInterest(result) ?? 0)}</td>
            </tr>)}
            {!simulations.length && <tr><td colSpan={4}>Enter a valid monthly payment and snowflake amount to compare plans.</td></tr>}
            <tr className="minimum-only-row"><td><strong>Minimum only</strong></td><td>{payoffLabel(minimumOnly)}</td><td>{minimumOnly.months === null ? `100+ yr · ${formatMoney(minimumOnly.totalInterestCents)}+` : formatMoney(minimumOnly.totalInterestCents)}</td><td>—</td></tr>
          </tbody>
        </table></div>
        <p className="finance-help">Estimate assumes interest accrues monthly, minimum payments stay fixed, and extra payments roll over. Promo APR applies until its expiry date. Use account transfers to record real card or loan payments.</p>
      </div>
    </div>
  </section>
}
