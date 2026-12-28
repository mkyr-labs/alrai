import { runPlanner, help as plannerHelp } from '@alrai/planner/cli'
import { runBrief, help as briefHelp } from '@alrai/brief/cli'
import { runNotes, help as notesHelp } from '@alrai/notes/cli'
import { runContent, help as contentHelp } from '@alrai/content/cli'
import { account } from './login.ts'
import { bundled, installed } from './bundled.ts'
import { modelStatus, type Provider } from '@alrai/ai'
import { chat } from '@alrai/assistant'
import { clearTrace, Memory } from '@alrai/memory'
import { dataHome, label, localDay, mapPath, now, readPage, setClock, writePage } from '@alrai/kit'

const money = installed.includes('money') ? await import('@alrai/money/cli') : undefined
const deals = installed.includes('deals') ? await import('@alrai/deals/cli') : undefined

const help = `alrai chat "message" [--session name]
alrai login chatgpt | openrouter
alrai logout chatgpt | openrouter
alrai memory suggestions | show | profile | episodes | reflect
“Waiting for your OK” means Map changes are ready to review.
Run alrai memory suggestions to see the cards and their IDs.
${money ? 'For payments from chat, use alrai money pending, then alrai money approve ID or alrai money cancel ID.' :
  'A pending payment appears in memory show only after you accept it. Rejecting it removes that payment from answers.'}
alrai memory accept CARD_ID ["edited line"] | reject CARD_ID | forget FACT_ID
Accept prints the fact ID. You can also find it in alrai memory show.
alrai map list | show address | set address "page body" [links...]
Use links like map:business/finance/income or finance/income. Bare names won't work.
Create the linked page first so the link resolves. For example
  alrai map set map:business/finance/income "Brand payments"
  alrai map set map:business/finance "Money" map:business/finance/income
alrai search "words" | links address | index rebuild
alrai clock [set ISO|reset] (local time unless you give a time zone)
${plannerHelp}
${briefHelp}
${notesHelp}
${contentHelp}
${deals ? 'alrai deals help  (clients, deals, follow-ups and exports)\nalrai deals pending | approve ID | cancel ID' : ''}
${money?.help ?? ''}
Use --json for structured results. Simulations require a separate ALRAI_HOME.`

function link(value: string) {
  return value.includes('/') && !value.includes(':') ? mapPath(value) : value
}

function required(value: string | undefined, what: string) {
  if (!value) throw new Error('Provide ' + what + '.')
  return value
}

