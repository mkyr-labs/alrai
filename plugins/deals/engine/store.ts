import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { database, DatabaseLogError, id, localDay, now, pathIn, save, transaction } from '@alrai/kit'
import { displayDate } from '@alrai/kit/day'
import {
  amount, clientFields, closed, date, DealsError, decimal, dueRows, duplicateGroups, matchName, pipeline, price, stage, text,
  type Change, type Client, type ClientRow, type Deal, type DealRow, type Entry, type Interaction, type Request,
} from './fields.ts'

const file = 'deals/deals.sqlite'
type Choice = ClientRow & { clue?: string }
const choiceName = (c: Choice) => c.clue ? c.name + ' · ' + c.clue : c.name
const startsWithName = (c: ClientRow, name: string) => (matchName(c.name) + ' ').startsWith(name + ' ')
// A search can ignore accents or match a first name. Proposals need the full name.
const fullName = (name: string) => name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase()

export function withDeals<T>(home: string, readOnly: boolean, run: (store: Store) => T, purge = false) {
  let db: DatabaseSync | undefined
  try {
    const at = now(home)
    if (readOnly) {
      // database() creates a missing folder or file. A read must do neither.
      const path = pathIn(home, file)
      if (existsSync(path)) {
        db = new DatabaseSync(path, { readOnly: true })
        db.exec('PRAGMA busy_timeout=5000; BEGIN')
        // The first write creates all tables together. A rejected first change
        // rolls them back but can leave the SQLite file behind.
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='clients'").get())
          return run(new Store(home, undefined, at))
      }
      return run(new Store(home, db, at))
    }
    const writer = database(home, file)
    db = writer
    return transaction(writer, () => {
      writer.exec(`CREATE TABLE IF NOT EXISTS clients(
        id TEXT PRIMARY KEY, version INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, deletedAt TEXT,
        name TEXT NOT NULL, kind TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, notes TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS deals(
        id TEXT PRIMARY KEY, version INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, deletedAt TEXT,
        client TEXT NOT NULL REFERENCES clients, title TEXT NOT NULL, stage TEXT NOT NULL, stageSince TEXT NOT NULL,
        valueMinor TEXT NOT NULL, currency TEXT NOT NULL, deliverBy TEXT NOT NULL, paymentDue TEXT NOT NULL, followUp TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS interactions(
        id TEXT PRIMARY KEY, version INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, deletedAt TEXT,
        client TEXT NOT NULL REFERENCES clients, note TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS byClient ON deals(client);
        CREATE INDEX IF NOT EXISTS timeline ON interactions(client,createdAt);
        CREATE TABLE IF NOT EXISTS client_followups(client TEXT PRIMARY KEY REFERENCES clients, day TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS preferences(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, proposal TEXT NOT NULL);`)
      return run(new Store(home, writer, at))
    }, purge)
  } catch (error) {
    if (error instanceof DealsError || error instanceof DatabaseLogError) throw error
    throw new DealsError('Deals & clients could not finish. Check your data folder and clock, then try again.')
  } finally { db?.close() }
}

const tables = { c: 'clients', d: 'deals', i: 'interactions' } as const
function table(key: string) {
  const prefix = key[0]
  if (prefix !== 'c' && prefix !== 'd' && prefix !== 'i') throw new DealsError('Check the ID and try again.')
  return tables[prefix]
}

function checkVersion(row: Entry, version?: number) {
  if (version !== undefined && version !== row.version)
    throw new DealsError('This record changed. Read the latest version and try again.')
}

function followDate(stage: Deal['stage'], day: string) {
  if (day && closed(stage)) throw new DealsError('Reopen this deal before setting a follow-up.')
  return date(day)
}

const exportSummary = 'Save CSV files in a new export folder under Alrai → deals on this PC. These files contain contact details and notes.'
type Export = { folder: string, file: string, clientsFile: string, interactionsFile: string, count: number, message: string }
type Plan = Pick<Request, 'change' | 'summary' | 'newClient' | 'restoreClient'> & {
  unchanged?: true, apply: () => Entry | Export
}
type DealMode = 'direct' | 'proposal' | 'restore-client'

function csv<T>(rows: T[], keys: (keyof T & string)[]) {
  function cell(value: unknown) {
    let s = String(value)
    // Keep spreadsheet formulas inert, including in an interaction pasted from elsewhere.
    const phone = /\d/.test(s) && /^[+\d ()\[\]-]+$/.test(s)
    if (!phone && /^\s*[=+@-]/u.test(s)) s = "'" + s
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s
  }
  // Excel uses the UTF-8 marker to recognize accented names when opening a CSV.
  return '\ufeff' + [keys.join(','), ...rows.map(row => keys.map(k => cell(row[k])).join(','))].join('\r\n') + '\r\n'
}

