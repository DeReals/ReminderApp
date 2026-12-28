import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { CalendarDays, CreditCard, Paperclip, Pencil, Plus, Search, Tags, Trash2, Wallet, X } from 'lucide-react'
import {
  calculateAccountBalancesAsOf,
  calculateMonthlyTotals,
  calculateNetWorth,
  formatMoney,
  openingBalanceCents,
  parseMoneyInput,
  validateSplits,
  type AccountKind,
  type MoneyAccount,
  type MoneyTransaction,
  type TransactionSplit,
} from './money'
import PlanningPanel from './PlanningPanel'
import DebtPlanner from './DebtPlanner'
import FinanceInsights from './FinanceInsights'
import FinanceGrowth from './FinanceGrowth'

type Account = MoneyAccount & {
  user_id: string
  name: string
  created_at: string
  credit_limit_cents: number | null
  interest_rate_bps: number
  promotional_rate_bps: number | null
  promo_expiry_date: string | null
  minimum_payment_cents: number
  payment_due_day: number | null
  payment_account_id: string | null
}
type Category = { id: string; user_id: string; name: string; kind: 'income' | 'expense'; parent_id: string | null; is_essential: boolean }
type SplitDraft = { category_id: string; amount: string }
type Transaction = MoneyTransaction & {
  id: string
  transaction_date: string
  category_id: string | null
  notes: string
  tags: string[]
  split_lines: TransactionSplit[]
  receipt_path: string | null
  recurring_template_id: string | null
  recurring_occurrence_date: string | null
}
type TransactionDraft = {
  kind: 'income' | 'expense' | 'transfer'
  amount: string
  transaction_date: string
  account_id: string
  transfer_account_id: string
  category_id: string
  notes: string
  tags: string
  split_lines: SplitDraft[]
}

const accountKinds: { value: AccountKind; label: string }[] = [
  { value: 'checking', label: 'Checking' },
  { value: 'savings', label: 'Savings' },
  { value: 'credit_card', label: 'Credit card' },
  { value: 'cash', label: 'Cash' },
  { value: 'loan', label: 'Loan' },
  { value: 'investment', label: 'Investment' },
]

const defaultCategories: { name: string; kind: 'income' | 'expense' }[] = [
  { name: 'Paycheck', kind: 'income' },
  { name: 'Other income', kind: 'income' },
  { name: 'Housing', kind: 'expense' },
  { name: 'Food', kind: 'expense' },
  { name: 'Transportation', kind: 'expense' },
  { name: 'Bills', kind: 'expense' },
  { name: 'Shopping', kind: 'expense' },
  { name: 'Health', kind: 'expense' },
  { name: 'Other expense', kind: 'expense' },
]

const todayKey = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const blankTransaction = (): TransactionDraft => ({
  kind: 'expense',
  amount: '',
  transaction_date: todayKey(),
  account_id: '',
  transfer_account_id: '',
  category_id: '',
  notes: '',
  tags: '',
  split_lines: [],
})

