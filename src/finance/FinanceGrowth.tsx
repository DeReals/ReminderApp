import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { ArrowDownUp, PiggyBank, Plus, Trash2, TrendingUp } from 'lucide-react'
import { calculateAccountBalances, calculateNetWorth, formatMoney, parseMoneyInput } from './money'
import type { MoneyTransaction } from './money'
import {
  allocateSurplusCents,
  buildNetWorthTrend,
  calculateEmergencyFundMonths,
  calculateEssentialMonthlyAverage,
  evaluateSweepRules,
  findIdleCash,
} from './growth'
import type {
  GrowthAccount,
  GrowthTransaction,
  SweepRule,
} from './growth'

type Category = { id: string; name: string; kind: 'income' | 'expense'; parent_id: string | null; is_essential: boolean }
type GrowthSettings = {
  allocation_debt_percent: number
  allocation_emergency_percent: number
  allocation_investing_percent: number
  idle_cash_threshold_cents: number
}
type StoredSweepRule = SweepRule & { user_id: string }

const todayKey = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const monthLabel = (month: string) => new Intl.DateTimeFormat('en-US', { month: 'short' })
  .format(new Date(`${month}-01T12:00:00`))

export default function FinanceGrowth({ client, userId, accounts, categories, transactions, balances, onTransactionsChanged }: {
  client: SupabaseClient
  userId: string
  accounts: GrowthAccount[]
  categories: Category[]
  transactions: GrowthTransaction[]
  balances: Map<string, number>
  onTransactionsChanged: () => Promise<void>
}) {
  const [settings, setSettings] = useState<GrowthSettings>({
    allocation_debt_percent: 50,
    allocation_emergency_percent: 30,
    allocation_investing_percent: 20,
    idle_cash_threshold_cents: 100000,
  })
  const [sweepRules, setSweepRules] = useState<StoredSweepRule[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [workingRuleId, setWorkingRuleId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [debtPercent, setDebtPercent] = useState('50')
  const [emergencyPercent, setEmergencyPercent] = useState('30')
  const [investingPercent, setInvestingPercent] = useState('20')
  const [idleThreshold, setIdleThreshold] = useState('1000.00')
  const [ruleName, setRuleName] = useState('')
  const [ruleSourceId, setRuleSourceId] = useState('')
  const [ruleDestinationId, setRuleDestinationId] = useState('')
  const [ruleThreshold, setRuleThreshold] = useState('')
  const [ruleMode, setRuleMode] = useState<'excess' | 'fixed'>('excess')
  const [ruleAmount, setRuleAmount] = useState('')

  const liquidAccounts = useMemo(
    () => accounts.filter((account) => ['checking', 'savings', 'cash'].includes(account.kind)),
    [accounts],
  )
  const month = todayKey().slice(0, 7)
  const essentialCategoryIds = useMemo(() => {
    const essentialParents = new Set(categories
      .filter((category) => category.kind === 'expense' && category.is_essential && !category.parent_id)
      .map((category) => category.id))
    return categories
      .filter((category) => category.kind === 'expense'
        && (category.is_essential || (category.parent_id !== null && essentialParents.has(category.parent_id))))
      .map((category) => category.id)
  }, [categories])
  const essentialAverage = useMemo(
    () => calculateEssentialMonthlyAverage(transactions, essentialCategoryIds, month),
    [transactions, essentialCategoryIds, month],
  )
  const savingsCents = Math.max(0, calculateNetWorth(accounts
    .filter((account) => account.kind === 'savings')
    .map((account) => balances.get(account.id) ?? 0)))
  const emergencyMonthsTenths = calculateEmergencyFundMonths(savingsCents, essentialAverage.averageMonthlyCents)
  const netWorthTrend = useMemo(
    () => buildNetWorthTrend(accounts, transactions, todayKey(), 6),
    [accounts, transactions],
  )
  const thresholdCents = idleThreshold.trim() ? parseMoneyInput(idleThreshold) : null
  const validThreshold = thresholdCents !== null
  const idleAccounts = useMemo(
    () => validThreshold ? findIdleCash(accounts, balances, thresholdCents) : [],
    [accounts, balances, thresholdCents, validThreshold],
  )
  const surplusCents = calculateNetWorth(idleAccounts.map((account) => account.idleCents))
  const percentageValues = [debtPercent, emergencyPercent, investingPercent].map((value) =>
    value.trim() ? Number(value) : Number.NaN)
  const percentagesValid = percentageValues.every((value) => Number.isInteger(value) && value >= 0 && value <= 100)
    && percentageValues.reduce((total, value) => total + value, 0) === 100
  const allocation = percentagesValid
    ? allocateSurplusCents(surplusCents, {
      debt: percentageValues[0]!,
      emergency: percentageValues[1]!,
      investing: percentageValues[2]!,
    })
    : null
  const sweepSuggestions = useMemo(() => evaluateSweepRules(sweepRules, balances), [sweepRules, balances])
  const accountById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts])

  useEffect(() => {
    let active = true
    async function load() {
      setLoading(true)
      const [settingsResult, rulesResult] = await Promise.all([
        client.from('finance_growth_settings').select('*').eq('user_id', userId).maybeSingle(),
        client.from('finance_sweep_rules').select('*').eq('user_id', userId).order('created_at'),
      ])
      if (!active) return
      const failed = settingsResult.error ?? rulesResult.error
      if (failed) {
        setError(`Could not load growth settings: ${failed.message}`)
      } else {
        if (settingsResult.data) {
          const saved = settingsResult.data as GrowthSettings
          setSettings(saved)
          setDebtPercent(String(saved.allocation_debt_percent))
          setEmergencyPercent(String(saved.allocation_emergency_percent))
          setInvestingPercent(String(saved.allocation_investing_percent))
          setIdleThreshold((saved.idle_cash_threshold_cents / 100).toFixed(2))
        }
        setSweepRules(rulesResult.data as StoredSweepRule[])
      }
      setLoading(false)
    }
    void load()
    return () => { active = false }
  }, [client, userId])

  useEffect(() => {
    if (!liquidAccounts.some((account) => account.id === ruleSourceId)) {
      setRuleSourceId(liquidAccounts[0]?.id ?? '')
    }
    if (!accounts.some((account) => account.id === ruleDestinationId)
      || ruleDestinationId === ruleSourceId) {
      setRuleDestinationId(accounts.find((account) => account.id !== ruleSourceId)?.id ?? '')
    }
  }, [liquidAccounts, accounts, ruleSourceId, ruleDestinationId])

  async function saveSettings(event: FormEvent) {
    event.preventDefault()
    const idleCashThresholdCents = parseMoneyInput(idleThreshold)
    if (!percentagesValid) {
      setError('Allocation percentages must be whole numbers that add up to 100%.')
      return
    }
    if (idleCashThresholdCents === null) {
      setError('Enter an idle-cash threshold with up to two decimal places.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    const nextSettings: GrowthSettings = {
      allocation_debt_percent: percentageValues[0]!,
      allocation_emergency_percent: percentageValues[1]!,
      allocation_investing_percent: percentageValues[2]!,
      idle_cash_threshold_cents: idleCashThresholdCents,
    }
    const { error: saveError } = await client.from('finance_growth_settings').upsert({
      user_id: userId,
      allocation_debt_percent: nextSettings.allocation_debt_percent,
      allocation_emergency_percent: nextSettings.allocation_emergency_percent,
      allocation_investing_percent: nextSettings.allocation_investing_percent,
      idle_cash_threshold_cents: idleCashThresholdCents,
    }, { onConflict: 'user_id' })
    setSaving(false)
    if (saveError) setError(`Could not save allocation settings: ${saveError.message}`)
    else {
      setSettings(nextSettings)
      setNotice('Growth settings saved.')
    }
  }

  async function saveSweepRule(event: FormEvent) {
    event.preventDefault()
    const threshold = parseMoneyInput(ruleThreshold)
    const amount = ruleMode === 'fixed' ? parseMoneyInput(ruleAmount) : null
    if (!ruleName.trim() || !ruleSourceId || !ruleDestinationId || ruleSourceId === ruleDestinationId
      || threshold === null || (ruleMode === 'fixed' && (amount === null || amount <= 0))) {
      setError('Enter a rule name, valid source and destination, non-negative trigger balance, and a valid fixed amount when needed.')
      return
    }
    setSaving(true)
    setError('')
    setNotice('')
    const { data, error: saveError } = await client.from('finance_sweep_rules').insert({
      user_id: userId,
      name: ruleName.trim(),
      source_account_id: ruleSourceId,
      destination_account_id: ruleDestinationId,
      threshold_balance_cents: threshold,
      sweep_mode: ruleMode,
      fixed_amount_cents: ruleMode === 'fixed' ? amount : null,
    }).select('*').single()
    setSaving(false)
    if (saveError) {
      setError(`Could not save sweep rule: ${saveError.message}`)
      return
    }
    setSweepRules((current) => [...current, data as StoredSweepRule])
    setRuleName('')
    setRuleThreshold('')
    setRuleAmount('')
    setNotice('Sweep rule saved. Suggested transfers require your confirmation.')
  }

  async function toggleSweepRule(rule: StoredSweepRule) {
    const { error: updateError } = await client.from('finance_sweep_rules')
      .update({ active: !rule.active }).eq('id', rule.id).eq('user_id', userId)
    if (updateError) setError(`Could not update sweep rule: ${updateError.message}`)
    else setSweepRules((current) => current.map((entry) => entry.id === rule.id ? { ...entry, active: !entry.active } : entry))
  }

  async function deleteSweepRule(rule: StoredSweepRule) {
    if (!window.confirm(`Delete the "${rule.name}" sweep rule?`)) return
    const { error: deleteError } = await client.from('finance_sweep_rules').delete().eq('id', rule.id).eq('user_id', userId)
    if (deleteError) setError(`Could not delete sweep rule: ${deleteError.message}`)
    else setSweepRules((current) => current.filter((entry) => entry.id !== rule.id))
  }

  async function recordSweep(suggestion: (typeof sweepSuggestions)[number]) {
    const source = accountById.get(suggestion.sourceAccountId)
    const destination = accountById.get(suggestion.destinationAccountId)
    if (!source || !destination) return
    setWorkingRuleId(suggestion.ruleId)
    setError('')
    setNotice('')
    const latestTransactions: MoneyTransaction[] = []
    for (let offset = 0; ; offset += 1000) {
      const page = await client.from('finance_transactions')
        .select('kind,account_id,transfer_account_id,amount_cents,transaction_date')
        .order('transaction_date', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + 999)
      if (page.error) {
        setWorkingRuleId('')
        setError(`Could not verify current balances before recording the sweep: ${page.error.message}`)
        return
      }
      latestTransactions.push(...page.data as MoneyTransaction[])
      if (page.data.length < 1000) break
    }
    const latestBalances = calculateAccountBalances(accounts, latestTransactions)
    const latestSuggestion = evaluateSweepRules(sweepRules, latestBalances)
      .find((entry) => entry.ruleId === suggestion.ruleId)
    if (!latestSuggestion || latestSuggestion.amountCents !== suggestion.amountCents) {
      setWorkingRuleId('')
      setError('Balances changed since this suggestion was calculated. Review the refreshed sweep amount before recording it.')
      await onTransactionsChanged()
      return
    }
    if (!window.confirm(
      `Record a ${formatMoney(latestSuggestion.amountCents)} transfer from ${source.name} to ${destination.name}?`,
    )) {
      setWorkingRuleId('')
      return
    }
    const { error: insertError } = await client.from('finance_transactions').insert({
      user_id: userId,
      kind: 'transfer',
      amount_cents: latestSuggestion.amountCents,
      transaction_date: todayKey(),
      account_id: latestSuggestion.sourceAccountId,
      transfer_account_id: latestSuggestion.destinationAccountId,
      category_id: null,
      notes: `Sweep: ${suggestion.ruleName}`,
      tags: ['sweep'],
      split_lines: [],
    })
    setWorkingRuleId('')
    if (insertError) setError(`Could not record sweep transfer: ${insertError.message}`)
    else {
      setNotice(`Recorded ${formatMoney(latestSuggestion.amountCents)} transfer from ${source.name} to ${destination.name}.`)
      await onTransactionsChanged()
    }
  }

  if (loading) return <section className="finance-section"><div className="loading-state"><span className="loader" /> Loading growth tools…</div></section>

  const largestTrendValue = Math.max(1, ...netWorthTrend.flatMap((entry) => [entry.assetsCents, entry.liabilitiesCents]))
  const settingsAreDirty = Number(debtPercent) !== settings.allocation_debt_percent
    || Number(emergencyPercent) !== settings.allocation_emergency_percent
    || Number(investingPercent) !== settings.allocation_investing_percent
    || thresholdCents !== settings.idle_cash_threshold_cents

  return <section className="finance-growth finance-section">
    <div className="finance-section-heading"><div><span className="eyebrow"><TrendingUp size={13} /> BUILD LONG-TERM MOMENTUM</span><h2>Financial growth</h2></div><span>Recommendations only · review before acting</span></div>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {notice && <p className="finance-success-note" role="status">{notice}</p>}

    <div className="growth-grid">
      <article className="growth-card">
        <div className="growth-card-heading"><div><strong>Emergency fund</strong><small>Based on savings balances and essential spending</small></div><PiggyBank size={17} /></div>
        <strong className="growth-emergency-value">{emergencyMonthsTenths === null
          ? '—'
          : `${Math.floor(emergencyMonthsTenths / 10)}.${emergencyMonthsTenths % 10} months`}</strong>
        <div className="growth-fund-details"><span>Savings balances <strong>{formatMoney(savingsCents)}</strong></span><span>Essential monthly average <strong>{formatMoney(essentialAverage.averageMonthlyCents)}</strong></span></div>
        <p>{essentialAverage.historyMonths
          ? `Average uses ${essentialAverage.historyMonths} of the last 3 months with expense history. Mark expense categories as essential in Categories.`
          : 'Mark expense categories as essential and add transactions from the last three months to calculate coverage.'}</p>
      </article>

      <article className="growth-card growth-networth-card">
        <div className="growth-card-heading"><div><strong>Net worth trend</strong><small>Assets and liabilities by month</small></div><span>6 months</span></div>
        <div className="growth-chart">
          {netWorthTrend.map((entry) => <div className="growth-chart-column" key={entry.month}>
            <div className="growth-chart-bars">
              <span className="growth-assets-bar" title={`Assets ${formatMoney(entry.assetsCents)}`} style={{ height: `${Math.max(entry.assetsCents ? 3 : 0, entry.assetsCents / largestTrendValue * 100)}%` }} />
              <span className="growth-liabilities-bar" title={`Liabilities ${formatMoney(entry.liabilitiesCents)}`} style={{ height: `${Math.max(entry.liabilitiesCents ? 3 : 0, entry.liabilitiesCents / largestTrendValue * 100)}%` }} />
            </div>
            <small>{monthLabel(entry.month)}</small>
            <span className={entry.netWorthCents < 0 ? 'insight-negative' : ''}>{formatMoney(entry.netWorthCents)}</span>
          </div>)}
        </div>
        <div className="insight-chart-legend"><span><i className="growth-assets-dot" />Assets {formatMoney(netWorthTrend.at(-1)?.assetsCents ?? 0)}</span><span><i className="growth-liabilities-dot" />Liabilities {formatMoney(netWorthTrend.at(-1)?.liabilitiesCents ?? 0)}</span></div>
      </article>
    </div>

    <div className="growth-grid">
      <article className="growth-card">
        <div className="growth-card-heading"><div><strong>Surplus allocation</strong><small>Suggested split of cash above the idle threshold</small></div></div>
        <form className="growth-allocation-form" onSubmit={(event) => void saveSettings(event)}>
          <label>Debt <input type="number" min="0" max="100" step="1" value={debtPercent} onChange={(event) => setDebtPercent(event.target.value)} />%</label>
          <label>Emergency fund <input type="number" min="0" max="100" step="1" value={emergencyPercent} onChange={(event) => setEmergencyPercent(event.target.value)} />%</label>
          <label>Investing <input type="number" min="0" max="100" step="1" value={investingPercent} onChange={(event) => setInvestingPercent(event.target.value)} />%</label>
          <label className="growth-threshold-field">Idle threshold per liquid account <input inputMode="decimal" value={idleThreshold} onChange={(event) => setIdleThreshold(event.target.value)} /></label>
          {!percentagesValid && <p className="finance-search-error">Percentages must be whole numbers that add up to 100.</p>}
          {!validThreshold && <p className="finance-search-error">Enter an idle threshold with up to two decimals.</p>}
          <div className="growth-allocation-results">
            <span>Current suggested surplus <strong>{formatMoney(surplusCents)}</strong></span>
            {allocation && <div><span>Debt <strong>{formatMoney(allocation.debtCents)}</strong></span><span>Emergency <strong>{formatMoney(allocation.emergencyCents)}</strong></span><span>Investing <strong>{formatMoney(allocation.investingCents)}</strong></span></div>}
          </div>
          <button className="button button-secondary" disabled={saving || !percentagesValid || !validThreshold}>{saving ? 'Saving…' : settingsAreDirty ? 'Save allocation settings' : 'Save settings'}</button>
        </form>
        <div className="growth-idle-flags">
          <strong>Idle cash flags</strong>
          {idleAccounts.length ? idleAccounts.map((entry) => <p key={entry.accountId}>{entry.name} has {formatMoney(entry.idleCents)} above the {formatMoney(thresholdCents ?? 0)} threshold.</p>) : <p>No liquid account is above its threshold.</p>}
        </div>
      </article>

      <article className="growth-card growth-sweep-card">
        <div className="growth-card-heading"><div><strong>Balance sweep rules</strong><small>Rules suggest transfers; they never run automatically</small></div><ArrowDownUp size={16} /></div>
        <form className="growth-sweep-form" onSubmit={(event) => void saveSweepRule(event)}>
          <label>Rule name<input value={ruleName} onChange={(event) => setRuleName(event.target.value)} maxLength={80} placeholder="Move extra checking to savings" required /></label>
          <div className="growth-sweep-row">
            <label>When source exceeds<input inputMode="decimal" value={ruleThreshold} onChange={(event) => setRuleThreshold(event.target.value)} placeholder="0.00" required /></label>
            <label>Sweep amount<select value={ruleMode} onChange={(event) => setRuleMode(event.target.value as 'excess' | 'fixed')}><option value="excess">All excess</option><option value="fixed">Fixed amount</option></select></label>
            {ruleMode === 'fixed' && <label>Fixed amount<input inputMode="decimal" value={ruleAmount} onChange={(event) => setRuleAmount(event.target.value)} placeholder="0.00" required /></label>}
          </div>
          <div className="growth-sweep-row">
            <label>From<select value={ruleSourceId} onChange={(event) => setRuleSourceId(event.target.value)} required><option value="">Choose liquid account</option>{liquidAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
            <label>To<select value={ruleDestinationId} onChange={(event) => setRuleDestinationId(event.target.value)} required><option value="">Choose destination</option>{accounts.filter((account) => account.id !== ruleSourceId).map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
          </div>
          <button className="button button-secondary" disabled={saving || !liquidAccounts.length || accounts.length < 2}><Plus size={14} /> Add sweep rule</button>
        </form>
        {sweepRules.length > 0 && <div className="growth-rule-list">{sweepRules.map((rule) => {
          const suggestion = sweepSuggestions.find((entry) => entry.ruleId === rule.id)
          return <div className={`growth-rule ${!rule.active ? 'inactive' : ''}`} key={rule.id}>
            <div><strong>{rule.name}</strong><small>{accountById.get(rule.source_account_id)?.name ?? 'Unknown'} → {accountById.get(rule.destination_account_id)?.name ?? 'Unknown'} · Keep {formatMoney(rule.threshold_balance_cents)} in source</small>
              <span>{rule.sweep_mode === 'excess' ? 'Sweep excess' : `Sweep up to ${formatMoney(rule.fixed_amount_cents ?? 0)}`}</span>
            </div>
            <div className="growth-rule-actions">
              {suggestion && <button className="button button-primary" disabled={Boolean(workingRuleId)} onClick={() => void recordSweep(suggestion)}>{workingRuleId === rule.id ? 'Recording…' : `Transfer ${formatMoney(suggestion.amountCents)}`}</button>}
              <button className="icon-button" aria-label={`${rule.active ? 'Pause' : 'Resume'} ${rule.name}`} onClick={() => void toggleSweepRule(rule)} disabled={Boolean(workingRuleId)}>{rule.active ? 'Pause' : 'Resume'}</button>
              <button className="icon-button" aria-label={`Delete ${rule.name}`} onClick={() => void deleteSweepRule(rule)} disabled={Boolean(workingRuleId)}><Trash2 size={13} /></button>
            </div>
          </div>
        })}</div>}
        {sweepRules.length === 0 && <p className="growth-empty">Create a threshold rule to see suggested transfers when balances exceed your chosen floor.</p>}
      </article>
    </div>
  </section>
}