// Reserve space for IDs, counts and group headings in the 16,000-character
// chat response. Keep whole records, including JSON escaping.
function takeWhole<T>(rows: T[], limit: number, budget: number) {
  const selected: T[] = []
  for (const row of rows) {
    budget -= JSON.stringify(row).length + 1
    if (budget < 0 || selected.length === limit) break
    selected.push(row)
  }
  return selected
}

class Store {
  private home
  private source
  private at
  private names?: Map<string, { active: string[], trash: string[] }>
  readonly today

  constructor(home: string, db: DatabaseSync | undefined, at: string) {
    this.home = home
    this.source = db
    this.at = at
    this.today = localDay(at)
  }

  private get db() {
    if (!this.source) throw new DealsError('No deals or clients yet.')
    return this.source
  }

  private rows<T>(sql: string, ...args: string[]) {
    return (this.source?.prepare(sql).all(...args) ?? []) as unknown as T[]
  }

  private hasTable(name: string) {
    return this.rows("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", name).length > 0
  }

  private clientDate() {
    return this.hasTable('client_followups')
      ? "COALESCE((SELECT day FROM client_followups WHERE client=clients.id),'') AS followUp" : "'' AS followUp"
  }

  private saveClientDate(client: string, day: string) {
    if (day) this.db.prepare('INSERT OR REPLACE INTO client_followups VALUES (?,?)').run(client, day)
    else this.db.prepare('DELETE FROM client_followups WHERE client=?').run(client)
  }

  private rememberCurrency(currency?: string) {
    if (currency) this.db.prepare("INSERT OR REPLACE INTO preferences VALUES ('currency',?)").run(currency)
  }

  clients(query = '') {
    const filter = matchName(text(query, 'the client name', 200, true))
    return this.rows<ClientRow>(`SELECT id,version,name,kind,${this.clientDate()} FROM clients
      WHERE deletedAt IS NULL ORDER BY name COLLATE NOCASE,rowid`)
      .filter(row => matchName(row.name).includes(filter))
  }

  dueClients(clients = this.clients()) {
    return dueRows(clients, this.today)
  }

  directory() {
    const clients = this.clients()
    // Keep contact hints local to the picker and trash.
    const hint = this.source?.prepare(`SELECT COALESCE(NULLIF(email,''), (SELECT title FROM deals
      WHERE client=clients.id AND deletedAt IS NULL ORDER BY rowid DESC LIMIT 1),phone) AS hint FROM clients WHERE id=?`)
    for (const group of duplicateGroups(clients, c => matchName(c.name))) {
      for (const c of group) c.hint = String(hint!.get(c.id)!.hint)
    }
    const saved = this.hasTable('preferences')
      ? this.rows<{ value: string }>("SELECT value FROM preferences WHERE key='currency'")[0]?.value : ''
    const currency = saved || this.rows<{ currency: string }>(
      "SELECT currency FROM deals WHERE currency<>'' ORDER BY rowid DESC LIMIT 1")[0]?.currency || ''
    return { clients, currency }
  }

  // Use one stable order and the same public clues in the question, ID lookup
  // and approval. The local picker's contact hint must never enter chat.
  private chatClients() {
    const clients: Choice[] = this.clients()
    const latest = this.source?.prepare(`SELECT title FROM deals
      WHERE client=? AND deletedAt IS NULL ORDER BY rowid DESC LIMIT 1`)
    for (const group of duplicateGroups(clients, c => matchName(c.name).split(' ')[0]!)) {
      for (const c of group) {
        const title = latest?.get(c.id)?.title
        c.clue = typeof title === 'string' ? title : c.followUp ? 'follow up ' + displayDate(c.followUp, this.today)
          : c.kind || 'no deals yet'
      }
      for (const same of duplicateGroups(group, c => matchName(choiceName(c)))) {
        same.forEach((c, i) => { c.clue += ' (' + (i + 1) + ')' })
      }
    }
    return clients
  }

  // The hub polls pending requests. Read names once per transaction, including
  // clients in Trash so approval can't create a second copy of one of them.
  private named(name: string) {
    if (!this.names) {
      this.names = new Map()
      for (const row of this.rows<Client>('SELECT id,name,deletedAt FROM clients')) {
        const key = fullName(row.name)
        const group = this.names.get(key) ?? { active: [] as string[], trash: [] as string[] }
        if (row.deletedAt) group.trash.push(row.id)
        else group.active.push(row.id)
        this.names.set(key, group)
      }
    }
    return this.names.get(fullName(name))
  }

  private proposedClient(name: string): Client | undefined {
    const matches = this.named(name)
    if (!matches) return
    if (matches.active.length > 1) throw new DealsError('Several clients have this name. Update the right one in Clients.')
    if (matches.active.length) return this.client(matches.active[0]!)
    if (matches.trash.length > 1) throw new DealsError('Several clients in Trash have this name. Restore the right one first.')
    return this.client(matches.trash[0]!, 'restore-client')
  }