export default function FinanceDashboard({ client, userId }: { client: SupabaseClient; userId: string }) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [transactionDraft, setTransactionDraft] = useState<TransactionDraft | null>(null)
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null)
  const [accountDialogOpen, setAccountDialogOpen] = useState(false)
  const [editingAccount, setEditingAccount] = useState<Account | null>(null)
  const [categoryDialogOpen, setCategoryDialogOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [transactionSearch, setTransactionSearch] = useState('')
  const [transactionFromDate, setTransactionFromDate] = useState('')
  const [transactionToDate, setTransactionToDate] = useState('')
  const [transactionMinAmount, setTransactionMinAmount] = useState('')
  const [transactionMaxAmount, setTransactionMaxAmount] = useState('')
  const [transactionCategory, setTransactionCategory] = useState('')
  const [transactionAccount, setTransactionAccount] = useState('')

  async function loadFinanceData() {
    setLoading(true)
    const loadTransactions = async () => {
      const allTransactions: Transaction[] = []
      const pageSize = 1000
      for (let offset = 0; ; offset += pageSize) {
        const page = await client.from('finance_transactions')
          .select('*')
          .order('transaction_date', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(offset, offset + pageSize - 1)
        if (page.error) return { data: null, error: page.error }
        allTransactions.push(...page.data as Transaction[])
        if (page.data.length < pageSize) break
      }
      return { data: allTransactions, error: null }
    }
    const [accountResult, categoryResult, transactionResult] = await Promise.all([
      client.from('finance_accounts').select('*').order('created_at'),
      client.from('finance_categories').select('*').order('name'),
      loadTransactions(),
    ])
    if (accountResult.error) setError(`Could not load accounts: ${accountResult.error.message}`)
    else setAccounts(accountResult.data as Account[])
    if (categoryResult.error) setError(`Could not load categories: ${categoryResult.error.message}`)
    else if (categoryResult.data.length === 0) {
      const { data, error: seedError } = await client.from('finance_categories').insert(
        defaultCategories.map((category) => ({ ...category, user_id: userId })),
      ).select('*')
      if (seedError) setError(`Could not create starter categories: ${seedError.message}`)
      else setCategories(data as Category[])
    } else setCategories(categoryResult.data as Category[])
    if (transactionResult.error) setError(`Could not load transactions: ${transactionResult.error.message}`)
    else setTransactions(transactionResult.data)
    setLoading(false)
  }

  useEffect(() => {
    void loadFinanceData()
  }, [client, userId])

  const asOfDate = todayKey()
  const settledTransactions = useMemo(
    () => transactions.filter((transaction) => transaction.transaction_date <= asOfDate),
    [transactions, asOfDate],
  )
  const balances = useMemo(
    () => calculateAccountBalancesAsOf(accounts, transactions, asOfDate),
    [accounts, transactions, asOfDate],
  )
  const netWorth = calculateNetWorth(balances.values())
  const liquidCash = calculateNetWorth(accounts
    .filter((account) => ['checking', 'savings', 'cash'].includes(account.kind))
    .map((account) => balances.get(account.id) ?? 0))
  const thisMonth = asOfDate.slice(0, 7)
  const monthlyTotals = calculateMonthlyTotals(settledTransactions, thisMonth)
  const categoryById = useMemo(() => new Map(categories.map((category) => [category.id, category])), [categories])
  const accountById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts])
  const hasTransactionFilters = Boolean(
    transactionSearch.trim() || transactionFromDate || transactionToDate
    || transactionMinAmount || transactionMaxAmount || transactionCategory || transactionAccount,
  )
  const visibleTransactions = useMemo(() => {
    const search = transactionSearch.trim().toLowerCase()
    const minAmount = transactionMinAmount.trim() ? parseMoneyInput(transactionMinAmount) : null
    const maxAmount = transactionMaxAmount.trim() ? parseMoneyInput(transactionMaxAmount) : null
    const invalidAmountRange = (transactionMinAmount.trim() && minAmount === null)
      || (transactionMaxAmount.trim() && maxAmount === null)
      || (minAmount !== null && maxAmount !== null && minAmount > maxAmount)
    if (invalidAmountRange) return []
    return transactions.filter((transaction) => {
      const accountMatch = !transactionAccount
        || transaction.account_id === transactionAccount
        || transaction.transfer_account_id === transactionAccount
      const categoryMatch = !transactionCategory
        || (transactionCategory === 'uncategorized'
          ? transaction.kind !== 'transfer' && !transaction.category_id && transaction.split_lines.length === 0
          : transaction.category_id === transactionCategory
            || transaction.split_lines.some((split) => split.category_id === transactionCategory))
      const searchable = `${transaction.notes} ${transaction.tags.join(' ')}`.toLowerCase()
      return accountMatch
        && categoryMatch
        && (!search || searchable.includes(search))
        && (!transactionFromDate || transaction.transaction_date >= transactionFromDate)
        && (!transactionToDate || transaction.transaction_date <= transactionToDate)
        && (minAmount === null || transaction.amount_cents >= minAmount)
        && (maxAmount === null || transaction.amount_cents <= maxAmount)
    })
  }, [transactions, transactionSearch, transactionFromDate, transactionToDate, transactionMinAmount, transactionMaxAmount, transactionCategory, transactionAccount])
  const displayedTransactions = hasTransactionFilters ? visibleTransactions : visibleTransactions.slice(0, 12)

  function openNewTransaction() {
    setEditingTransaction(null)
    setTransactionDraft({ ...blankTransaction(), account_id: accounts[0]?.id ?? '' })
  }

  function openAccountDialog(account?: Account) {
    setEditingAccount(account ?? null)
    setAccountDialogOpen(true)
  }

  function openEditTransaction(transaction: Transaction) {
    setEditingTransaction(transaction)
    const splitLines = transaction.split_lines.map((line) => ({
      category_id: line.category_id,
      amount: (line.amount_cents / 100).toFixed(2),
    }))
    setTransactionDraft({
      kind: transaction.kind,
      amount: (transaction.amount_cents / 100).toFixed(2),
      transaction_date: transaction.transaction_date,
      account_id: transaction.account_id,
      transfer_account_id: transaction.transfer_account_id ?? '',
      category_id: transaction.category_id ?? '',
      notes: transaction.notes,
      tags: transaction.tags.join(', '),
      split_lines: splitLines,
    })
  }

  async function saveTransaction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!transactionDraft) return
    const amountCents = parseMoneyInput(transactionDraft.amount)
    if (amountCents === null || amountCents <= 0) {
      setError('Enter an amount with up to two decimal places.')
      return
    }

    const splitLines = transactionDraft.split_lines.map((line) => ({
      category_id: line.category_id,
      amount_cents: parseMoneyInput(line.amount) ?? 0,
    }))
    if (splitLines.length && !validateSplits(splitLines, amountCents)) {
      setError('Split amounts must be positive and add up to the transaction total.')
      return
    }
    if (transactionDraft.kind !== 'transfer' && splitLines.length === 0 && !transactionDraft.category_id) {
      setError('Choose a category or split this transaction.')
      return
    }
    if (transactionDraft.kind === 'transfer' && (!transactionDraft.transfer_account_id
      || transactionDraft.transfer_account_id === transactionDraft.account_id)) {
      setError('Choose a different destination account for this transfer.')
      return
    }
    const receipt = (event.currentTarget.elements.namedItem('receipt') as HTMLInputElement | null)?.files?.[0]
    if (receipt && receipt.size > 10 * 1024 * 1024) {
      setError('Receipts must be 10 MB or smaller.')
      return
    }

    setSaving(true)
    setError('')
    const payload = {
      user_id: userId,
      kind: transactionDraft.kind,
      amount_cents: amountCents,
      transaction_date: transactionDraft.transaction_date,
      account_id: transactionDraft.account_id,
      transfer_account_id: transactionDraft.kind === 'transfer' ? transactionDraft.transfer_account_id : null,
      category_id: transactionDraft.kind === 'transfer' || splitLines.length ? null : transactionDraft.category_id,
      notes: transactionDraft.notes.trim(),
      tags: [...new Set(transactionDraft.tags.split(',').map((tag) => tag.trim()).filter(Boolean))],
      split_lines: splitLines,
      recurring_template_id: editingTransaction?.recurring_template_id ?? null,
      recurring_occurrence_date: editingTransaction?.recurring_occurrence_date ?? null,
    }
    const result = editingTransaction
      ? await client.from('finance_transactions').update(payload).eq('id', editingTransaction.id).select('id').single()
      : await client.from('finance_transactions').insert(payload).select('id').single()

    if (result.error) {
      setError(`Could not save transaction: ${result.error.message}`)
      setSaving(false)
      return
    }
    if (receipt) {
      const safeName = receipt.name.replace(/[^a-zA-Z0-9._-]/g, '_')
      const path = `${userId}/${result.data.id}/${Date.now()}-${safeName}`
      const { error: uploadError } = await client.storage.from('finance-receipts').upload(path, receipt, { upsert: true })
      if (uploadError) {
        setError(`Transaction saved, but the receipt could not be uploaded: ${uploadError.message}`)
        setSaving(false)
        setTransactionDraft(null)
        setEditingTransaction(null)
        await loadFinanceData()
        return
      }
      const { error: pathError } = await client.from('finance_transactions').update({ receipt_path: path }).eq('id', result.data.id)
      if (pathError) {
        await client.storage.from('finance-receipts').remove([path])
        setError(`Transaction saved, but its receipt could not be linked: ${pathError.message}`)
        setSaving(false)
        setTransactionDraft(null)
        setEditingTransaction(null)
        await loadFinanceData()
        return
      }
      if (editingTransaction?.receipt_path) {
        const { error: removeError } = await client.storage.from('finance-receipts').remove([editingTransaction.receipt_path])
        if (removeError) setError(`Receipt updated, but the prior file could not be removed: ${removeError.message}`)
      }
    }
    setSaving(false)
    setTransactionDraft(null)
    setEditingTransaction(null)
    await loadFinanceData()
  }

  async function deleteTransaction(transaction: Transaction) {
    if (!window.confirm('Delete this transaction?')) return
    const { error: deleteError } = await client.from('finance_transactions').delete().eq('id', transaction.id)
    if (deleteError) setError(`Could not delete transaction: ${deleteError.message}`)
    else {
      if (transaction.receipt_path) {
        const { error: storageError } = await client.storage.from('finance-receipts').remove([transaction.receipt_path])
        if (storageError) setError(`Transaction deleted, but its receipt could not be removed: ${storageError.message}`)
      }
      await loadFinanceData()
    }
  }

  async function openReceipt(path: string) {
    const receiptWindow = window.open('about:blank', '_blank')
    if (!receiptWindow) {
      setError('Allow popups to open the receipt.')
      return
    }
    const { data, error: receiptError } = await client.storage.from('finance-receipts').createSignedUrl(path, 60)
    if (receiptError) {
      receiptWindow.close()
      setError(`Could not open receipt: ${receiptError.message}`)
    } else receiptWindow.location.href = data.signedUrl
  }

  return (
    <div className="finance-page">
      <div className="welcome-row">
        <div><span className="eyebrow"><Wallet size={14} /> YOUR MONEY, MORE CLEARLY</span><h1>Personal finances</h1><p>Keep an eye on what you have, what you spend, and what you owe.</p></div>
        <div className="finance-actions">
          <button className="button button-secondary" onClick={() => openAccountDialog()}><Plus size={16} /> Add account</button>
          <button className="button button-secondary" onClick={() => setCategoryDialogOpen(true)}><Tags size={16} /> Categories</button>
          <button className="button button-primary" onClick={openNewTransaction} disabled={accounts.length === 0}><Plus size={17} /> Add transaction</button>
        </div>
      </div>
      {error && <div className="error-banner" role="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss error"><X size={16} /></button></div>}

      <section className="finance-summary" aria-label="Financial overview">
        <article className="finance-summary-card finance-net-worth">
          <span>Net worth</span><strong>{formatMoney(netWorth)}</strong><small>Assets minus debts</small>
          <Wallet size={20} aria-hidden="true" />
        </article>
        <article className="finance-summary-card">
          <span>Liquid cash</span><strong>{formatMoney(liquidCash)}</strong><small>Checking, savings, and cash</small>
        </article>
        <article className="finance-summary-card">
          <span>Income this month</span><strong className="finance-positive">{formatMoney(monthlyTotals.incomeCents)}</strong><small>Transfers excluded</small>
        </article>
        <article className="finance-summary-card">
          <span>Expenses this month</span><strong>{formatMoney(monthlyTotals.expenseCents)}</strong><small>Transfers excluded</small>
        </article>
      </section>

      <PlanningPanel
        client={client}
        userId={userId}
        accounts={accounts}
        categories={categories}
        transactions={settledTransactions}
        onTransactionsChanged={loadFinanceData}
      />
      <FinanceInsights
        client={client}
        accounts={accounts}
        categories={categories}
        transactions={transactions}
        balances={balances}
      />
      <FinanceGrowth
        client={client}
        userId={userId}
        accounts={accounts}
        categories={categories}
        transactions={transactions}
        balances={balances}
        onTransactionsChanged={loadFinanceData}
      />

      <section className="finance-section">
        <div className="finance-section-heading"><div><span className="eyebrow">OVERVIEW</span><h2>Your accounts</h2></div><span>{accounts.length} {accounts.length === 1 ? 'account' : 'accounts'}</span></div>
        {loading ? <div className="loading-state"><span className="loader" /> Loading finances…</div> : accounts.length ? (
          <div className="finance-account-grid">
            {accounts.map((account) => {
              const balance = balances.get(account.id) ?? 0
              const isLiability = account.kind === 'loan' || account.kind === 'credit_card'
              return <article className="finance-account-card" key={account.id}>
                <div className="finance-account-icon">{isLiability ? <CreditCard size={18} /> : <Wallet size={18} />}</div>
                <div className="finance-account-copy"><strong>{account.name}</strong><span>{accountKinds.find((kind) => kind.value === account.kind)?.label}</span></div>
                <strong className="finance-account-balance">{formatMoney(isLiability ? Math.abs(balance) : balance)}{isLiability && <small>owed</small>}</strong>
                <button className="icon-button finance-account-edit" aria-label={`Edit ${account.name}`} onClick={() => openAccountDialog(account)}><Pencil size={13} /></button>
              </article>
            })}
          </div>
        ) : (
          <div className="finance-empty"><span className="finance-empty-icon"><Wallet size={20} /></span><strong>Add an account to begin</strong><p>Enter your current balance for checking, savings, cards, loans, cash, or investments.</p><button className="button button-primary" onClick={() => openAccountDialog()}><Plus size={16} /> Add your first account</button></div>
        )}
      </section>

      <section className="finance-section finance-transactions-section">
        <div className="finance-section-heading"><div><span className="eyebrow">ACTIVITY</span><h2>{hasTransactionFilters ? 'Transaction search' : 'Recent transactions'}</h2></div><span>{hasTransactionFilters ? `${visibleTransactions.length} matches in all history` : 'Latest entries'}</span></div>
        <div className="finance-search-grid">
          <label className="finance-search-text"><Search size={15} /><input value={transactionSearch} onChange={(event) => setTransactionSearch(event.target.value)} placeholder="Merchant, notes, or tag" aria-label="Search merchant, notes, or tag" /></label>
          <label><span>From</span><input type="date" value={transactionFromDate} onChange={(event) => setTransactionFromDate(event.target.value)} aria-label="From date" /></label>
          <label><span>To</span><input type="date" value={transactionToDate} onChange={(event) => setTransactionToDate(event.target.value)} aria-label="To date" /></label>
          <label><span>Min amount</span><input inputMode="decimal" value={transactionMinAmount} onChange={(event) => setTransactionMinAmount(event.target.value)} placeholder="0.00" aria-label="Minimum amount" /></label>
          <label><span>Max amount</span><input inputMode="decimal" value={transactionMaxAmount} onChange={(event) => setTransactionMaxAmount(event.target.value)} placeholder="0.00" aria-label="Maximum amount" /></label>
          <label><span>Category</span><select value={transactionCategory} onChange={(event) => setTransactionCategory(event.target.value)}><option value="">All categories</option><option value="uncategorized">Uncategorized</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
          <label><span>Account</span><select value={transactionAccount} onChange={(event) => setTransactionAccount(event.target.value)}><option value="">All accounts</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
          {hasTransactionFilters && <button className="finance-search-clear" onClick={() => {
            setTransactionSearch('')
            setTransactionFromDate('')
            setTransactionToDate('')
            setTransactionMinAmount('')
            setTransactionMaxAmount('')
            setTransactionCategory('')
            setTransactionAccount('')
          }}>Clear filters</button>}
        </div>
        {(transactionMinAmount.trim() && parseMoneyInput(transactionMinAmount) === null)
          || (transactionMaxAmount.trim() && parseMoneyInput(transactionMaxAmount) === null)
          || (parseMoneyInput(transactionMinAmount) !== null && parseMoneyInput(transactionMaxAmount) !== null
            && parseMoneyInput(transactionMinAmount)! > parseMoneyInput(transactionMaxAmount)!)
          ? <p className="finance-search-error">Enter valid amounts with up to two decimals, and make sure minimum is not above maximum.</p>
          : null}
        {loading ? <div className="loading-state"><span className="loader" /> Loading transactions…</div> : displayedTransactions.length ? (
          <div className="finance-table-wrap">
            <table className="finance-table">
              <thead><tr><th>Transaction</th><th>Account</th><th>Category</th><th>Date</th><th className="finance-amount-col">Amount</th><th aria-label="Actions" /></tr></thead>
              <tbody>{displayedTransactions.map((transaction) => {
                const category = categoryById.get(transaction.category_id ?? '')
                const source = accountById.get(transaction.account_id)
                const destination = accountById.get(transaction.transfer_account_id ?? '')
                const description = transaction.kind === 'transfer'
                  ? `${source?.name ?? 'Account'} → ${destination?.name ?? 'Account'}`
                  : category?.name ?? (transaction.split_lines.length ? `${transaction.split_lines.length} categories` : 'Uncategorized')
                return <tr key={transaction.id}>
                  <td><div className="finance-transaction-title">{transaction.notes || description}{transaction.receipt_path && <button className="finance-receipt-link" aria-label="Open receipt" title="Open receipt" onClick={() => void openReceipt(transaction.receipt_path!)}><Paperclip size={13} /></button>}</div>{transaction.tags.length > 0 && <div className="finance-tags">{transaction.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>}</td>
                  <td>{source?.name ?? 'Deleted account'}</td>
                  <td><span className="finance-category">{transaction.kind === 'transfer' ? 'Transfer' : description}</span></td>
                  <td>{new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(`${transaction.transaction_date}T12:00:00`))}</td>
                  <td className={`finance-amount ${transaction.kind === 'income' ? 'finance-positive' : ''}`}>{transaction.kind === 'expense' ? '−' : transaction.kind === 'income' ? '+' : '↔'}{formatMoney(transaction.amount_cents)}</td>
                  <td><div className="finance-row-actions"><button aria-label="Edit transaction" className="icon-button" onClick={() => openEditTransaction(transaction)}><Pencil size={14} /></button><button aria-label="Delete transaction" className="icon-button" onClick={() => void deleteTransaction(transaction)}><Trash2 size={14} /></button></div></td>
                </tr>
              })}</tbody>
            </table>
          </div>
        ) : hasTransactionFilters ? (
          <div className="finance-empty finance-empty-compact"><span className="finance-empty-icon"><Search size={20} /></span><strong>No matching transactions</strong><p>Try changing or clearing the search filters.</p></div>
        ) : transactions.length === 0 ? (
          <div className="finance-empty finance-empty-compact"><span className="finance-empty-icon"><CalendarDays size={20} /></span><strong>No transactions yet</strong><p>Add your first entry to start tracking income, spending, or transfers between your accounts.</p><button className="button button-primary" onClick={openNewTransaction} disabled={accounts.length === 0}><Plus size={16} /> Add a transaction</button></div>
        ) : null}
      </section>

      <DebtPlanner
        client={client}
        userId={userId}
        accounts={accounts}
        balances={balances}
        transactions={settledTransactions}
        onEditAccount={(id) => {
          const account = accounts.find((entry) => entry.id === id)
          if (account) openAccountDialog(account)
        }}
      />

      {accountDialogOpen && <AccountDialog
        client={client}
        userId={userId}
        account={editingAccount}
        accounts={accounts}
        onClose={() => { setAccountDialogOpen(false); setEditingAccount(null) }}
        onError={setError}
        onSaved={async () => { setAccountDialogOpen(false); setEditingAccount(null); await loadFinanceData() }}
      />}
      {categoryDialogOpen && <CategoryDialog
        client={client}
        userId={userId}
        categories={categories}
        onClose={() => setCategoryDialogOpen(false)}
        onError={setError}
        onCategoryUpdated={loadFinanceData}
        onSaved={async () => { setCategoryDialogOpen(false); await loadFinanceData() }}
      />}
      {transactionDraft && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setTransactionDraft(null) }}>
        <form className="task-modal finance-modal" onSubmit={(event) => void saveTransaction(event)}>
          <div className="modal-heading"><div><span className="eyebrow">MONEY ACTIVITY</span><h2>{editingTransaction ? 'Edit transaction' : 'Add transaction'}</h2></div><button type="button" className="icon-button" onClick={() => setTransactionDraft(null)} aria-label="Close dialog"><X size={17} /></button></div>
          <div className="finance-kind-switch" role="group" aria-label="Transaction type">
            {(['expense', 'income', 'transfer'] as const).map((kind) => <button key={kind} type="button" className={transactionDraft.kind === kind ? 'selected' : ''} onClick={() => setTransactionDraft({ ...transactionDraft, kind, category_id: '', split_lines: [], transfer_account_id: '' })}>{kind === 'transfer' ? 'Transfer' : kind[0].toUpperCase() + kind.slice(1)}</button>)}
          </div>
          <label>Amount<input inputMode="decimal" value={transactionDraft.amount} onChange={(event) => setTransactionDraft({ ...transactionDraft, amount: event.target.value })} placeholder="0.00" required /></label>
          <div className="form-row">
            <label>Date<input type="date" value={transactionDraft.transaction_date} onChange={(event) => setTransactionDraft({ ...transactionDraft, transaction_date: event.target.value })} required /></label>
            <label>{transactionDraft.kind === 'transfer' ? 'From account' : 'Account'}
              <select value={transactionDraft.account_id} onChange={(event) => setTransactionDraft({ ...transactionDraft, account_id: event.target.value })} required>
                <option value="">Choose account</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
              </select>
            </label>
          </div>
          {transactionDraft.kind === 'transfer' ? <label>To account<select value={transactionDraft.transfer_account_id} onChange={(event) => setTransactionDraft({ ...transactionDraft, transfer_account_id: event.target.value })} required><option value="">Choose destination</option>{accounts.filter((account) => account.id !== transactionDraft.account_id).map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label> : <>
            <label>Category<select value={transactionDraft.category_id} onChange={(event) => setTransactionDraft({ ...transactionDraft, category_id: event.target.value })} disabled={transactionDraft.split_lines.length > 0}><option value="">Choose category</option>{categories.filter((category) => category.kind === transactionDraft.kind).map((category) => <option key={category.id} value={category.id}>{category.parent_id ? `↳ ${category.name}` : category.name}</option>)}</select></label>
            <div className="finance-split-editor">
              <div className="finance-split-heading"><span>Split transaction <small>(optional)</small></span><button type="button" className="finance-link-button" onClick={() => setTransactionDraft({ ...transactionDraft, category_id: '', split_lines: [...transactionDraft.split_lines, { category_id: '', amount: '' }] })}><Plus size={14} /> Add split</button></div>
              {transactionDraft.split_lines.map((line, index) => <div className="finance-split-row" key={index}>
                <select aria-label={`Split ${index + 1} category`} value={line.category_id} onChange={(event) => setTransactionDraft({ ...transactionDraft, split_lines: transactionDraft.split_lines.map((entry, entryIndex) => entryIndex === index ? { ...entry, category_id: event.target.value } : entry) })} required><option value="">Category</option>{categories.filter((category) => category.kind === transactionDraft.kind).map((category) => <option key={category.id} value={category.id}>{category.parent_id ? `↳ ${category.name}` : category.name}</option>)}</select>
                <input aria-label={`Split ${index + 1} amount`} inputMode="decimal" value={line.amount} onChange={(event) => setTransactionDraft({ ...transactionDraft, split_lines: transactionDraft.split_lines.map((entry, entryIndex) => entryIndex === index ? { ...entry, amount: event.target.value } : entry) })} placeholder="0.00" required />
                <button type="button" aria-label={`Remove split ${index + 1}`} className="subtask-remove" onClick={() => setTransactionDraft({ ...transactionDraft, split_lines: transactionDraft.split_lines.filter((_, entryIndex) => entryIndex !== index) })}><X size={15} /></button>
              </div>)}
            </div>
          </>}
          <label>Notes <span className="optional-label">OPTIONAL</span><textarea value={transactionDraft.notes} onChange={(event) => setTransactionDraft({ ...transactionDraft, notes: event.target.value })} maxLength={1000} placeholder="Merchant or details" /></label>
          <label>Tags <span className="optional-label">OPTIONAL, SEPARATE WITH COMMAS</span><input value={transactionDraft.tags} onChange={(event) => setTransactionDraft({ ...transactionDraft, tags: event.target.value })} placeholder="vacation, reimbursable" /></label>
          <label>Receipt <span className="optional-label">OPTIONAL · MAX 10 MB</span><input name="receipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
          {editingTransaction?.receipt_path && <p className="finance-receipt-note"><Paperclip size={14} /> A receipt is already attached. Uploading another file replaces it.</p>}
          <div className="modal-actions"><button type="button" className="button button-secondary" onClick={() => setTransactionDraft(null)} disabled={saving}>Cancel</button><button className="button button-primary" disabled={saving}>{saving ? 'Saving…' : editingTransaction ? 'Save changes' : 'Add transaction'}</button></div>
        </form>
      </div>}
    </div>
  )
}

