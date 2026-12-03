const root = document.querySelector('#root')
const identity = document.querySelector('#identity')
const notice = document.querySelector('#notice')
let profile
let workspaceId
let navigation = 0
let section = 'Overview'

const displayType = { income: 'Income', expense: 'Expense', bill: 'Unpaid bill', invoice: 'Unpaid invoice', transfer: 'Transfer' }
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])
const format = (value, currency) => new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(value / 100)
const field = (name, text, type = 'text', attrs = '') =>
  `<label>${text}<input name="${name}" type="${type}" ${attrs} required></label>`
const number = (name, text, value = '') => field(name, text, 'number', `min="0" step="0.01" value="${value}"`)
const moneyInput = (data, key) => Math.round(Number(data.get(key)) * 100)
const today = () => new Date().toISOString().slice(0, 10)

async function api(path, method = 'GET', data) {
  const response = await fetch('/api' + path, {
    method, ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status })
  return result
}

function wireForm(id, handler) {
  const form = document.getElementById(id)
  form?.addEventListener('submit', async (event) => {
    event.preventDefault()
    const button = event.submitter
    if (button) button.disabled = true
    try { notice.textContent = ''; await handler(new FormData(form)) }
    catch (error) { notice.textContent = error.message }
    finally { if (button) button.disabled = false }
  })
}

async function loginScreen(signup = false) {
  identity.innerHTML = ''
  const { allowSignup, pilotInvitation } = await api('/config')
  const heading = signup ? 'Create your account' : 'Sign in'
  root.innerHTML = `<section class="panel signin"><h1>${heading}</h1><form id="auth">
    ${field('email', 'Email', 'email', 'autocomplete="email" maxlength="254"')}
    ${field('password', 'Password', 'password', `minlength="12" maxlength="128" autocomplete="${signup ? 'new-password' : 'current-password'}"`)}
    ${signup && pilotInvitation ? field('inviteCode', 'Pilot invitation code', 'password', 'maxlength="64" autocomplete="off"') : ''}
    <button class="primary">${heading}</button></form>
    ${allowSignup || pilotInvitation ? `<p><button id="auth-toggle" type="button">${signup ? 'Back to sign in' : pilotInvitation ? 'Use pilot invitation' : 'Create an account'}</button></p>` : ''}</section>`
  document.getElementById('auth-toggle')?.addEventListener('click', () => loginScreen(!signup))
  wireForm('auth', async (data) => {
    await api(signup ? '/signup' : '/login', 'POST', Object.fromEntries(data))
    await load()
  })
}

function workspaceForm() {
  return `<section class="panel"><h2>Add a workspace</h2><form id="workspace-form">
    <label>Type<select name="kind">${profile.workspaces.some((w) => w.kind === 'personal') ? '' : '<option value="personal">Personal</option>'}
    <option value="company">Company</option></select></label>
    <label><span id="workspace-name-label">Your preferred name</span><input name="name" maxlength="100" required></label>
    <label>Currency<select name="currency"><option>GBP</option><option>EUR</option><option>USD</option></select></label>
    <button class="primary">Create workspace</button></form></section>`
}

function bindWorkspaceForm() {
  const form = document.getElementById('workspace-form')
  if (!form) return
  function update() {
    const company = form.elements.kind.value === 'company'
    document.getElementById('workspace-name-label').textContent = company ? 'Company name' : 'Your preferred name'
  }
  form.elements.kind.addEventListener('change', update)
  update()
  wireForm('workspace-form', async (data) => {
    workspaceId = (await api('/workspaces', 'POST', Object.fromEntries(data))).id
    section = 'Overview'
    await load()
  })
}

function metrics(data) {
  const { kind, currency } = data.workspace
  const items = kind === 'company'
    ? [['Net cash flow', data.net], ['Cash in', data.income], ['Cash out', data.expense], ['Open invoices', data.invoices]]
    : [['Budget left', data.workspace.budget ? data.left : null], ['Income', data.income], ['Spent', data.expense], ['Unpaid bills', data.bills]]
  return `<div class="metric-grid">${items.map(([label, value]) =>
    `<article class="metric"><small>${label}</small><strong>${value === null ? 'Set a budget' : format(value, currency)}</strong></article>`).join('')}</div>`
}