  private client(reference: string, mode?: 'search' | 'restore-client'): Client
  private client(reference: string, mode: DealMode): Client | undefined
  private client(reference: string, mode: 'search' | DealMode = 'search') {
    const raw = text(reference, 'the client ID or name')
    const ref = raw.replace(/^deals:/, '')
    // Missing IDs must never become client names.
    const byId = mode === 'search' ? /^c[a-f0-9]{32}$/.test(ref) : raw !== ref || /^[a-z][a-f0-9]{32}$/i.test(ref)
    let key = ref
    if (!byId) {
      const name = mode === 'search' ? matchName(ref) : fullName(ref)
      const rows = this.chatClients().filter(row => mode === 'search' ? startsWithName(row, name) : fullName(row.name) === name)
      if (rows.length > 1) {
        const choices = takeWhole(rows, 10, 3400).map((c, i) => (i + 1) + '. ' + choiceName(c))
        if (rows.length > choices.length) choices.push('And ' + (rows.length - choices.length) + ' more. Try a longer name.')
        throw new DealsError('Which client?\n' + choices.join('\n'))
      }
      if (!rows.length && mode === 'proposal') return this.proposedClient(name)
      key = rows[0]?.id ?? ''
    }
    const row = this.rows<Client>(`SELECT *,${this.clientDate()} FROM clients WHERE id=?`, key)[0]
    if (!row || Boolean(row.deletedAt) !== (mode === 'restore-client'))
      throw new DealsError('Client not found. Check the name in Clients.')
    return row
  }

  private label(row: Entry) {
    const key = 'client' in row ? row.client : row.id
    const owner: Choice = this.chatClients().find(c => c.id === key)
      ?? this.rows<ClientRow>('SELECT name,kind FROM clients WHERE id=?', key)[0]!
    const client = choiceName(owner)
    if ('title' in row) return row.title + ' · ' + (owner.clue === row.title ? owner.name : client)
    if ('note' in row) return client + ' · ' + row.note
    return !owner.clue && owner.kind ? client + ' · ' + owner.kind : client
  }

  detail(ref: string) {
    const client = this.client(ref)
    return { ...client, deals: this.deals(client.id),
      timeline: this.rows<Interaction>(`SELECT * FROM interactions WHERE client=? AND deletedAt IS NULL
        ORDER BY createdAt DESC,rowid DESC`, client.id) }
  }

  contact(ref: string, field: 'email' | 'phone') {
    if (field !== 'email' && field !== 'phone') throw new DealsError('Choose email or phone.')
    const client = this.client(ref)
    return field === 'email' ? { email: client.email } : { phone: client.phone }
  }

  deals(client?: string) {
    return this.rows<DealRow>(`SELECT d.*,c.name AS clientName FROM deals d JOIN clients c ON c.id=d.client
      WHERE d.deletedAt IS NULL AND c.deletedAt IS NULL AND (?='' OR d.client=?)
      ORDER BY d.stage IN ('paid','lost'), d.rowid`, client ?? '', client ?? '')
      // Older versions allowed follow-ups to survive closing the deal.
      .map(d => closed(d.stage) && d.followUp ? { ...d, followUp: '' } : d)
  }

  due(rows = this.deals()) {
    return dueRows(rows, this.today)
  }

