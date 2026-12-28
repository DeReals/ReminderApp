import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Bell, CalendarDays, Check, ChevronDown, Pencil, Plus, Target, Trash2, X } from 'lucide-react'
import {
  advanceRecurringDate,
  calculateBudgetSpent,
  calculateSavingsGoalProgress,
  formatMoney,
  getBudgetCycle,
  parseMoneyInput,
  type BudgetCycle,
  type BudgetTransaction,
  type RecurrenceCadence,
} from './money'
import type { MoneyAccount } from './money'

type Account = MoneyAccount & { name: string }
type Category = { id: string; name: string; kind: 'income' | 'expense'; parent_id: string | null }
type Budget = {
  id: string
  category_id: string
  amount_cents: number
  cycle_type: BudgetCycle
  custom_cycle_start: string | null
  custom_cycle_days: number | null
  alert_percent: number
}
type Recurring = {
  id: string
  name: string
  kind: 'income' | 'expense'
  amount_cents: number
  cadence: RecurrenceCadence
  next_due_date: string
  day_of_month: number | null
  account_id: string
  category_id: string
  active: boolean
}
type SavingsGoal = {
  id: string
  name: string
  target_cents: number
  deadline: string | null
  monthly_auto_cents: number
  next_auto_date: string | null
  auto_day_of_month: number | null
}
type Contribution = { id: string; goal_id: string; amount_cents: number; contribution_date: string; source: 'manual' | 'automatic' }
type BudgetDraft = {
  category_id: string
  amount: string
  cycle_type: BudgetCycle
  custom_cycle_start: string
  custom_cycle_days: string
  alert_percent: string
}

const currentDateKey = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)
}

function dateLabel(date: string) {
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    .format(new Date(`${date}T12:00:00`))
}