function AccountDialog({ client, userId, account, accounts, onClose, onError, onSaved }: {
  client: SupabaseClient
  userId: string
  account: Account | null
  accounts: Account[]
  onClose: () => void
  onError: (message: string) => void
  onSaved: () => Promise<void>
}) {
  const [name, setName] = useState(account?.name ?? '')
  const [kind, setKind] = useState<AccountKind>(account?.kind ?? 'checking')
  const [balance, setBalance] = useState('')
  const [apr, setApr] = useState(account ? (account.interest_rate_bps / 100).toFixed(2) : '0.00')
  const [minimum, setMinimum] = useState(account?.minimum_payment_cents ? (account.minimum_payment_cents / 100).toFixed(2) : '')
  const [creditLimit, setCreditLimit] = useState(account?.credit_limit_cents ? (account.credit_limit_cents / 100).toFixed(2) : '')
  const [promotionalApr, setPromotionalApr] = useState(account?.promotional_rate_bps === null || account?.promotional_rate_bps === undefined ? '' : (account.promotional_rate_bps / 100).toFixed(2))
  const [promoExpiryDate, setPromoExpiryDate] = useState(account?.promo_expiry_date ?? '')
  const [paymentDueDay, setPaymentDueDay] = useState(account?.payment_due_day?.toString() ?? '')
  const [paymentAccountId, setPaymentAccountId] = useState(account?.payment_account_id ?? '')
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const cents = account ? null : parseMoneyInput(balance)
    if (!account && cents === null) {
      onError('Enter a current account balance with up to two decimal places.')
      return
    }
    const rateBps = parseMoneyInput(apr)
    const minimumCents = minimum.trim() ? parseMoneyInput(minimum) : 0
    const limitCents = creditLimit.trim() ? parseMoneyInput(creditLimit) : null
    const promoRateBps = promotionalApr.trim() ? parseMoneyInput(promotionalApr) : null
    const liability = kind === 'credit_card' || kind === 'loan'
    if (rateBps === null || rateBps > 100000 || minimumCents === null || minimumCents < 0
      || (kind === 'credit_card' && creditLimit.trim() && (limitCents === null || limitCents < 0))) {
      onError('Enter valid interest, minimum payment, and credit limit values.')
      return
    }
    if (promotionalApr.trim() && (promoRateBps === null || promoRateBps < 0 || promoRateBps > 100000)) {
      onError('Promotional APR must be between 0% and 1000%.')
      return
    }
    if ((promoRateBps === null) !== !promoExpiryDate) {
      onError('Enter both a promotional APR and its expiry date, or leave both blank.')
      return
    }
    const dueDay = paymentDueDay.trim() ? Number(paymentDueDay) : null
    const liquidAccounts = accounts.filter((entry) => ['checking', 'savings', 'cash'].includes(entry.kind))
    if (liability && ((paymentDueDay.trim() && (!Number.isInteger(dueDay) || (dueDay ?? 0) < 1 || (dueDay ?? 0) > 31))
      || (paymentAccountId && !liquidAccounts.some((entry) => entry.id === paymentAccountId))
      || (!paymentDueDay.trim() && paymentAccountId))) {
      onError('Enter a due day from 1 to 31, and choose a liquid payment account only when a due day is set.')
      return
    }
    setSaving(true)
    const debtTerms = {
      interest_rate_bps: liability ? rateBps : 0,
      minimum_payment_cents: liability ? minimumCents : 0,
      credit_limit_cents: kind === 'credit_card' ? limitCents : null,
      promotional_rate_bps: liability ? promoRateBps : null,
      promo_expiry_date: liability && promoRateBps !== null ? promoExpiryDate : null,
      payment_due_day: liability ? dueDay : null,
      payment_account_id: liability ? paymentAccountId || null : null,
    }
    const { error } = account
      ? await client.from('finance_accounts').update({ name: name.trim(), ...debtTerms }).eq('id', account.id)
      : await client.from('finance_accounts').insert({
        user_id: userId,
        name: name.trim(),
        kind,
        opening_balance_cents: openingBalanceCents(kind, cents ?? 0),
        ...debtTerms,
      })
    setSaving(false)
    if (error) onError(`Could not ${account ? 'update' : 'create'} account: ${error.message}`)
    else await onSaved()
  }

  async function deleteAccount() {
    if (!account || !window.confirm(`Delete "${account.name}"? Its savings sweep rules will also be deleted. Transactions and recurring items linked to this account must be deleted first.`)) return
    setDeleting(true)
    const { data, error } = await client.from('finance_accounts')
      .delete()
      .eq('id', account.id)
      .eq('user_id', userId)
      .select('id')
      .maybeSingle()
    setDeleting(false)
    if (error) onError(`Could not delete account: ${error.message}`)
    else if (!data) onError('Could not delete account: it was not found or you do not have permission.')
    else await onSaved()
  }

  const busy = saving || deleting
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose() }}>
    <form className="task-modal finance-modal" onSubmit={(event) => void submit(event)}>
      <div className="modal-heading"><div><span className="eyebrow">ACCOUNT</span><h2>{account ? 'Edit account' : 'Add an account'}</h2></div><button type="button" className="icon-button" onClick={onClose} aria-label="Close dialog" disabled={busy}><X size={17} /></button></div>
      <label>Account name<input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Everyday checking" maxLength={80} required /></label>
      <label>Account type<select value={kind} disabled={Boolean(account)} onChange={(event) => setKind(event.target.value as AccountKind)}>{accountKinds.map((entry) => <option key={entry.value} value={entry.value}>{entry.label}</option>)}</select></label>
      {!account && <label>{kind === 'loan' || kind === 'credit_card' ? 'Current balance owed' : 'Current balance'}<input inputMode="decimal" value={balance} onChange={(event) => setBalance(event.target.value)} placeholder="0.00" required /></label>}
      {(kind === 'loan' || kind === 'credit_card') && <>
        <div className="form-row"><label>APR (%)<input inputMode="decimal" value={apr} onChange={(event) => setApr(event.target.value)} placeholder="0.00" required /></label><label>Minimum payment<input inputMode="decimal" value={minimum} onChange={(event) => setMinimum(event.target.value)} placeholder="0.00" required /></label></div>
        {kind === 'credit_card' && <label>Credit limit <span className="optional-label">OPTIONAL</span><input inputMode="decimal" value={creditLimit} onChange={(event) => setCreditLimit(event.target.value)} placeholder="0.00" /></label>}
        <div className="form-row"><label>Promotional APR (%) <span className="optional-label">OPTIONAL</span><input inputMode="decimal" value={promotionalApr} onChange={(event) => setPromotionalApr(event.target.value)} placeholder="0.00" /></label><label>Promo expires <span className="optional-label">OPTIONAL</span><input type="date" value={promoExpiryDate} onChange={(event) => setPromoExpiryDate(event.target.value)} /></label></div>
        <div className="form-row"><label>Payment due day <span className="optional-label">OPTIONAL</span><input type="number" min="1" max="31" value={paymentDueDay} onChange={(event) => setPaymentDueDay(event.target.value)} placeholder="1–31" /></label><label>Paid from <span className="optional-label">OPTIONAL</span><select value={paymentAccountId} onChange={(event) => setPaymentAccountId(event.target.value)}><option value="">Choose account</option>{accounts.filter((entry) => ['checking', 'savings', 'cash'].includes(entry.kind)).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label></div>
        <p className="finance-help">A due day includes minimums in safe-to-spend. Choose a payment account to also include the cash outflow in balance forecasts.</p>
      </>}
      <p className="finance-help">{account ? 'Editing account terms does not change its recorded balance.' : 'Credit card and loan balances are subtracted from net worth automatically.'}</p>
      <div className="modal-actions">
        {account && <button type="button" className="button button-secondary finance-delete-button" onClick={() => void deleteAccount()} disabled={busy}><Trash2 size={14} />{deleting ? 'Deleting…' : 'Delete account'}</button>}
        <button type="button" className="button button-secondary" onClick={onClose} disabled={busy}>Cancel</button><button className="button button-primary" disabled={busy}>{saving ? 'Saving…' : 'Save account'}</button>
      </div>
    </form>
  </div>
}