export async function run(args: string[], provider?: Provider, onReply?: (reply: string) => void) {
  const json = args.includes('--json')
  const [command, sub, arg, value, ...other] = args.filter(v => v !== '--json')
  if (!command || command === '--help' || command === 'help') {
    const status = await modelStatus().catch(() => undefined)
    if (!status) return help + '\nModel settings unavailable.'
    const { id, names } = status
    return help + '\nAI provider ' + id + (names ? ' · Chat ' + names.chat + ' · Memory ' + names.memory :
      id === 'chatgpt' ? ' · Sign in to see models.' : '')
  }
  const home = dataHome()
  if (command === 'login' || command === 'logout') {
    if ((sub !== 'chatgpt' && sub !== 'openrouter') || arg !== undefined) throw new Error(help)
    return account(home, sub, command === 'login', json)
  }
  if (command === 'planner') return runPlanner(home, args.slice(1).filter(v => v !== '--json'), json)
  if (command === 'brief') return runBrief(home, args.slice(1).filter(v => v !== '--json'), json)
  if (command === 'notes') return runNotes(home, args.filter(v => v !== '--json').slice(1), json)
  if (command === 'content') return runContent(home, args.slice(1).filter(v => v !== '--json'), json)
  if (command === 'deals' && deals) return deals.runDeals(home, args.slice(1).filter(v => v !== '--json'), json)
  if (command === 'money' && money) return money.runMoney(home, args.slice(1).filter(v => v !== '--json'), json)
  if (command === 'clock' && sub === 'set') setClock(home, required(arg, 'an ISO date or time'))
  if (command === 'clock' && sub === 'reset') {
    setClock(home, 'reset')
    clearTrace(home)
  }
  const memory = new Memory(home)
  function output<T>(data: T, text: string) {
    return json ? JSON.stringify(data) : text || 'Nothing here yet.'
  }
  try {
    switch (command) {
      case 'chat': {
        if (arg && (arg !== '--session' || !value || other.length)) throw new Error(help)
        const result = await chat(memory, required(sub, 'a message'), value, provider, {
          tools: bundled(home).tools, onReply: json ? undefined : onReply
        })
        if (result.warning) console.error(result.warning)
        return output(result, result.answer)
      }
      case 'memory': {
        switch (sub) {
          case 'suggestions': {
            const rows = memory.suggestions()
            return output(rows, rows.map(s => {
              const what = s.status === 'unclear' ? 'possible second payment in' : s.action === 'add' ? 'add to' : s.action === 'change' ? 'change in' : 'remove from'
              const line = [s.beforeText, s.afterText].filter(Boolean).join(' → ')
              return `${s.id}  ${what} ${label(s.about)}: ${line}\n  ${s.reason} (${s.source}, ${s.turn})`
            }).join('\n'))
          }
          case 'accept':
          case 'reject': {
            const { about, fact } = memory.decideCard(required(arg, 'a suggestion ID'), sub, value)
            if (sub === 'reject') return output({ about }, 'Rejected change to ' + label(about))
            return output({ about, fact }, 'Saved to ' + label(about) + ' (fact ID ' + fact + ')')
          }
          case 'show':
          case 'profile': {
            const rows = sub === 'show' ? memory.visibleFacts() : memory.facts().filter(f => f.profile)
            return output(rows, rows.map(f => `${f.id}  ${label(f.about)}: ${f.text} (${localDay(f.validFrom)}, ${f.source})` +
              (f.validUntil ? ` [replaced ${localDay(f.validUntil)}${f.replacedBy ? ' by ' + f.replacedBy : ''}]` : '')).join('\n'))
          }
          case 'episodes': {
            const rows = memory.episodes()
            return output(rows, rows.map(e => e.scope + ' ' + e.name + '\n' + e.summary).join('\n'))
          }
          case 'forget': {
            const message = memory.forget(required(arg, 'a fact ID'))
            return output({ forgotten: arg, message }, message)
          }
          case 'reflect':
            memory.reflect()
            memory.refresh()
            return output({ reflected: true }, 'Memory reviewed.')
        }
        break
      }
      case 'map': {
        if (sub === 'list') {
          const rows = memory.mapPages()
          return output(rows, rows.map(p => p.address + '  ' + p.title).join('\n'))
        }
        if (sub === 'set' && value !== undefined) {
          const page = writePage(home, required(arg, 'an address'), value, other.length ? other.map(link) : undefined)
          memory.refresh()
          return output(page, 'Saved ' + [...label(page.address).split(' → ').slice(0, -1), page.title].join(' → '))
        }
        if (sub === 'show') {
          const page = readPage(home, required(arg, 'an address'))
          if (!page) throw new Error('Page missing.')
          return output(page, page.header + page.text)
        }
        break
      }
      case 'links': {
        const links = memory.index.links(link(required(sub, 'an address')))
        return output(links, links.map(l => l.address + '  ' + l.title).join('\n'))
      }
      case 'search': {
        const rows = memory.index.search(required(sub, 'search words'))
        return output(rows, rows.map(r => r.address + '  ' + r.title + '  ' + r.file).join('\n'))
      }
      case 'index':
        if (sub !== 'rebuild') break
        memory.refresh(true)
        return output({ rebuilt: true }, 'Lookup index rebuilt.')
      case 'clock':
        if (!sub || sub === 'set' || sub === 'reset') {
          const at = now(home)
          return output({ now: at }, localDay(at) + ' ' + new Date(at).toTimeString())
        }
    }
    throw new Error(help)
  } finally {
    memory.close()
  }
}
