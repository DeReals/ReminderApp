import type { AccountKind, MoneyTransaction, TransactionSplit } from './money'

export type GrowthAccount = {
  id: string
  name: string
  kind: AccountKind
  opening_balance_cents: number
  created_at?: string
}

export type GrowthTransaction = MoneyTransaction & {
  transaction_date: string
  category_id: string | null
  split_lines: TransactionSplit[]
}

export type SweepRule = {
  id: string
  name: string
  source_account_id: string
  destination_account_id: string
  threshold_balance_cents: number
  sweep_mode: 'excess' | 'fixed'
  fixed_amount_cents: number | null
  active: boolean
  created_at?: string
}

export type SweepSuggestion = {
  ruleId: string
  ruleName: string
  sourceAccountId: string
  destinationAccountId: string
  amountCents: number
}

export type AllocationPercentages = {
  debt: number
  emergency: number
  investing: number
}

function addCents(left: number, right: number) {
  const total = left + right
  if (!Number.isSafeInteger(total)) throw new RangeError('Growth totals exceed the safe integer range.')
  return total
}

function monthKey(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

function monthEndDate(month: string) {
  const [year, value] = month.split('-').map(Number)
  return new Date(Date.UTC(year, value, 0)).toISOString().slice(0, 10)
}

function previousMonth(month: string, offset: number) {
  const [year, value] = month.split('-').map(Number)
  return monthKey(new Date(Date.UTC(year, value - 1 - offset, 1)))
}

export function calculateEssentialMonthlyAverage(
  transactions: GrowthTransaction[],
  essentialCategoryIds: string[],
  currentMonth: string,
) {
  const months = [1, 2, 3].map((offset) => previousMonth(currentMonth, offset))
  const monthSet = new Set(months)
  const essentialIds = new Set(essentialCategoryIds)
  const totals = new Map(months.map((month) => [month, 0]))
  const observedMonths = new Set<string>()
  for (const transaction of transactions) {
    const transactionMonth = transaction.transaction_date.slice(0, 7)
    if (transaction.kind !== 'expense' || !monthSet.has(transactionMonth)) continue
    observedMonths.add(transactionMonth)
    if (transaction.split_lines?.length) {
      for (const split of transaction.split_lines) {
        if (essentialIds.has(split.category_id)) {
          totals.set(transactionMonth, addCents(totals.get(transactionMonth) ?? 0, split.amount_cents))
        }
      }
    } else if (transaction.category_id && essentialIds.has(transaction.category_id)) {
      totals.set(transactionMonth, addCents(totals.get(transactionMonth) ?? 0, transaction.amount_cents))
    }
  }
  const historyMonths = observedMonths.size
  const totalCents = [...totals.values()].reduce(addCents, 0)
  const averageMonthlyCents = historyMonths
    ? Number((BigInt(totalCents) + BigInt(Math.floor(historyMonths / 2))) / BigInt(historyMonths))
    : 0
  return {
    averageMonthlyCents,
    historyMonths,
    totalCents,
  }
}

export function calculateEmergencyFundMonths(savingsCents: number, averageEssentialMonthlyCents: number) {
  if (!Number.isSafeInteger(savingsCents) || savingsCents < 0
    || !Number.isSafeInteger(averageEssentialMonthlyCents) || averageEssentialMonthlyCents < 0) {
    throw new RangeError('Emergency fund calculations require non-negative integer cents.')
  }
  if (averageEssentialMonthlyCents === 0) return null
  const tenths = BigInt(savingsCents) * 10n / BigInt(averageEssentialMonthlyCents)
  if (tenths > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Emergency fund coverage exceeds the safe integer range.')
  return Number(tenths)
}

export function allocateSurplusCents(surplusCents: number, percentages: AllocationPercentages) {
  if (!Number.isSafeInteger(surplusCents) || surplusCents < 0
    || Object.values(percentages).some((value) => !Number.isInteger(value) || value < 0 || value > 100)
    || percentages.debt + percentages.emergency + percentages.investing !== 100) {
    throw new RangeError('Surplus allocation needs non-negative cents and percentages totaling 100.')
  }
  const total = BigInt(surplusCents)
  const debtCents = Number(total * BigInt(percentages.debt) / 100n)
  const emergencyCents = Number(total * BigInt(percentages.emergency) / 100n)
  const investingCents = surplusCents - debtCents - emergencyCents
  return { debtCents, emergencyCents, investingCents }
}

export function findIdleCash(
  accounts: GrowthAccount[],
  balances: Map<string, number>,
  thresholdCents: number,
) {
  if (!Number.isSafeInteger(thresholdCents) || thresholdCents < 0) {
    throw new RangeError('Idle cash thresholds must be non-negative integer cents.')
  }
  return accounts
    .filter((account) => ['checking', 'savings', 'cash'].includes(account.kind))
    .flatMap((account) => {
      const balanceCents = balances.get(account.id) ?? 0
      const idleCents = Math.max(0, balanceCents - thresholdCents)
      return idleCents > 0 ? [{ accountId: account.id, name: account.name, balanceCents, idleCents }] : []
    })
    .sort((left, right) => right.idleCents - left.idleCents)
}

export function evaluateSweepRules(rules: SweepRule[], balances: Map<string, number>): SweepSuggestion[] {
  const projected = new Map(balances)
  const suggestions: SweepSuggestion[] = []
  for (const rule of rules) {
    if (!Number.isSafeInteger(rule.threshold_balance_cents) || rule.threshold_balance_cents < 0
      || (rule.sweep_mode === 'fixed'
        && (rule.fixed_amount_cents === null
          || !Number.isSafeInteger(rule.fixed_amount_cents)
          || rule.fixed_amount_cents <= 0))) {
      throw new RangeError('Sweep rules must use non-negative thresholds and positive fixed amounts.')
    }
    if (!rule.active || rule.source_account_id === rule.destination_account_id) continue
    const sourceBalance = projected.get(rule.source_account_id) ?? 0
    const availableCents = Math.max(0, sourceBalance - rule.threshold_balance_cents)
    const amountCents = rule.sweep_mode === 'excess'
      ? availableCents
      : Math.min(availableCents, rule.fixed_amount_cents ?? 0)
    if (amountCents <= 0) continue
    suggestions.push({
      ruleId: rule.id,
      ruleName: rule.name,
      sourceAccountId: rule.source_account_id,
      destinationAccountId: rule.destination_account_id,
      amountCents,
    })
    projected.set(rule.source_account_id, addCents(sourceBalance, -amountCents))
    projected.set(rule.destination_account_id, addCents(projected.get(rule.destination_account_id) ?? 0, amountCents))
  }
  return suggestions
}

export function buildNetWorthTrend(
  accounts: GrowthAccount[],
  transactions: GrowthTransaction[],
  asOfDate: string,
  monthCount = 6,
) {
  const currentMonth = asOfDate.slice(0, 7)
  const months = Array.from({ length: monthCount }, (_, index) => previousMonth(currentMonth, monthCount - index - 1))
  return months.map((month) => {
    const cutoff = month === currentMonth ? asOfDate : monthEndDate(month)
    const accountsAtCutoff = accounts.filter((account) =>
      !account.created_at || account.created_at.slice(0, 10) <= cutoff)
    const createdDates = new Map(accounts.map((account) => [account.id, account.created_at?.slice(0, 10) ?? '']))
    const balances = new Map(accountsAtCutoff.map((account) => [account.id, account.opening_balance_cents]))
    for (const transaction of transactions) {
      if (transaction.transaction_date > cutoff) continue
      if (createdDates.get(transaction.account_id)
        && createdDates.get(transaction.account_id)! > transaction.transaction_date) continue
      if (transaction.kind === 'transfer') {
        balances.set(transaction.account_id, addCents(balances.get(transaction.account_id) ?? 0, -transaction.amount_cents))
        if (transaction.transfer_account_id
          && (!createdDates.get(transaction.transfer_account_id)
            || createdDates.get(transaction.transfer_account_id)! <= transaction.transaction_date)) {
          balances.set(transaction.transfer_account_id, addCents(balances.get(transaction.transfer_account_id) ?? 0, transaction.amount_cents))
        }
      } else {
        const change = transaction.kind === 'income' ? transaction.amount_cents : -transaction.amount_cents
        balances.set(transaction.account_id, addCents(balances.get(transaction.account_id) ?? 0, change))
      }
    }
    let assetsCents = 0
    let liabilitiesCents = 0
    for (const balance of balances.values()) {
      if (balance >= 0) assetsCents = addCents(assetsCents, balance)
      else liabilitiesCents = addCents(liabilitiesCents, -balance)
    }
    return {
      month,
      assetsCents,
      liabilitiesCents,
      netWorthCents: addCents(assetsCents, -liabilitiesCents),
    }
  })
}