function CategoryDialog({ client, userId, categories, onClose, onError, onCategoryUpdated, onSaved }: {
  client: SupabaseClient
  userId: string
  categories: Category[]
  onClose: () => void
  onError: (message: string) => void
  onCategoryUpdated: () => Promise<void>
  onSaved: () => Promise<void>
}) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'income' | 'expense'>('expense')
  const [parentId, setParentId] = useState('')
  const [isEssential, setIsEssential] = useState(false)
  const [saving, setSaving] = useState(false)
  const [updatingCategoryId, setUpdatingCategoryId] = useState('')

  async function toggleEssential(category: Category) {
    setUpdatingCategoryId(category.id)
    const { error } = await client.from('finance_categories')
      .update({ is_essential: !category.is_essential })
      .eq('id', category.id)
      .eq('user_id', userId)
    setUpdatingCategoryId('')
    if (error) onError(`Could not update essential category: ${error.message}`)
    else await onCategoryUpdated()
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    const { error } = await client.from('finance_categories').insert({
      user_id: userId,
      name: name.trim(),
      kind,
      parent_id: parentId || null,
      is_essential: kind === 'expense' && isEssential,
    })
    setSaving(false)
    if (error) onError(`Could not create category: ${error.message}`)
    else await onSaved()
  }

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <form className="task-modal finance-modal" onSubmit={(event) => void submit(event)}>
      <div className="modal-heading"><div><span className="eyebrow">CUSTOMIZE</span><h2>Categories</h2></div><button type="button" className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={17} /></button></div>
      <div className="finance-category-list">{categories.map((category) => <div key={category.id}><span>{category.parent_id ? '↳ ' : ''}{category.name}</span><small>{category.kind}{category.is_essential ? ' · essential' : ''}</small>{category.kind === 'expense' && <button type="button" className={`essential-category-toggle ${category.is_essential ? 'selected' : ''}`} onClick={() => void toggleEssential(category)} disabled={saving || Boolean(updatingCategoryId)}>{updatingCategoryId === category.id ? 'Saving…' : category.is_essential ? 'Essential' : 'Mark essential'}</button>}</div>)}</div>
      <label>New category or subcategory<input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Pet care" maxLength={60} required /></label>
      <div className="form-row">
        <label>Type<select value={kind} onChange={(event) => { const nextKind = event.target.value as 'income' | 'expense'; setKind(nextKind); setParentId(''); if (nextKind === 'income') setIsEssential(false) }}><option value="expense">Expense</option><option value="income">Income</option></select></label>
        <label>Parent <span className="optional-label">OPTIONAL</span><select value={parentId} onChange={(event) => setParentId(event.target.value)}><option value="">No parent</option>{categories.filter((category) => category.kind === kind && !category.parent_id).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
      </div>
      {kind === 'expense' && <label className="finance-essential-checkbox"><input type="checkbox" checked={isEssential} onChange={(event) => setIsEssential(event.target.checked)} /> Include in essential expense average</label>}
      <div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose} disabled={saving}>Close</button><button className="button button-primary" disabled={saving}>{saving ? 'Saving…' : 'Add category'}</button></div>
    </form>
  </div>
}