  // Names and titles identify deals in chat. Keep contact fields, notes and
  // timeline entries out of the overview, even when filtered to one client.
  overview(client?: string, query = '', view = 'open') {
    if (!['open', 'due', 'paid', 'lost', 'all'].includes(view)) throw new DealsError('Choose open, due, paid, lost or all.')
    const key = client === undefined ? undefined : this.client(client).id
    const filter = matchName(text(query, 'the search', 200, true))
    const matches = this.deals(key).reverse().filter(d =>
      (view === 'all' || (view === 'open' || view === 'due' ? !closed(d.stage) : d.stage === view)) &&
      matchName(d.title + ' ' + d.clientName).includes(filter))
    const urgent = this.due(matches)
    const dueIds = new Set(urgent.map(d => d.id))
    const rows = view === 'due' ? urgent : [...urgent, ...matches.filter(d => !dueIds.has(d.id))]
    const owners = new Set(rows.map(d => d.client))
    const people = this.chatClients().filter(c => (!key || c.id === key) &&
      (owners.has(c.id) || (view !== 'paid' && view !== 'lost' && matchName(c.name).includes(filter))))
    const dueClients = this.dueClients(people.filter(c => !filter || matchName(c.name).includes(filter)))
    const duePeople = new Set(dueClients.map(c => c.id))
    // Keep name matches in question order ahead of substring and title hits.
    // An overdue reminder must never move Sam #2 into Sam #1's position.
    const contacts = view === 'due' ? dueClients : filter
      ? [...people.filter(c => startsWithName(c, filter)), ...people.filter(c => !startsWithName(c, filter))]
      : people
    const clients = takeWhole(contacts, 12, 3400)
    const selected = takeWhole(rows, 16, 8000)
    const shown = new Set(selected.map(d => d.id))
    let remainingTotals = 0
    let budget = 2200
    // Totals cover all matching deals, even when only some records fit.
    const groups = pipeline(rows).filter(group => group.deals.length).map(group => {
      const amounts = group.totals.map(total => ({ ...total, amount: amount(total) }))
      const totals = takeWhole(amounts, amounts.length, budget)
      budget -= JSON.stringify(totals).length
      remainingTotals += amounts.length - totals.length
      const deals = group.deals.filter(d => shown.has(d.id)).map(deal => {
        const { id, title, client, clientName, version, stage, valueMinor, currency, deliverBy, paymentDue, followUp } = deal
        return { id, title, client, clientName, version, stage, valueMinor, currency,
          amount: amount(deal), deliverBy, paymentDue, followUp }
      })
      return { stage: group.stage, count: group.deals.length, totals, deals }
    })
    const due = [...clients.filter(c => duePeople.has(c.id)), ...selected.filter(d => dueIds.has(d.id))].map(d => d.id)
    return { today: this.today, due, dueCount: urgent.length + dueClients.length, clients, pipeline: groups,
      remaining: { deals: rows.length - selected.length, clients: contacts.length - clients.length, totals: remainingTotals } }
  }

  trash() {
    const clients = this.rows<Client & { latest: string, dealCount: number }>(`SELECT *,${this.clientDate()},
      (SELECT count(*) FROM deals WHERE client=clients.id) AS dealCount,
      (SELECT title FROM deals WHERE client=clients.id ORDER BY rowid DESC LIMIT 1) AS latest
      FROM clients WHERE deletedAt IS NOT NULL`)
    const deals = this.rows<DealRow>(`SELECT d.*,c.name AS clientName FROM deals d JOIN clients c ON c.id=d.client
      WHERE d.deletedAt IS NOT NULL`)
    const notes = this.rows<Interaction & { clientName: string }>(`SELECT i.*,c.name AS clientName FROM interactions i
      JOIN clients c ON c.id=i.client WHERE i.deletedAt IS NOT NULL`)
    return [...clients, ...deals, ...notes].sort((a, b) => b.deletedAt!.localeCompare(a.deletedAt!))
  }

  purge(key: string, version?: number, dealCount?: number) {
    const source = table(key)
    const row = this.rows<Entry>('SELECT * FROM ' + source + ' WHERE id=?', key)[0]
    if (!row?.deletedAt) throw new DealsError('Move it to Trash first.')
    checkVersion(row, version)
    if (source === 'clients') {
      // The write transaction protects this count and the entire cascade.
      if (this.hasDeals(key)) throw new DealsError('Move the active deals to Trash first.')
      const count = this.db.prepare('SELECT count(*) AS total FROM deals WHERE client=?').get(key)!.total
      if (dealCount !== undefined && count !== dealCount)
        throw new DealsError('The deals in Trash changed. Cancel and review this client again.')
      this.db.prepare(`DELETE FROM requests WHERE json_extract(proposal,'$.change.client')=?
        OR json_extract(proposal,'$.change.id') IN (SELECT id FROM deals WHERE client=?
          UNION ALL SELECT id FROM interactions WHERE client=?)`).run(key, key, key)
      this.db.prepare('DELETE FROM client_followups WHERE client=?').run(key)
      // Interactions belong to the client, never to an individual deal.
      this.db.prepare('DELETE FROM interactions WHERE client=?').run(key)
      this.db.prepare('DELETE FROM deals WHERE client=? AND deletedAt IS NOT NULL').run(key)
    }
    this.db.prepare("DELETE FROM requests WHERE json_extract(proposal,'$.change.id')=?").run(key)
    this.db.prepare('DELETE FROM ' + source + ' WHERE id=? AND deletedAt IS NOT NULL').run(key)
    return { purged: key }
  }

  private record(key: string, deleted = false) {
    const fields = table(key) === 'clients' ? '*,' + this.clientDate() : '*'
    const row = this.rows<Entry>('SELECT ' + fields + ' FROM ' + table(key) + ' WHERE id=?', key)[0]
    if (!row || Boolean(row.deletedAt) !== deleted) throw new DealsError('Record not found. Check the ID or look in the trash.')
    return row
  }

  private hasDeals(client: string) {
    return this.rows('SELECT 1 FROM deals WHERE client=? AND deletedAt IS NULL LIMIT 1', client).length > 0
  }

  private activeClient(client: string) {
    return this.rows('SELECT 1 FROM clients WHERE id=? AND deletedAt IS NULL', client).length > 0
  }

