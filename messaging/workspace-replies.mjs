export function greeting(workspace) {
  const name = workspace.name === 'Personal' && workspace.kind === 'personal' ? '' : workspace.name
  return name ? `Hi ${name}.` : 'Hi there.'
}

export function workspaceReply(summary, message) {
  const { workspace, income, expense, net, bills, invoices, categories } = summary
  const format = (value) => new Intl.NumberFormat('en-GB', {
    style: 'currency', currency: workspace.currency,
  }).format(value / 100)
  const question = message.trim().toLowerCase()
  const range = summary.period ? `In ${summary.month}` : `So far in ${summary.month}`
  const company = workspace.kind === 'company'
  let answer

  if (/\b(profit|margin)\b/.test(question) && company) {
    const cash = income || expense
      ? `For ${summary.month}, your records show ${format(income)} in and ${format(expense)} out, leaving net cash movement of ${format(net)}.`
      : `I can see no cash inflows or outflows recorded for ${summary.month}.`
    answer = 'I’d need complete accounting records to calculate profit. ' + cash
  } else if (/\b(afford|lease|hire|freelancer|runway)\b/.test(question)) {
    answer = company
      ? 'I can help check the cash impact. What’s your available cash, how much will the commitment cost, and when are the payments due? Include payroll, tax and any other bills due before then.'
      : 'Let’s work it out. What’s your available cash, what’s due before you’re next paid, and what would the purchase cost upfront and each month?'
  } else if (!summary.period && /\b(last|previous|today|week|annual|year)\b/.test(question)) {
    answer = 'I can check the current month here. For another date range, open your activity in Kash8 so you can see the individual entries.'
  } else if (company && /\b(fixed|variable)\b/.test(question)) {
    answer = 'I can show what you paid by category. I’d need you to classify each cost as fixed or variable before I could give you a reliable split.'
  } else if (/\b(bills?|invoices?|payables?|receivables?)\b/.test(question)) {
    answer = `Right now, your workspace has ${format(bills)} in unpaid bills${company ? ` and ${format(invoices)} in unpaid invoices` : ''} recorded.`
  } else if (/\b(spend|spent|spending|expenses?|costs?|outgoings?)\b/.test(question)) {
    const matching = categories.filter(({ category }) => {
      const words = category.toLowerCase().trim()
      return words && (' ' + question.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ').includes(' ' + words + ' ')
    })
    const categoryQuestion = /\b(?:on|for|at)\s+(?!this month|the month)/.test(question)
    if (matching.length === 1) {
      answer = `For ${summary.month}, I can see ${format(matching[0].total)} recorded under ${matching[0].category}.`
    } else if (categoryQuestion) {
      answer = 'Which spending category should I check? Use the category name as it appears in your dashboard.'
    } else {
      answer = `${range}, you’ve recorded ${format(expense)} in spending.`
      if (categories.length) answer += ` The biggest category is ${categories[0].category} at ${format(categories[0].total)}.`
    }
  } else if (!company && /\bbudget\b/.test(question) && !summary.period) {
    answer = workspace.budget
      ? summary.left < 0
        ? `You’re ${format(-summary.left)} over the spending limit you set for ${summary.month}.`
        : `You have ${format(summary.left)} left of the ${format(workspace.budget)} spending limit you set for ${summary.month}.`
      : 'Set a monthly spending limit in Settings and I can tell you how much is left.'
  } else if (/\b(summary|cash flow|cashflow|income|cash in|cash out)\b/.test(question)) {
    answer = `${range}, you’ve recorded ${format(income)} coming in and ${format(expense)} going out. That’s ${format(net)} in net cash movement.`
  } else if (/\b(balance|available cash)\b/.test(question)) {
    answer = 'I don’t have a verified bank balance for this workspace. The cash movement in the dashboard only reflects the entries you’ve recorded.'
  } else {
    answer = company
      ? 'I can check cash movement, spending by category or unpaid bills and invoices. What would you like to look at?'
      : 'I can check spending by category, what’s left in your budget or the bills you’ve recorded. What would you like to look at?'
  }
  return `${greeting(workspace)} ${answer} I’m using the records in this workspace.`
}