function entryTable(entries, currency) {
  if (!entries.length) return '<p>No entries yet.</p>'
  return `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Type</th><th>Date</th><th>Amount</th><th>Action</th></tr></thead>
    <tbody>${entries.map((entry) => `<tr><td>${escape(entry.name)}<br><small>${escape(entry.category)}</small></td>
      <td>${displayType[entry.kind]}</td><td>${escape(entry.day)}</td><td>${format(entry.amount, currency)}</td>
      <td>${['bill', 'invoice'].includes(entry.kind) ? `<button data-settle="${entry.id}" type="button">Mark ${entry.kind === 'bill' ? 'paid' : 'received'} today</button>` : ''}
      <button data-remove="${entry.id}" type="button">Delete</button></td></tr>`).join('')}</tbody></table></div>`
}

function entryForm(company, kinds) {
  return `<form id="entry-form"><label>Type<select name="kind">${kinds.map((kind) =>
    `<option value="${kind}">${displayType[kind]}</option>`).join('')}</select></label>
    ${field('name', 'Description', 'text', 'maxlength="100"')}
    ${field('category', 'Category', 'text', 'maxlength="100"')}
    ${number('amount', 'Amount')}${field('day', 'Transaction or due date', 'date', `value="${today()}"`)}
    <button class="primary">Add ${company ? 'company ' : ''}entry</button></form>`
}

function view(data) {
  const { workspace, entries, categories } = data
  const { kind, currency, budget, reserve } = workspace
  const company = kind === 'company'
  if (section === 'Insights') return `<section class="panel"><h2>Saved insights</h2>
    ${data.insights.length ? data.insights.map(({ answer, created }) =>
      `<article><p><strong>${escape(new Date(created).toLocaleDateString())}</strong></p><p>${escape(answer)}</p></article>`).join('')
      : '<p>Save an answer from Ask or iMessage to see it here.</p>'}
    ${data.insights.length ? '<button type="button" id="print-insights">Print or save as PDF</button>' : ''}</section>`
  if (section === 'Accounts') return `<section class="panel"><h2>Bank accounts</h2>
    ${profile.tinkDemoReady ? '<p>Use Demo Bank credentials from Tink Console. This imports a snapshot of booked transactions in the workspace currency for testing.</p><button id="tink-connect">Connect Tink Demo Bank</button> <button id="tink-remove">Remove demo transactions</button>'
      : '<p>Bank linking is pending provider setup. Entries currently come from the records you add here.</p>'}</section>`
  if (section === 'Ask') return `<section class="panel"><h2>Ask Kash8</h2>
    <form id="ask-form">${field('question', company ? 'Try “What was our cash flow?”' : 'Try “How much have I spent this month?”', 'text', 'maxlength="500"')}
    <button class="primary">Ask</button></form><output id="ask-answer" aria-live="polite"></output><button id="save-insight" type="button" hidden>Save insight</button></section>`
  if (section === 'Settings') return `<section class="panel"><h2>${company ? 'Company settings' : 'Budget settings'}</h2>
    <p>Workspace currency: ${currency}.</p><form id="profile-form">
    ${field('name', company ? 'Company name' : 'Your preferred name', 'text',
      `maxlength="100" value="${escape(workspace.name)}"`)}
    <button class="primary">Save name</button></form>${company ? '' : `<form id="settings-form">
    ${number('budget', 'Monthly spending limit', budget / 100)}
    ${number('reserve', 'Cash buffer for purchase checks', reserve / 100)}
    <button class="primary">Save settings</button></form>`}</section>`
  if (section === 'Purchase check') return `<section class="panel"><h2>Can I afford it?</h2>
    <form id="purchase-form">${number('cash', 'Available cash excluding overdraft')}
    ${number('bills', 'Bills still due before your next income')}${number('price', 'Upfront purchase cost')}
    <button class="primary">Check purchase</button></form><output id="answer"></output>
    <p>Budgeting estimate based on your inputs. This is not financial advice.</p></section>`
  if (section === 'Activity' || section === 'Bills' || section === 'Invoices') {
    const types = section === 'Bills' ? ['bill'] : section === 'Invoices' ? ['invoice'] : ['expense', 'income', 'transfer']
    return `<div class="columns"><section class="panel"><h2>${section}</h2>
      ${entryTable(entries.filter((item) => types.includes(item.kind)), currency)}</section>
      <section class="panel"><h2>Add an entry</h2>${entryForm(company, types)}</section></div>`
  }
  return `${metrics(data)}<div class="columns"><section class="panel"><h2>${company ? 'Expenses by category' : 'Spending breakdown'}</h2>
    ${categories.length ? `<ul class="list">${categories.map(({ category, total }) =>
      `<li><span>${escape(category)}</span><strong>${format(total, currency)}</strong></li>`).join('')}</ul>` : '<p>No expenses recorded this month.</p>'}
    </section><section class="panel"><h2>${company ? 'Payables and receivables' : 'Bills and cash buffer'}</h2>
    <ul class="list"><li><span>Unpaid bills</span><strong>${format(data.bills, currency)}</strong></li>
    <li><span>${company ? 'Unpaid invoices' : 'Cash buffer'}</span><strong>${format(company ? data.invoices : reserve, currency)}</strong></li></ul></section></div>
    <section class="panel"><h2>Recent activity</h2>${entryTable(entries.slice(0, 5), currency)}</section>`
}

