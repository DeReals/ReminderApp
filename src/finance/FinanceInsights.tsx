import { useEffect, useMemo, useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { AlertTriangle, TrendingUp } from 'lucide-react'
import { formatMoney, parseMoneyInput } from './money'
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
  daysBetweenDates,
  getNextPayday,
  shiftDate,
  sumCents,
} from './insights'
import type {
  DebtDueAccount,
  InsightCategory,
  InsightTransaction,
  RecurringPlan,
  SavingsPlan,
  WhatIfScenario,
} from './insights'

type InsightAccount = DebtDueAccount & { opening_balance_cents: number }
type GoalRow = SavingsPlan & { id: string }

const localDateKey = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const monthLabel = (month: string) => new Intl.DateTimeFormat('en-US', { month: 'short' })
  .format(new Date(`${month}-01T12:00:00`))

export default function FinanceInsights({ client, accounts, categories, transactions, balances }: {
  client: SupabaseClient
  accounts: InsightAccount[]
  categories: InsightCategory[]
  transactions: InsightTransaction[]
  balances: Map<string, number>
}) {
  const [recurring, setRecurring] = useState<RecurringPlan[]>([])
  const [goals, setGoals] = useState<GoalRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [payCut, setPayCut] = useState('')
  const [carPayment, setCarPayment] = useState('')
  const [extraPayment, setExtraPayment] = useState('')
  const [paymentAccountId, setPaymentAccountId] = useState('')
  const [loanAccountId, setLoanAccountId] = useState('')

  useEffect(() => {
    let active = true
    async function load() {
      setLoading(true)
      const [recurringResult, goalsResult] = await Promise.all([
        client.from('finance_recurring').select('id,name,kind,amount_cents,cadence,next_due_date,day_of_month,account_id,active'),
        client.from('finance_savings_goals').select('id,monthly_auto_cents,next_auto_date,auto_day_of_month'),
      ])
      if (!active) return
      const failed = recurringResult.error ?? goalsResult.error
      if (failed) setError(`Could not load forecast inputs: ${failed.message}`)
      else {
        setRecurring(recurringResult.data as RecurringPlan[])
        setGoals(goalsResult.data as GoalRow[])
      }
      setLoading(false)
    }
    void load()
    return () => { active = false }
  }, [client])

  const today = localDateKey()
  const month = today.slice(0, 7)
  const actualTransactions = useMemo(
    () => transactions.filter((transaction) => transaction.transaction_date <= today),
    [transactions, today],
  )
  const chartMonths = useMemo(() => buildMonthlyCashFlow(actualTransactions, month, 6), [actualTransactions, month])
  const categorySpending = useMemo(() => buildCategorySpending(actualTransactions, categories, month), [actualTransactions, categories, month])
  const alerts = useMemo(() => analyzeSpendingAlerts(actualTransactions, categories, recurring, month), [actualTransactions, categories, recurring, month])
  const recurringEvents = useMemo(
    () => buildRecurringEvents(recurring, transactions, today, shiftDate(today, 90)),
    [recurring, transactions, today],
  )
  const baseEvents = useMemo(() => [
    ...buildFutureTransactionEvents(transactions, today),
    ...recurringEvents,
    ...buildDebtMinimumEvents(accounts, balances, today, shiftDate(today, 90), transactions),
  ], [transactions, recurringEvents, accounts, balances, today])
  const baseForecast = useMemo(
    () => buildBalanceForecast(accounts, balances, baseEvents, today),
    [accounts, balances, baseEvents, today],
  )

  const payday = getNextPayday(recurring, today)
  const daysUntilPayday = payday ? Math.max(1, daysBetweenDates(today, payday)) : 0
  const safeToSpend = useMemo(() => {
    if (!payday || !daysUntilPayday) return null
    const end = shiftDate(payday, -1)
    const dueRecurring = buildRecurringEvents(recurring, transactions, today, end)
      .filter((event) => event.source === 'recurring-expense' && event.date < payday)
      .map((event) => -event.amount_cents)
    const liquidAccountIds = new Set(accounts
      .filter((account) => ['checking', 'savings', 'cash'].includes(account.kind))
      .map((account) => account.id))
    const dueTransactions = transactions
      .filter((transaction) => transaction.transaction_date > today
        && transaction.transaction_date < payday)
      .filter((transaction) => transaction.kind === 'expense'
        ? liquidAccountIds.has(transaction.account_id)
        : transaction.kind === 'transfer'
          && liquidAccountIds.has(transaction.account_id)
          && !liquidAccountIds.has(transaction.transfer_account_id ?? ''))
      .map((transaction) => transaction.amount_cents)
    const dueMinimums = buildMonthlyMinimumDueItems(accounts, balances, today, end, transactions)
      .map((item) => item.amountCents)
    const plannedGoals = buildSavingsContributionDates(goals, today, end)
      .map((item) => item.amountCents)
    const liquidCash = sumCents(accounts
      .filter((account) => ['checking', 'savings', 'cash'].includes(account.kind))
      .map((account) => balances.get(account.id) ?? 0))
    return calculateSafeToSpend(liquidCash, [...dueRecurring, ...dueTransactions, ...dueMinimums, ...plannedGoals], daysUntilPayday)
  }, [payday, daysUntilPayday, recurring, transactions, today, accounts, balances, goals])

  const parsedScenarios = [payCut, carPayment, extraPayment].map((value) => value.trim() ? parseMoneyInput(value) : 0)
  const scenarioValid = parsedScenarios.every((value) => value !== null)
  const scenario: WhatIfScenario = {
    monthlyPayCutCents: parsedScenarios[0] ?? 0,
    newCarPaymentCents: parsedScenarios[1] ?? 0,
    extraLoanPaymentCents: parsedScenarios[2] ?? 0,
    paymentAccountId: paymentAccountId || null,
    loanAccountId: loanAccountId || null,
    startDate: today,
    endDate: shiftDate(today, 90),
  }
  const scenarioEvents = scenarioValid ? buildWhatIfEvents(recurringEvents, scenario, balances) : []
  const scenarioForecast = useMemo(
    () => scenarioValid
      ? buildBalanceForecast(accounts, balances, [...baseEvents, ...scenarioEvents], today)
      : null,
    [scenarioValid, accounts, balances, baseEvents, scenarioEvents, today],
  )
  const liquidAccounts = useMemo(() => accounts.filter((account) => ['checking', 'savings', 'cash'].includes(account.kind)), [accounts])
  const debtAccounts = useMemo(() => accounts.filter((account) => ['credit_card', 'loan'].includes(account.kind)), [accounts])

  useEffect(() => {
    if (!liquidAccounts.some((account) => account.id === paymentAccountId)) {
      setPaymentAccountId(liquidAccounts[0]?.id ?? '')
    }
    if (!debtAccounts.some((account) => account.id === loanAccountId)) {
      setLoanAccountId(debtAccounts[0]?.id ?? '')
    }
  }, [liquidAccounts, debtAccounts, paymentAccountId, loanAccountId])

  if (loading) return <section className="finance-insights"><div className="loading-state"><span className="loader" /> Loading insights…</div></section>

  return <section className="finance-insights finance-section">
    <div className="finance-section-heading"><div><span className="eyebrow"><TrendingUp size={13} /> TRENDS & FORECAST</span><h2>Financial insights</h2></div><span>Scheduled cash flows · 90 days</span></div>
    {error && <p className="insight-error" role="alert">{error}</p>}

    <div className="insight-grid">
      <article className="insight-card insight-chart-card">
        <div className="insight-card-heading"><div><strong>Monthly cash flow</strong><small>Income and expenses · transfers excluded</small></div></div>
        <div className="insight-month-chart">
          {chartMonths.map((entry) => {
            const max = Math.max(1, ...chartMonths.flatMap((item) => [item.incomeCents, item.expenseCents]))
            const incomeHeight = Math.max(entry.incomeCents > 0 ? 3 : 0, Math.round(entry.incomeCents / max * 100))
            const expenseHeight = Math.max(entry.expenseCents > 0 ? 3 : 0, Math.round(entry.expenseCents / max * 100))
            return <div className="insight-month-column" key={entry.month}>
              <div className="insight-bars"><span className="income-bar" title={`Income ${formatMoney(entry.incomeCents)}`} style={{ height: `${incomeHeight}%` }} /><span className="expense-bar" title={`Expenses ${formatMoney(entry.expenseCents)}`} style={{ height: `${expenseHeight}%` }} /></div>
              <small>{monthLabel(entry.month)}</small>
              <span className={entry.netCents >= 0 ? 'finance-positive' : 'insight-negative'}>{formatMoney(entry.netCents)}</span>
            </div>
          })}
        </div>
        <div className="insight-chart-legend"><span><i className="income-dot" />Income</span><span><i className="expense-dot" />Expenses</span></div>
      </article>

      <article className="insight-card">
        <div className="insight-card-heading"><div><strong>Spending by category</strong><small>{new Intl.DateTimeFormat('en-US', { month: 'long' }).format(new Date(`${month}-01T12:00:00`))} expenses</small></div></div>
        {categorySpending.length ? <div className="insight-category-list">{categorySpending.slice(0, 6).map((category) => {
          const largest = categorySpending[0]?.amountCents ?? 1
          return <div className="insight-category-item" key={category.categoryId}><div><span>{category.name}</span><strong>{formatMoney(category.amountCents)}</strong></div><div className="insight-category-track"><span style={{ width: `${Math.max(2, category.amountCents / largest * 100)}%` }} /></div></div>
        })}</div> : <p className="insight-empty">Add categorized expenses to see this month's breakdown.</p>}
      </article>
    </div>

    <div className="insight-grid">
      <article className="insight-card insight-safe-card">
        <div className="insight-card-heading"><div><strong>Safe to spend</strong><small>Through your next scheduled paycheck</small></div></div>
        {safeToSpend && payday ? <>
          <strong className={`insight-safe-amount ${safeToSpend.dailyCents < 0 ? 'insight-negative' : ''}`}>{formatMoney(safeToSpend.dailyCents)}<small> per day</small></strong>
          <p>{formatMoney(safeToSpend.obligationsCents)} reserved before {new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(`${payday}T12:00:00`))} for bills, debt minimums, and planned savings.</p>
        </> : <p className="insight-empty">Add an active paycheck schedule to calculate a daily amount.</p>}
      </article>

      <article className="insight-card insight-forecast-card">
        <div className="insight-card-heading"><div><strong>30 / 60 / 90-day forecast</strong><small>Known scheduled activity, no interest assumptions</small></div></div>
        <div className="insight-forecast-values">{baseForecast.snapshots.map((snapshot) => <div key={snapshot.horizonDays}><span>{snapshot.horizonDays} days</span><strong>{formatMoney(snapshot.liquidCashCents)}</strong><small>cash · {formatMoney(snapshot.netWorthCents)} net worth</small></div>)}</div>
        {baseForecast.warnings.length > 0 && <div className="insight-warning-list">{baseForecast.warnings.map((warning) => <p key={warning.accountId}><AlertTriangle size={13} />{accounts.find((account) => account.id === warning.accountId)?.name ?? 'Account'} may be low on {new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(`${warning.date}T12:00:00`))}: {formatMoney(warning.balanceCents)}</p>)}</div>}
        {debtAccounts.some((account) => account.minimum_payment_cents > 0 && account.payment_due_day && !account.payment_account_id)
          && <p className="insight-empty">Set a payment account for each debt to include its minimum payment in cash forecasts.</p>}
      </article>
    </div>

    <article className="insight-card insight-alert-card">
      <div className="insight-card-heading"><div><strong>Spending alerts</strong><small>Threshold-based signals from available history</small></div><span>{alerts.length}</span></div>
      {alerts.length ? <div className="insight-alert-list">{alerts.map((alert) => <div key={alert.id}><span className={`insight-alert-badge ${alert.type}`}><AlertTriangle size={13} /></span><div><strong>{alert.title}</strong><p>{alert.detail}</p></div></div>)}</div> : <p className="insight-empty">No spending spikes, likely duplicate charges, or recurring price increases found.</p>}
    </article>

    <article className="insight-card insight-scenario-card">
      <div className="insight-card-heading"><div><strong>What-if scenarios</strong><small>Local simulation only; never changes accounts or transactions</small></div></div>
      <div className="insight-scenario-controls">
        <label>Monthly pay cut<input inputMode="decimal" value={payCut} onChange={(event) => setPayCut(event.target.value)} placeholder="0.00" /></label>
        <label>New car payment<input inputMode="decimal" value={carPayment} onChange={(event) => setCarPayment(event.target.value)} placeholder="0.00" /></label>
        <label>Extra loan payment<input inputMode="decimal" value={extraPayment} onChange={(event) => setExtraPayment(event.target.value)} placeholder="0.00" /></label>
        <label>Pay from<select value={paymentAccountId} onChange={(event) => setPaymentAccountId(event.target.value)}><option value="">Choose account</option>{liquidAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label>Extra payment to<select value={loanAccountId} onChange={(event) => setLoanAccountId(event.target.value)}><option value="">Choose debt</option>{debtAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
      </div>
      {!scenarioValid && <p className="insight-error">Use valid amounts with up to two decimal places.</p>}
      {scenarioForecast && <div className="insight-scenario-results"><span>90-day cash baseline <strong>{formatMoney(baseForecast.snapshots.at(-1)?.liquidCashCents ?? 0)}</strong></span><span>With scenario <strong>{formatMoney(scenarioForecast.snapshots.at(-1)?.liquidCashCents ?? 0)}</strong></span></div>}
    </article>
  </section>
}