  // Column names come only from the fixed field sets below. Bind every value.
  private insert(prefix: keyof typeof tables, fields: Record<string, string>) {
    const key = id(prefix)
    const columns = Object.keys(fields)
    this.db.prepare(`INSERT INTO ${tables[prefix]} (id,version,createdAt,updatedAt,${columns.join(',')})
      VALUES (?,1,?,?,${columns.map(() => '?').join(',')})`).run(key, this.at, this.at, ...Object.values(fields))
    return this.record(key)
  }

  private update(row: Entry, fields: Record<string, string | null>) {
    const assignments = Object.keys(fields).map(column => ',' + column + '=?').join('')
    this.db.prepare(`UPDATE ${table(row.id)} SET version=version+1,updatedAt=?${assignments} WHERE id=? AND version=?`)
      .run(this.at, ...Object.values(fields), row.id, row.version)
    return this.record(row.id, Boolean(fields.deletedAt))
  }

  private export() {
    const clients = this.rows<Client>(`SELECT *,${this.clientDate()} FROM clients WHERE deletedAt IS NULL ORDER BY rowid`)
    const deals = this.deals().map(deal => ({ ...deal, value: decimal(deal) }))
    const interactions = this.rows<Interaction & { clientName: string }>(`SELECT i.*,c.name AS clientName FROM interactions i JOIN clients c ON c.id=i.client
      WHERE i.deletedAt IS NULL AND c.deletedAt IS NULL ORDER BY i.createdAt,i.rowid`)
    const base = 'deals/export-' + this.today
    let folder = base
    for (let n = 2; existsSync(pathIn(this.home, folder)); n++) folder = base + '-' + n
    const temp = pathIn(this.home, folder + '-' + id('') + '.tmp')
    // Publish the three files together. Never replace an earlier export.
    mkdirSync(temp)
    try {
      save(pathIn(temp, 'clients.csv'), csv(clients, ['id', 'name', 'kind', 'email', 'phone', 'notes', 'followUp', 'createdAt', 'updatedAt']))
      save(pathIn(temp, 'deals.csv'), csv(deals, ['id', 'client', 'clientName', 'title', 'stage', 'value', 'currency', 'valueMinor',
        'deliverBy', 'paymentDue', 'followUp', 'stageSince', 'createdAt', 'updatedAt']))
      save(pathIn(temp, 'interactions.csv'), csv(interactions, ['id', 'client', 'clientName', 'note', 'createdAt', 'updatedAt']))
      renameSync(temp, pathIn(this.home, folder))
    } catch (error) {
      rmSync(temp, { recursive: true, force: true })
      throw error
    }
    return { folder, file: folder + '/deals.csv', clientsFile: folder + '/clients.csv', interactionsFile: folder + '/interactions.csv',
      count: deals.length, message: 'Saved CSV files to ' + folder + '. These files contain contact details and notes.' }
  }

  private saveClient({ followUp, ...fields }: ReturnType<typeof clientFields>, before?: Client) {
    const client = before ? this.update(before, { ...fields, deletedAt: null }) : this.insert('c', fields)
    this.saveClientDate(client.id, followUp)
    return { ...client, followUp }
  }

  // Replace the card in the same transaction. A click on the old preview
  // must never approve a different action, even in another open window.
  private reofferRequests(client: Client, updatedVersion?: number) {
    this.names = undefined
    const rows = this.rows<{ proposal: string }>(`SELECT proposal FROM requests
      WHERE json_extract(proposal,'$.change.command') IN ('client-add','client-edit','add')`)
    for (const row of rows) {
      const request = JSON.parse(row.proposal) as Request
      const previous = request.change
      let plan: Plan
      if (previous.command === 'add') {
        if (request.newClient ? fullName(previous.client) !== fullName(client.name) : previous.client !== client.id) continue
        // Approving contact details can leave a second deal waiting. Refresh
        // only deals that were current before this update, never older edits.
        if (!request.newClient && !request.restoreClient &&
            (updatedVersion === undefined || previous.version !== updatedVersion)) continue
        plan = this.prepare({ ...previous, client: client.id, version: client.version })
      } else if (previous.command === 'client-add' || previous.command === 'client-edit') {
        if (previous.command === 'client-edit' ? previous.id !== client.id : fullName(previous.name) !== fullName(client.name)) continue
        const update = previous.command === 'client-edit' && !request.restoreClient
        if (update && (updatedVersion === undefined || previous.version !== updatedVersion)) continue
        try {
          plan = this.prepare({ ...previous, command: 'client-add', name: client.name }, 'proposal')
        } catch (error) {
          // A namesake or an overlong combined note leaves this card stale.
          // It must not block the separate request the member just approved.
          if (error instanceof DealsError) continue
          throw error
        }
        // The same update may have been requested in two turns. Retire a
        // satisfied request, but leave a conflicting edit out of date.
        if (plan.unchanged) {
          this.take(request.id)
          continue
        }
        if (update) continue
      } else continue
      const next = { ...request, id: id('r'), change: plan.change, summary: plan.summary, newClient: undefined, restoreClient: undefined }
      this.db.prepare('UPDATE requests SET id=?, proposal=? WHERE id=?').run(next.id, JSON.stringify(next), request.id)
    }
  }