async function load() {
  try { profile = await api('/me') }
  catch (error) {
    if (error.status === 401) return loginScreen()
    throw error
  }
  if (!workspaceId || !profile.workspaces.some((ws) => ws.id === workspaceId)) workspaceId = profile.workspaces[0]?.id
  identity.innerHTML = '<button id="logout">Sign out</button>'
  document.getElementById('logout').onclick = async () => {
    try { await api('/logout', 'POST'); navigation++; workspaceId = null; await loginScreen() }
    catch (error) { notice.textContent = error.message }
  }
  if (!workspaceId) {
    root.innerHTML = `<div class="signin"><h1>Set up Kash8</h1><p>Start with Personal or Company. You can add the other later.</p>${workspaceForm()}</div>`
    bindWorkspaceForm()
    return
  }
  await dashboard()
}

async function dashboard() {
  const requestId = ++navigation
  const path = '/workspaces/' + workspaceId
  const data = await api(path)
  if (section === 'Insights') data.insights = await api(path + '/insights')
  if (requestId !== navigation) return
  const company = data.workspace.kind === 'company'
  const messagingLabel = profile.messagingChannel === 'imessage' ? 'iMessage' : profile.messagingChannel === 'sms' ? 'SMS' : 'WhatsApp'
  const sections = ['Overview', 'Ask', 'Insights', 'Activity', 'Bills', company ? 'Invoices' : 'Purchase check', 'Accounts', 'Settings']
  if (section !== 'Add' && !sections.includes(section)) section = 'Overview'
  root.innerHTML = `<div class="layout ${data.workspace.kind}">
    <aside><nav aria-label="Workspaces">${profile.workspaces.map((workspace) => `<button data-workspace="${workspace.id}" ${workspace.id === workspaceId ? 'aria-current="page"' : ''}>
    ${escape(workspace.name)}${workspace.kind === 'company' ? ' · Company' : ''}</button>`).join('')}
    <button data-section="Add">Add workspace</button></nav></aside>
    <section><div class="heading"><div><p>${company ? 'Company finances' : 'Personal finances'}</p><h1>${escape(data.workspace.name)}</h1>
    <p>${escape(data.month)} · Manually entered data</p></div>
    ${profile.whatsappReady ? `<button id="whatsapp" class="primary">Link ${messagingLabel}</button>` + (profile.whatsappLinked ? `<button id="unlink">Disconnect ${messagingLabel}</button>` : '') : '<small>Messaging sender pending setup</small>'}</div>
    <nav class="section-nav" aria-label="Workspace navigation">${sections.map((name) =>
      `<button data-section="${name}" ${section === name ? 'aria-current="page"' : ''}>${name}</button>`).join('')}</nav>
    <div id="sms-pairing"></div>${section === 'Add' ? workspaceForm() : view(data)}</section></div>`
  const run = (operation) => async () => {
    try { notice.textContent = ''; await operation() } catch (error) { notice.textContent = error.message }
  }
  root.querySelectorAll('[data-workspace]').forEach((button) => {
    button.onclick = run(async () => { workspaceId = button.dataset.workspace; section = 'Overview'; await dashboard() })
  })
  root.querySelectorAll('[data-section]').forEach((button) => {
    button.onclick = run(async () => { section = button.dataset.section; await dashboard() })
  })
  root.querySelectorAll('[data-settle]').forEach((button) => {
    button.onclick = run(async () => {
      await api(path + '/entries/' + button.dataset.settle, 'PATCH', { settledOn: today() })
      await dashboard()
    })
  })
  root.querySelectorAll('[data-remove]').forEach((button) => {
    button.onclick = run(async () => {
      if (window.confirm('Delete this entry?')) { await api(path + '/entries/' + button.dataset.remove, 'DELETE'); await dashboard() }
    })
  })
  document.getElementById('tink-connect')?.addEventListener('click', run(async () => {
    const { url } = await api(path + '/tink', 'POST')
    window.location.assign(url)
  }))
  document.getElementById('tink-remove')?.addEventListener('click', run(async () => {
    if (!window.confirm('Remove imported Demo Bank transactions from this workspace?')) return
    await api(path + '/tink', 'DELETE')
    await dashboard()
  }))
  const chat = document.getElementById('whatsapp')
  if (chat) chat.onclick = run(async () => {
    const entered = window.prompt(messagingLabel === 'iMessage'
      ? 'Enter your verified mobile number, including country code. Kash8 will send replies about this workspace to that number.'
      : 'Enter your mobile number, including country code.')
    if (entered === null) return
    const phone = entered.trim().replace(/[ +()-]/g, '')
    const { url, code } = await api(path + '/whatsapp', 'POST', { phone })
    if (!code) return window.location.assign(url)
    const pairing = document.getElementById('sms-pairing')
    pairing.innerHTML = `<section class="panel"><h2>Link your phone</h2>
      <p>Copy this one-time code, then text it to Kash8 within five minutes.</p>
      <label>Pairing message<input value="${escape(code)}" readonly></label>
      <a href="${escape(url)}">Open Messages</a></section>`
    pairing.querySelector('input').select()
  })
  const unlink = document.getElementById('unlink')
  if (unlink) unlink.onclick = run(async () => {
    await api('/whatsapp', 'DELETE')
    await load()
  })
  bindWorkspaceForm()
  wireForm('entry-form', async (form) => {
    await api(path + '/entries', 'POST', { ...Object.fromEntries(form), amount: moneyInput(form, 'amount') })
    await dashboard()
  })
  wireForm('profile-form', async (form) => {
    await api(path + '/profile', 'POST', Object.fromEntries(form))
    await load()
  })
  document.getElementById('print-insights')?.addEventListener('click', () => window.print())
  wireForm('ask-form', async (form) => {
    const result = await api(path + '/ask', 'POST', Object.fromEntries(form))
    if (requestId !== navigation) return
    document.getElementById('ask-answer').textContent = result.answer
    const save = document.getElementById('save-insight')
    save.hidden = false
    save.onclick = run(async () => {
      await api(path + '/insights/' + result.id, 'POST')
      save.hidden = true
      notice.textContent = 'Saved to Insights.'
    })
  })
  wireForm('settings-form', async (form) => {
    await api(path + '/settings', 'POST', { budget: moneyInput(form, 'budget'), reserve: moneyInput(form, 'reserve') })
    await dashboard()
  })
  wireForm('purchase-form', async (form) => {
    const result = await api(path + '/purchase', 'POST', { cash: moneyInput(form, 'cash'), bills: moneyInput(form, 'bills'), price: moneyInput(form, 'price') })
    const verdict = { fits: 'Fits your budget', 'at-limit': 'Uses your entire budget', 'over-budget': 'Exceeds your budget' }[result.status]
    document.getElementById('answer').textContent = `${verdict}. Cash left after bills, buffer and purchase: ${format(result.cashHeadroom, data.workspace.currency)}.`
  })
}

async function start() {
  if (window.location.pathname === '/tink/return') {
    const parameters = new URLSearchParams(window.location.search)
    history.replaceState(null, '', '/')
    try {
      const { workspace, imported } = await api('/tink/complete', 'POST', {
        state: parameters.get('state'), code: parameters.get('code'),
      })
      workspaceId = workspace
      section = 'Accounts'
      notice.textContent = `Imported ${imported} Demo Bank transactions.`
    } catch (error) {
      notice.textContent = error.message
    }
  }
  await load()
}
start().catch((error) => { root.textContent = error.message }).finally(() => root.removeAttribute('aria-busy'))