export default function PlanningPanel({ client, userId, accounts, categories, transactions, onTransactionsChanged }: {
  client: SupabaseClient
  userId: string
  accounts: Account[]
  categories: Category[]
  transactions: BudgetTransaction[]
  onTransactionsChanged: () => Promise<void>
}) {
  const [budgets, setBudgets] = useState<Budget[]>([])
  const [recurring, setRecurring] = useState<Recurring[]>([])
  const [goals, setGoals] = useState<SavingsGoal[]>([])
  const [contributions, setContributions] = useState<Contribution[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [budgetDraft, setBudgetDraft] = useState<BudgetDraft | null>(null)
  const [editingBudget, setEditingBudget] = useState<Budget | null>(null)
  const [recurringDialogOpen, setRecurringDialogOpen] = useState(false)
  const [recurringKind, setRecurringKind] = useState<'income' | 'expense'>('expense')
  const [goalDialogOpen, setGoalDialogOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busyRecurring, setBusyRecurring] = useState('')
  const [contributionAmounts, setContributionAmounts] = useState<Record<string, string>>({})

  const categoryById = useMemo(() => new Map(categories.map((category) => [category.id, category])), [categories])
  const contributionsByGoal = useMemo(() => {
    const grouped = new Map<string, number[]>()
    for (const contribution of contributions) {
      const current = grouped.get(contribution.goal_id) ?? []
      current.push(contribution.amount_cents)
      grouped.set(contribution.goal_id, current)
    }
    return grouped
  }, [contributions])

  async function loadPlanning() {
    setLoading(true)
    setError('')
    const [budgetResult, recurringResult, goalResult, contributionResult] = await Promise.all([
      client.from('finance_budgets').select('*').order('created_at'),
      client.from('finance_recurring').select('*').order('next_due_date'),
      client.from('finance_savings_goals').select('*').order('created_at'),
      client.from('finance_goal_contributions').select('*').order('contribution_date', { ascending: false }),
    ])
    const failed = budgetResult.error ?? recurringResult.error ?? goalResult.error ?? contributionResult.error
    if (failed) {
      setError(`Could not load planning data: ${failed.message}`)
      setLoading(false)
      return
    }
    const loadedGoals = goalResult.data as SavingsGoal[]
    const today = currentDateKey()
    let automaticEntries: {
      user_id: string
      goal_id: string
      amount_cents: number
      contribution_date: string
      source: 'automatic'
      idempotency_key: string
    }[] = []
    const goalDates: { id: string; nextDate: string }[] = []
    for (const goal of loadedGoals) {
      if (!goal.monthly_auto_cents || !goal.next_auto_date || !goal.auto_day_of_month || goal.next_auto_date > today) continue
      let dueDate = goal.next_auto_date
      let occurrences = 0
      while (dueDate <= today && occurrences < 120) {
        automaticEntries.push({
          user_id: userId,
          goal_id: goal.id,
          amount_cents: goal.monthly_auto_cents,
          contribution_date: dueDate,
          source: 'automatic',
          idempotency_key: `auto:${goal.id}:${dueDate}`,
        })
        dueDate = advanceRecurringDate(dueDate, 'monthly', goal.auto_day_of_month)
        occurrences += 1
      }
      if (dueDate <= today) {
        setError(`Automatic contributions for "${goal.name}" have over 120 missed months. Update its schedule before continuing.`)
        setLoading(false)
        return
      }
      goalDates.push({ id: goal.id, nextDate: dueDate })
    }
    if (automaticEntries.length) {
      const { error: contributionError } = await client.from('finance_goal_contributions')
        .upsert(automaticEntries, { onConflict: 'idempotency_key', ignoreDuplicates: true })
      if (contributionError) {
        setError(`Could not record scheduled savings contributions: ${contributionError.message}`)
        setLoading(false)
        return
      }
      for (const goalDate of goalDates) {
        const { error: scheduleError } = await client.from('finance_savings_goals')
          .update({ next_auto_date: goalDate.nextDate })
          .eq('id', goalDate.id)
        if (scheduleError) {
          setError(`Contributions were recorded, but a savings schedule could not be advanced: ${scheduleError.message}`)
          setLoading(false)
          return
        }
      }
    }
    setBudgets(budgetResult.data as Budget[])
    setRecurring(recurringResult.data as Recurring[])
    setGoals(loadedGoals.map((goal) => ({
      ...goal,
      next_auto_date: goalDates.find((entry) => entry.id === goal.id)?.nextDate ?? goal.next_auto_date,
    })))
    if (automaticEntries.length) {
      const { data, error: updatedContributionsError } = await client.from('finance_goal_contributions')
        .select('*').order('contribution_date', { ascending: false })
      if (updatedContributionsError) setError(`Scheduled savings were recorded, but the updated goals could not be loaded: ${updatedContributionsError.message}`)
      else setContributions(data as Contribution[])
    } else setContributions(contributionResult.data as Contribution[])
    setLoading(false)
  }

  useEffect(() => {
    void loadPlanning()
  }, [client, userId])

  function openBudget(budget?: Budget) {
    setEditingBudget(budget ?? null)
    setBudgetDraft(budget ? {
      category_id: budget.category_id,
      amount: (budget.amount_cents / 100).toFixed(2),
      cycle_type: budget.cycle_type,
      custom_cycle_start: budget.custom_cycle_start ?? currentDateKey(),
      custom_cycle_days: String(budget.custom_cycle_days ?? 30),
      alert_percent: String(budget.alert_percent),
    } : {
      category_id: '',
      amount: '',
      cycle_type: 'monthly',
      custom_cycle_start: currentDateKey(),
      custom_cycle_days: '30',
      alert_percent: '80',
    })
  }

  async function saveBudget(event: FormEvent) {
    event.preventDefault()
    if (!budgetDraft) return
    const amountCents = parseMoneyInput(budgetDraft.amount)
    const cycleDays = Number(budgetDraft.custom_cycle_days)
    const alertPercent = Number(budgetDraft.alert_percent)
    if (!amountCents || amountCents <= 0) {
      setError('Enter a positive budget amount with up to two decimal places.')
      return
    }
    if (budgetDraft.cycle_type === 'custom' && (!Number.isInteger(cycleDays) || cycleDays < 1 || cycleDays > 3650)) {
      setError('Custom budget cycles must be between 1 and 3650 days.')
      return
    }
    if (!Number.isInteger(alertPercent) || alertPercent < 1 || alertPercent > 100) {
      setError('Alert percentage must be from 1 to 100.')
      return
    }
    const existing = editingBudget ?? budgets.find((budget) =>
      budget.category_id === budgetDraft.category_id
      && budget.cycle_type === budgetDraft.cycle_type
      && (budgetDraft.cycle_type === 'monthly' || budget.custom_cycle_start === budgetDraft.custom_cycle_start))
    const payload = {
      user_id: userId,
      category_id: budgetDraft.category_id,
      amount_cents: amountCents,
      cycle_type: budgetDraft.cycle_type,
      custom_cycle_start: budgetDraft.cycle_type === 'custom' ? budgetDraft.custom_cycle_start : null,
      custom_cycle_days: budgetDraft.cycle_type === 'custom' ? cycleDays : null,
      alert_percent: alertPercent,
    }
    setSaving(true)
    const { error: saveError } = existing
      ? await client.from('finance_budgets').update(payload).eq('id', existing.id)
      : await client.from('finance_budgets').insert(payload)
    setSaving(false)
    if (saveError) {
      setError(`Could not save budget: ${saveError.message}`)
      return
    }
    setBudgetDraft(null)
    setEditingBudget(null)
    await loadPlanning()
  }

  async function deleteBudget(budget: Budget) {
    const { error: deleteError } = await client.from('finance_budgets').delete().eq('id', budget.id)
    if (deleteError) setError(`Could not remove budget: ${deleteError.message}`)
    else await loadPlanning()
  }

  async function saveRecurring(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const amountCents = parseMoneyInput(String(form.get('amount') ?? ''))
    const kind = String(form.get('kind')) as 'income' | 'expense'
    const cadence = String(form.get('cadence')) as RecurrenceCadence
    const dueDate = String(form.get('next_due_date') ?? '')
    const categoryId = String(form.get('category_id') ?? '')
    const accountId = String(form.get('account_id') ?? '')
    const name = String(form.get('name') ?? '').trim()
    if (!amountCents || !dueDate || !categoryId || !accountId || !name) {
      setError('Complete the recurring item details with a positive amount.')
      return
    }
    setSaving(true)
    const { error: saveError } = await client.from('finance_recurring').insert({
      user_id: userId,
      name,
      kind,
      amount_cents: amountCents,
      cadence,
      next_due_date: dueDate,
      day_of_month: cadence === 'monthly' ? Number(dueDate.slice(8)) : null,
      account_id: accountId,
      category_id: categoryId,
    })
    setSaving(false)
    if (saveError) {
      setError(`Could not save recurring item: ${saveError.message}`)
      return
    }
    setRecurringDialogOpen(false)
    await loadPlanning()
  }

  async function processRecurring(item: Recurring) {
    setBusyRecurring(item.id)
    setError('')
    const { error: insertError } = await client.from('finance_transactions').insert({
      user_id: userId,
      kind: item.kind,
      amount_cents: item.amount_cents,
      transaction_date: currentDateKey(),
      account_id: item.account_id,
      category_id: item.category_id,
      notes: item.name,
      tags: [],
      split_lines: [],
      recurring_template_id: item.id,
      recurring_occurrence_date: item.next_due_date,
    })
    if (insertError && insertError.code !== '23505') {
      setError(`Could not record recurring transaction: ${insertError.message}`)
      setBusyRecurring('')
      return
    }
    const nextDueDate = advanceRecurringDate(item.next_due_date, item.cadence, item.day_of_month)
    const { data: advanced, error: advanceError } = await client.from('finance_recurring')
      .update({ next_due_date: nextDueDate })
      .eq('id', item.id)
      .eq('next_due_date', item.next_due_date)
      .select('id')
      .maybeSingle()
    setBusyRecurring('')
    const warning = advanceError
      ? `Transaction recorded, but the next due date could not be updated: ${advanceError.message}`
      : !advanced ? 'This recurring item was processed in another session. Its schedule was left unchanged.' : ''
    if (!insertError || insertError.code === '23505') await onTransactionsChanged()
    await loadPlanning()
    if (warning) setError(warning)
  }

  async function toggleRecurring(item: Recurring) {
    const { error: updateError } = await client.from('finance_recurring')
      .update({ active: !item.active })
      .eq('id', item.id)
    if (updateError) setError(`Could not update recurring item: ${updateError.message}`)
    else await loadPlanning()
  }

  async function saveGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const targetCents = parseMoneyInput(String(form.get('target_cents') ?? ''))
    const automaticRaw = String(form.get('monthly_auto_cents') ?? '').trim()
    const automatic = automaticRaw ? parseMoneyInput(automaticRaw) : 0
    const name = String(form.get('name') ?? '').trim()
    const deadline = String(form.get('deadline') ?? '') || null
    const firstAutoDate = String(form.get('next_auto_date') ?? '') || null
    if (!name || !targetCents || targetCents <= 0) {
      setError('Enter a goal name and a positive target amount.')
      return
    }
    if (automatic === null) {
      setError('Enter an automatic contribution with up to two decimal places.')
      return
    }
    if (automatic > 0 && !firstAutoDate) {
      setError('Choose the first date for automatic contributions.')
      return
    }
    setSaving(true)
    const { error: saveError } = await client.from('finance_savings_goals').insert({
      user_id: userId,
      name,
      target_cents: targetCents,
      deadline,
      monthly_auto_cents: automatic,
      next_auto_date: automatic ? firstAutoDate : null,
      auto_day_of_month: automatic && firstAutoDate ? Number(firstAutoDate.slice(8)) : null,
    })
    setSaving(false)
    if (saveError) {
      setError(`Could not create savings goal: ${saveError.message}`)
      return
    }
    setGoalDialogOpen(false)
    await loadPlanning()
  }

  async function addManualContribution(event: FormEvent<HTMLFormElement>, goal: SavingsGoal) {
    event.preventDefault()
    const amountCents = parseMoneyInput(contributionAmounts[goal.id] ?? '')
    if (!amountCents || amountCents <= 0) {
      setError('Enter a positive contribution amount.')
      return
    }
    setError('')
    const { error: contributionError } = await client.from('finance_goal_contributions').insert({
      user_id: userId,
      goal_id: goal.id,
      amount_cents: amountCents,
      contribution_date: currentDateKey(),
      source: 'manual',
      idempotency_key: `manual:${crypto.randomUUID()}`,
    })
    if (contributionError) setError(`Could not add contribution: ${contributionError.message}`)
    else {
      setContributionAmounts((current) => ({ ...current, [goal.id]: '' }))
      await loadPlanning()
    }
  }

  async function deleteGoal(goal: SavingsGoal) {
    if (!window.confirm(`Delete "${goal.name}" and its contribution history?`)) return
    const { error: deleteError } = await client.from('finance_savings_goals').delete().eq('id', goal.id)
    if (deleteError) setError(`Could not delete savings goal: ${deleteError.message}`)
    else await loadPlanning()
  }

  const activeRecurring = recurring.filter((item) => item.active).sort((a, b) => a.next_due_date.localeCompare(b.next_due_date))
  const expenseCategories = categories.filter((category) => category.kind === 'expense')
  const today = currentDateKey()

  return (
    <section className="planning-panel">
      <div className="planning-heading">
        <div><span className="eyebrow"><CalendarDays size={14} /> PLAN AHEAD</span><h2>Budgets, bills & goals</h2></div>
        <div className="planning-actions">
          <button className="button button-secondary" onClick={() => openBudget()}><Plus size={15} /> Budget</button>
          <button className="button button-secondary" onClick={() => setRecurringDialogOpen(true)} disabled={!accounts.length}><Plus size={15} /> Recurring</button>
          <button className="button button-primary" onClick={() => setGoalDialogOpen(true)}><Plus size={15} /> Savings goal</button>
        </div>
      </div>
      {error && <div className="error-banner" role="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss error"><X size={15} /></button></div>}

      <div className="planning-grid">
        <article className="planning-card">
          <div className="planning-card-heading"><div><span className="eyebrow">SPENDING LIMITS</span><h3>Category budgets</h3></div><button className="icon-button" aria-label="Add budget" onClick={() => openBudget()}><Plus size={15} /></button></div>
          {loading ? <div className="planning-loading">Loading budgets…</div> : budgets.length ? <div className="budget-list">
            {budgets.map((budget) => {
              const category = categoryById.get(budget.category_id)
              const cycle = getBudgetCycle(today, budget.cycle_type, budget.custom_cycle_start, budget.custom_cycle_days)
              const spent = calculateBudgetSpent(transactions, budget.category_id, cycle.startDate, cycle.endDate)
              const percentage = spent / budget.amount_cents * 100
              const alerted = percentage >= budget.alert_percent
              return <div className="budget-item" key={budget.id}>
                <div className="budget-item-top"><div><strong>{category?.name ?? 'Unknown category'}</strong><small>{budget.cycle_type === 'monthly' ? 'Monthly' : `${budget.custom_cycle_days}-day cycle`} · {dateLabel(cycle.startDate)}–{dateLabel(addDate(cycle.endDate, -1))}</small></div><div className="budget-item-actions"><button className="icon-button" aria-label="Edit budget" onClick={() => openBudget(budget)}><Pencil size={13} /></button><button className="icon-button" aria-label="Delete budget" onClick={() => void deleteBudget(budget)}><Trash2 size={13} /></button></div></div>
                <div className="budget-values"><strong>{formatMoney(spent)} <small>spent</small></strong><span>of {formatMoney(budget.amount_cents)}</span></div>
                <div className={`budget-progress ${percentage >= 100 ? 'over' : alerted ? 'alert' : ''}`} role="progressbar" aria-valuenow={Math.min(percentage, 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`${category?.name ?? 'Category'} budget progress`}><span style={{ width: `${Math.min(percentage, 100)}%` }} /></div>
                {alerted && <div className={`budget-alert ${percentage >= 100 ? 'over' : ''}`}><Bell size={12} />{percentage >= 100 ? `Over budget by ${formatMoney(spent - budget.amount_cents)}` : `You've used ${Math.floor(percentage)}% of this budget`}</div>}
              </div>
            })}
          </div> : <p className="planning-empty">Set a spending limit to keep a category on track.</p>}
        </article>

        <article className="planning-card">
          <div className="planning-card-heading"><div><span className="eyebrow">UPCOMING</span><h3>Paychecks & bills</h3></div><button className="icon-button" aria-label="Add recurring item" onClick={() => { setRecurringKind('expense'); setRecurringDialogOpen(true) }} disabled={!accounts.length}><Plus size={15} /></button></div>
          {loading ? <div className="planning-loading">Loading recurring items…</div> : activeRecurring.length ? <div className="recurring-list">
            {activeRecurring.map((item) => {
              const days = daysBetween(today, item.next_due_date)
              const dueLabel = days < 0 ? `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} overdue` : days === 0 ? 'Due today' : days <= 7 ? `Due in ${days} ${days === 1 ? 'day' : 'days'}` : `Due ${dateLabel(item.next_due_date)}`
              return <div className={`recurring-item ${days <= 7 ? 'due-soon' : ''} ${days < 0 ? 'is-overdue' : ''}`} key={item.id}>
                <div className="recurring-item-icon">{item.kind === 'income' ? <Check size={15} /> : <CalendarDays size={15} />}</div>
                <div className="recurring-item-main"><strong>{item.name}</strong><span>{item.kind === 'income' ? 'Paycheck' : categoryById.get(item.category_id)?.name ?? 'Bill'} · {item.cadence}</span><small>{dueLabel}</small></div>
                <div className="recurring-item-end"><strong>{formatMoney(item.amount_cents)}</strong><button className="recurring-mark-button" disabled={busyRecurring === item.id} onClick={() => void processRecurring(item)}>{busyRecurring === item.id ? 'Saving…' : item.kind === 'income' ? 'Received' : 'Paid'}</button><button className="planning-text-button" onClick={() => void toggleRecurring(item)}>Pause</button></div>
              </div>
            })}
          </div> : <p className="planning-empty">Add a repeating paycheck or bill to see its next due date here.</p>}
          {recurring.some((item) => !item.active) && <details className="inactive-recurring"><summary>Paused items <ChevronDown size={13} /></summary>{recurring.filter((item) => !item.active).map((item) => <div key={item.id}><span>{item.name} · {formatMoney(item.amount_cents)}</span><button className="planning-text-button" onClick={() => void toggleRecurring(item)}>Resume</button></div>)}</details>}
        </article>

        <article className="planning-card planning-goals-card">
          <div className="planning-card-heading"><div><span className="eyebrow"><Target size={13} /> BUILD SAVINGS</span><h3>Savings goals</h3></div><button className="icon-button" aria-label="Add savings goal" onClick={() => setGoalDialogOpen(true)}><Plus size={15} /></button></div>
          {loading ? <div className="planning-loading">Loading savings goals…</div> : goals.length ? <div className="goal-list">
            {goals.map((goal) => {
              const progress = calculateSavingsGoalProgress(goal.target_cents, contributionsByGoal.get(goal.id) ?? [])
              const isLate = goal.deadline && goal.deadline < today && progress.remainingCents > 0
              return <div className="goal-item" key={goal.id}>
                <div className="goal-item-header"><div><strong>{goal.name}</strong><small>{goal.deadline ? `${isLate ? 'Past deadline' : 'Target date'} · ${dateLabel(goal.deadline)}` : 'No deadline set'}</small></div><button className="icon-button" aria-label={`Delete ${goal.name}`} onClick={() => void deleteGoal(goal)}><Trash2 size={13} /></button></div>
                <div className="goal-progress-copy"><strong>{formatMoney(progress.savedCents)} <small>saved</small></strong><span>{formatMoney(goal.target_cents)} goal</span></div>
                <div className="goal-progress" role="progressbar" aria-valuenow={progress.percentage} aria-valuemin={0} aria-valuemax={100} aria-label={`${goal.name} savings progress`}><span style={{ width: `${progress.percentage}%` }} /></div>
                <div className="goal-subline">{progress.remainingCents ? `${formatMoney(progress.remainingCents)} to go` : 'Goal reached'}{goal.monthly_auto_cents > 0 && <span>Auto: {formatMoney(goal.monthly_auto_cents)}/mo</span>}</div>
                {goal.monthly_auto_cents > 0 && <div className="goal-auto-note">Scheduled contributions are recorded when you open Finances on or after {goal.next_auto_date ? dateLabel(goal.next_auto_date) : 'the next due date'}.</div>}
                <form className="goal-contribution-form" onSubmit={(event) => void addManualContribution(event, goal)}><input inputMode="decimal" aria-label={`Contribution amount for ${goal.name}`} placeholder="Contribution" value={contributionAmounts[goal.id] ?? ''} onChange={(event) => setContributionAmounts({ ...contributionAmounts, [goal.id]: event.target.value })} required /><button className="button button-secondary">Add contribution</button></form>
              </div>
            })}
          </div> : <p className="planning-empty">Create a savings target and record contributions as you make progress.</p>}
          {goals.length > 0 && <p className="goal-disclaimer">Goal contributions track your progress and don't change account balances.</p>}
        </article>
      </div>

      {budgetDraft && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) { setBudgetDraft(null); setEditingBudget(null) } }}>
        <form className="task-modal finance-modal" onSubmit={(event) => void saveBudget(event)}>
          <div className="modal-heading"><div><span className="eyebrow">SPENDING LIMIT</span><h2>{editingBudget ? 'Edit budget' : 'Create budget'}</h2></div><button type="button" className="icon-button" onClick={() => { setBudgetDraft(null); setEditingBudget(null) }} aria-label="Close"><X size={17} /></button></div>
          <label>Expense category<select value={budgetDraft.category_id} onChange={(event) => setBudgetDraft({ ...budgetDraft, category_id: event.target.value })} required><option value="">Choose category</option>{expenseCategories.map((category) => <option key={category.id} value={category.id}>{category.parent_id ? `↳ ${category.name}` : category.name}</option>)}</select></label>
          <label>Limit<input inputMode="decimal" value={budgetDraft.amount} onChange={(event) => setBudgetDraft({ ...budgetDraft, amount: event.target.value })} placeholder="0.00" required /></label>
          <label>Budget cycle<select value={budgetDraft.cycle_type} onChange={(event) => setBudgetDraft({ ...budgetDraft, cycle_type: event.target.value as BudgetCycle })}><option value="monthly">Monthly</option><option value="custom">Custom cycle</option></select></label>
          {budgetDraft.cycle_type === 'custom' && <div className="form-row"><label>Cycle anchor<input type="date" value={budgetDraft.custom_cycle_start} onChange={(event) => setBudgetDraft({ ...budgetDraft, custom_cycle_start: event.target.value })} required /></label><label>Cycle length (days)<input type="number" min="1" max="3650" value={budgetDraft.custom_cycle_days} onChange={(event) => setBudgetDraft({ ...budgetDraft, custom_cycle_days: event.target.value })} required /></label></div>}
          <label>Alert at (%)<input type="number" min="1" max="100" value={budgetDraft.alert_percent} onChange={(event) => setBudgetDraft({ ...budgetDraft, alert_percent: event.target.value })} required /></label>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => { setBudgetDraft(null); setEditingBudget(null) }} disabled={saving}>Cancel</button><button className="button button-primary" disabled={saving || expenseCategories.length === 0}>{saving ? 'Saving…' : 'Save budget'}</button></div>
        </form>
      </div>}
      {recurringDialogOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setRecurringDialogOpen(false) }}>
        <form className="task-modal finance-modal" onSubmit={(event) => void saveRecurring(event)}>
          <div className="modal-heading"><div><span className="eyebrow">REPEATING ACTIVITY</span><h2>Add paycheck or bill</h2></div><button type="button" className="icon-button" onClick={() => setRecurringDialogOpen(false)} aria-label="Close"><X size={17} /></button></div>
          <label>Name<input name="name" autoFocus maxLength={100} placeholder="Rent, paycheck…" required /></label>
          <div className="form-row"><label>Type<select name="kind" value={recurringKind} onChange={(event) => setRecurringKind(event.target.value as 'income' | 'expense')}><option value="expense">Bill</option><option value="income">Paycheck</option></select></label><label>Amount<input name="amount" inputMode="decimal" placeholder="0.00" required /></label></div>
          <label>Frequency<select name="cadence"><option value="monthly">Monthly</option><option value="biweekly">Every two weeks</option><option value="weekly">Weekly</option></select></label>
          <div className="form-row"><label>Next due date<input name="next_due_date" type="date" defaultValue={currentDateKey()} required /></label><label>Account<select name="account_id" required><option value="">Choose account</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label></div>
          <label>Category<select name="category_id" required><option value="">Choose category</option>{categories.filter((category) => category.kind === recurringKind).map((category) => <option key={category.id} value={category.id}>{category.parent_id ? '↳ ' : ''}{category.name}</option>)}</select></label>
          <p className="finance-help">Due-date reminders appear here. Mark a paycheck received or bill paid to add its transaction and advance the schedule.</p>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setRecurringDialogOpen(false)} disabled={saving}>Cancel</button><button className="button button-primary" disabled={saving || !accounts.length}>{saving ? 'Saving…' : 'Save recurring item'}</button></div>
        </form>
      </div>}
      {goalDialogOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setGoalDialogOpen(false) }}>
        <form className="task-modal finance-modal" onSubmit={(event) => void saveGoal(event)}>
          <div className="modal-heading"><div><span className="eyebrow">SAVINGS TARGET</span><h2>Create a goal</h2></div><button type="button" className="icon-button" onClick={() => setGoalDialogOpen(false)} aria-label="Close"><X size={17} /></button></div>
          <label>Goal name<input name="name" autoFocus maxLength={100} placeholder="Emergency fund, vacation…" required /></label>
          <div className="form-row"><label>Target amount<input name="target_cents" inputMode="decimal" placeholder="0.00" required /></label><label>Deadline <span className="optional-label">OPTIONAL</span><input name="deadline" type="date" /></label></div>
          <label>Monthly automatic contribution <span className="optional-label">OPTIONAL</span><input name="monthly_auto_cents" inputMode="decimal" placeholder="0.00" /></label>
          <label>First contribution date <span className="optional-label">REQUIRED FOR AUTOMATIC</span><input name="next_auto_date" type="date" defaultValue={currentDateKey()} /></label>
          <p className="finance-help">Scheduled contributions are recorded in goal progress on your next visit on or after the selected date. They don't move money between accounts.</p>
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setGoalDialogOpen(false)} disabled={saving}>Cancel</button><button className="button button-primary" disabled={saving}>{saving ? 'Saving…' : 'Create goal'}</button></div>
        </form>
      </div>}
    </section>
  )
}

function addDate(date: string, days: number) {
  const result = new Date(`${date}T00:00:00Z`)
  result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}