  // Preview and execution use the same validated fields. Capture the selected
  // ID and version now, so a later approval cannot resolve a name differently.
  prepare(input: Change, mode: DealMode = 'direct'): Plan {
    if (input.command === 'export') return { change: input, summary: exportSummary, apply: () => this.export() }
    const when = (day: string) => day ? displayDate(day, this.today) : 'none'
    const changed = (field: string, from: string, to: string) => from === to ? '' : field + ' ' + from + ' → ' + to

    if (input.command === 'client-add' || input.command === 'client-edit') {
      const before = input.command === 'client-edit' ? this.client(input.id, mode === 'restore-client' ? mode : 'search')
        : mode === 'proposal' ? this.proposedClient(text(input.name, 'the client name')) : undefined
      if (before && input.command === 'client-edit') checkVersion(before, input.version)
      if (before && mode !== 'direct') {
        // Pin the reviewed client. Chat can add details, never clear omitted
        // fields or replace the client's existing notes.
        const change: Change = { ...input, command: 'client-edit', id: before.id, version: before.version, name: before.name }
        const fields = clientFields(change)
        const note = fields.notes === before.notes ? '' : fields.notes
        const saved = clientFields({
          name: before.name, kind: fields.kind || before.kind, followUp: fields.followUp || before.followUp,
          email: fields.email || before.email, phone: fields.phone || before.phone,
          notes: [before.notes, note].filter(Boolean).join('\n'),
        })
        const kind = (value: string) => value ? value[0]!.toUpperCase() + value.slice(1) : '(none)'
        const followUp = (day: string) => day ? when(day) : '(none)'
        const details = [
          changed('Type', kind(before.kind), kind(saved.kind)),
          changed('Email', before.email || '(none)', saved.email || '(none)'),
          changed('Phone', before.phone || '(none)', saved.phone || '(none)'),
          changed('Follow-up', followUp(before.followUp), followUp(saved.followUp)),
          note && 'Add note: ' + note,
        ].filter(Boolean)
        const restoreClient = before.deletedAt ? true : undefined
        if (!restoreClient && !details.length) return {
          change, unchanged: true, summary: before.name + ' is already a client. Nothing to change.', apply: () => before,
        }
        const heading = (restoreClient ? 'Restore client: ' : 'Update client ') + before.name
        return { change, restoreClient, summary: [heading, ...details].join(' · '), apply: () => {
          const client = this.saveClient(saved, before)
          if ('name' in client) this.reofferRequests(client, restoreClient ? undefined : before.version)
          return client
        } }
      }

      const fields = clientFields({ ...before, ...input })
      const summary = before ? 'Edit client ' + this.label(before) : [
        'Add client ' + fields.name, fields.kind, fields.email && 'Email ' + fields.email,
        fields.phone && 'Phone ' + fields.phone, fields.notes && 'Notes ' + fields.notes,
        fields.followUp && 'Follow up ' + when(fields.followUp),
      ].filter(Boolean).join(' · ')
      return { change: input, summary, newClient: mode === 'proposal' ? true : undefined, apply: () => {
        const client = this.saveClient(fields, before)
        if ('name' in client && (!before || fullName(before.name) !== fullName(client.name))) this.reofferRequests(client)
        return client
      } }
    }

    if (input.command === 'log') {
      const client = this.client(input.client)
      checkVersion(client, input.version)
      const change = { ...input, client: client.id, version: client.version }
      const note = text(input.note, 'the interaction', 5000)
      return { change, summary: 'Log for ' + this.label(client) + ' · ' + note,
        apply: () => this.insert('i', { client: client.id, note }) }
    }

    if (input.command === 'add') {
      const client = this.client(input.client, mode === 'proposal' && input.version !== undefined ? 'direct' : mode)
      if (client) checkVersion(client, input.version)
      const change = client ? { ...input, client: client.id, version: client.version } : { ...input, client: input.client.trim() }
      const initial = stage(input.stage ?? 'lead')
      if (initial !== 'lead' && !input.value) throw new DealsError('Enter an amount like 1500.00')
      const fields = { title: text(input.title, 'the deal title'),
        ...price(input.value, input.currency), stage: initial, stageSince: this.today,
        deliverBy: date(input.deliverBy ?? ''), paymentDue: date(input.paymentDue ?? ''), followUp: followDate(initial, input.followUp ?? '') }
      const heading = !client ? 'New client: ' + change.client + ' · New deal: ' + fields.title
        : client.deletedAt ? 'Restore client: ' + client.name + ' · New deal: ' + fields.title
        : 'Add ' + fields.title + ' for ' + this.label(client)
      const stageName = initial[0]!.toUpperCase() + initial.slice(1)
      return { change, newClient: client ? undefined : true, restoreClient: client?.deletedAt ? true : undefined,
        summary: [heading, amount(fields), stageName,
          fields.deliverBy && 'Deliver by ' + when(fields.deliverBy), fields.paymentDue && 'Payment due ' + when(fields.paymentDue),
          fields.followUp && 'Follow up ' + when(fields.followUp)].filter(Boolean).join(' · '),
        apply: () => {
          const owner = !client ? this.saveClient(clientFields({ name: change.client }))
            : client.deletedAt ? this.update(client, { deletedAt: null }) : client
          this.rememberCurrency(fields.currency)
          const deal = this.insert('d', { ...fields, client: owner.id })
          if ((!client || client.deletedAt) && 'name' in owner) this.reofferRequests(owner)
          return deal
        } }
    }

    const key = text(input.id, 'the ID').replace(/^deals:/, '')
    const before = input.command === 'client-delete' ? this.client(key) : this.record(key, input.command === 'restore')
    checkVersion(before, input.version)
    const change = { ...input, id: before.id, version: before.version }
    const name = this.label(before)
    switch (input.command) {
      case 'log-edit': {
        if (!('note' in before)) throw new DealsError('Choose an interaction from the timeline.')
        this.client(before.client)
        const note = text(input.note, 'the interaction', 5000)
        return { change, summary: 'Edit timeline note', apply: () => this.update(before, { note }) }
      }
      case 'client-delete':
        if (this.hasDeals(before.id))
          throw new DealsError('This client has deals. Move those deals to the trash first.')
        return { change, summary: 'Move client ' + name + ' to the trash with their timeline',
          apply: () => this.update(before, { deletedAt: this.at }) }
      case 'delete':
        if ('name' in before) throw new DealsError('To remove a client, use client-delete.')
        if ('note' in before) this.client(before.client)
        return { change, summary: 'Move ' + name + ' to the trash', apply: () => this.update(before, { deletedAt: this.at }) }
      case 'restore':
        if ('client' in before && !this.activeClient(before.client))
          throw new DealsError('Restore the client first.')
        return { change, summary: 'Restore ' + name, apply: () => {
          const restored = this.update(before, { deletedAt: null })
          if ('name' in restored) this.reofferRequests(restored)
          return restored
        } }
    }

    if ('note' in before) throw new DealsError('Choose a client or a deal.')
    const clientId = 'name' in before ? before.id : before.client
    const saveFollowUp = (followUp: string) => {
      if ('title' in before) return this.update(before, { followUp })
      this.saveClientDate(clientId, followUp)
      return this.update(before, {})
    }
    const currentStage = 'title' in before ? before.stage : 'lead'
    if (input.command === 'undo-follow-up') {
      const followUp = followDate(currentStage, input.day)
      const entry = this.record(text(input.interaction, 'the interaction ID'))
      if (!('note' in entry) || entry.client !== clientId)
        throw new DealsError('Choose the interaction for this client.')
      // Only remove the untouched note created by the original save.
      checkVersion(entry, 1)
      return { change, summary: 'Undo follow-up', apply: () => {
        this.update(entry, { deletedAt: this.at })
        return saveFollowUp(followUp)
      } }
    }
    if (input.command === 'follow-up') {
      const followUp = followDate(currentStage, input.day)
      const note = text(input.note ?? '', 'the interaction', 5000, true)
      const summary = name + ' · ' + (changed('Follow-up', when(before.followUp), when(followUp)) || 'Keep follow-up ' + when(followUp))
      return { change, summary: summary + (note ? ' · Log ' + note : ''), apply: () => {
        const saved = saveFollowUp(followUp)
        if (!note) return saved
        const interaction = this.insert('i', { client: clientId, note })
        return { ...saved, interaction: interaction.id }
      } }
    }
    if (!('title' in before)) throw new DealsError('Choose a deal from the pipeline.')
    if (input.command === 'move' || input.command === 'undo-move') {
      const next = stage(input.stage)
      const stageSince = input.command === 'undo-move' ? date(input.stageSince)
        : next === before.stage ? before.stageSince : this.today
      if (!stageSince) throw new DealsError('The original stage date is missing.')
      const followUp = followDate(next, input.followUp ?? (closed(next) || closed(before.stage) ? '' : before.followUp))
      const reminder = changed('Follow-up', when(before.followUp), when(followUp))
      const move = [before.stage, next].map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' → ')
      return { change, summary: [name, move, reminder].filter(Boolean).join(' · '),
        apply: () => this.update(before, { stage: next, followUp, stageSince }) }
    }
    if (input.command !== 'edit') throw new DealsError('Unknown deal change.')
    if ((input.value === undefined) !== (input.currency === undefined))
      throw new DealsError('Give both the new value and its currency.')
    const fields = { title: text(input.title ?? before.title, 'the deal title'),
      ...(input.value === undefined ? {} : price(input.value, input.currency!)),
      deliverBy: date(input.deliverBy ?? before.deliverBy), paymentDue: date(input.paymentDue ?? before.paymentDue),
      followUp: followDate(before.stage, input.followUp ?? (closed(before.stage) ? '' : before.followUp)) }
    const summary = [name, changed('Title', before.title, fields.title),
      changed('Value', amount(before), amount({ ...before, ...fields })),
      changed('Deliver by', when(before.deliverBy), when(fields.deliverBy)),
      changed('Payment due', when(before.paymentDue), when(fields.paymentDue)),
      changed('Follow-up', when(before.followUp), when(fields.followUp))].filter(Boolean).join(' · ')
    return { change, summary,
      apply: () => { this.rememberCurrency(fields.currency); return this.update(before, fields) } }
  }

  // Keep the reviewed ID or the intent to create a client. Never switch
  // a new-client request to an existing client behind the member's back.
  private staleReason({ change, summary, newClient, restoreClient }: Request) {
    if (change.command === 'export') return summary === exportSummary ? undefined : 'Exports now include contact details.'
    if (change.command === 'client-add' || (change.command === 'add' && newClient)) {
      const matches = this.named(change.command === 'client-add' ? change.name : change.client)
      if (matches?.active.length) return 'A client with this name now exists.'
      if (matches?.trash.length) return 'A client with this name is in Trash.'
      return
    }
    if (change.version === undefined) return 'This request has no saved version.'
    const target = 'id' in change ? change.id : change.client
    const source = table(target)
    const subject = source === 'clients' ? 'This client' : source === 'deals' ? 'This deal' : 'This interaction'
    const columns = source === 'clients' ? 'version,deletedAt,name' : 'version,deletedAt,client'
    const row = this.db.prepare(`SELECT ${columns} FROM ${source} WHERE id=?`).get(target)
    if (!row) return subject + ' no longer exists.'
    const restoring = change.command === 'restore' || restoreClient
    if (row.deletedAt && !restoring) return subject + ' is in the trash.'
    if (restoring && !row.deletedAt) return subject + ' was already restored.'
    if (row.version !== change.version) return subject + ' changed after the request.'
    if (restoreClient && this.named(String(row.name))?.active.length) return 'A client with this name now exists.'
    if (change.command === 'client-delete' && this.hasDeals(target)) return 'This client now has deals.'
    if (typeof row.client === 'string' && !this.activeClient(row.client)) return 'The client is in the trash.'
  }

  pending() {
    return this.rows<{ proposal: string }>('SELECT proposal FROM requests ORDER BY rowid').map(row => {
      const request = JSON.parse(row.proposal) as Request
      const stale = this.staleReason(request)
      return stale ? { ...request, stale } : request
    })
  }

  propose(input: Change, session = '', turn = '') {
    const { change, summary, newClient, restoreClient, unchanged } = this.prepare(input, 'proposal')
    // Chat treats every returned request ID as a pending approval.
    if (unchanged) throw new DealsError(summary)
    // Older connector requests have neither field. A new chat turn is a new intent.
    const existing = this.pending().find(request =>
      (request.session ?? '') === session && (request.turn ?? '') === turn &&
      request.summary === summary && isDeepStrictEqual(request.change, change))
    if (existing) return { id: existing.id, reused: true }
    const request = { id: id('r'), session, turn, summary, change, newClient, restoreClient }
    this.db.prepare('INSERT INTO requests VALUES (?,?)').run(request.id, JSON.stringify(request))
    return { id: request.id }
  }

  approve(key: string) {
    const request = this.take(key)
    const stale = this.staleReason(request)
    if (stale) {
      if (request.newClient || request.restoreClient) throw new DealsError(stale + ' Cancel this request and ask again.')
      if (request.change.command === 'export')
        throw new DealsError('The export now includes contact details. Cancel this request and review a new one.')
      throw new DealsError('This record changed after the request. Cancel it and ask again.')
    }
    const mode = request.restoreClient ? 'restore-client'
      : request.newClient || request.change.command === 'client-edit' ? 'proposal' : 'direct'
    return this.prepare(request.change, mode).apply()
  }

  take(key: string) {
    const row = this.db.prepare('DELETE FROM requests WHERE id=? RETURNING proposal').get(key)
    if (!row) throw new DealsError('That request is no longer waiting for approval.')
    return JSON.parse(String(row.proposal)) as Request
  }
}
