import { useLayoutEffect, useRef, useState, type ComponentType, type MouseEvent, type ReactNode } from "react"
import type { Fields } from "../index"

export type ScreenProps = {
  run(command: string, args?: Record<string, unknown>): Promise<unknown>
  reveal(path: string): Promise<void>
  setView(label: string): void
  focusAfterTrash(id: string): () => void
  confirmPurge(item: { id: string, title: string, detail?: string, purge(): Promise<unknown> }): void
  refreshCount: number
  at: string
  busy: boolean
  refresh(): Promise<void>
  change(job: () => Promise<unknown>, message?: string, onError?: (message: string) => void): Promise<boolean>
  setNotice(text: string, undo?: () => void): void
  Editor: ComponentType<{
    title: string, submit: string, children: ReactNode, save(): Promise<void>,
    close(): void, disabled?: boolean, dirty?: boolean, danger?: boolean
  }>
}

const paths = {
  in: "M18 6 6 18M6 7v11h11", out: "M6 18 18 6M7 6h11v11",
  refund: "M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3",
  transfer: "M3 7h17l-4-4M21 17H4l4 4",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  upload: "M12 15V3m-5 5 5-5 5 5M4 16v5h16v-5",
  ledger: "M5 3h14v18H5zM9 3v18M12 8h4m-4 4h4",
  totals: "M4 21V11h4v10zm6 0V3h4v18zm6 0V8h4v13z",
  filters: "M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zm6 10h4v4h-4z",
}
export function Mark({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>
}

export function message(e: unknown) {
  return String(e).replace(/^.*?Error invoking remote method '[^']+': /, "").replace(/^Error: /, "")
}

// The shared editor restores whichever element held focus when it opened.
export function openFromButton(open: () => void) {
  return (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus({ preventScroll: true })
    open()
  }
}

// The engine has already placed the decimal point. Group digits without rounding.
export function number(value: string) {
  const [whole, fraction] = value.split(".")
  return whole.replace(/^-/, "−").replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? "." + fraction : "")
}

type Payment = Pick<Fields, "kind" | "direction" | "amount" | "currency">
export function kindName(item: Payment) {
  if (item.kind === "refund") return item.direction === "in" ? "Refund received" : "Refund paid"
  if (item.kind === "transfer") return item.direction === "in" ? "Transfer in" : "Transfer out"
  return item.direction === "in" ? "Income" : "Spending"
}
export function Amount({ item }: { item: Payment }) {
  return <span className="money-amount">{item.direction === "in" ? "+" : "−"}{number(item.amount)} <small>{item.currency}</small></span>
}
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" })
export const dayLabel = (day: string) => dateFormat.format(new Date(day + "T12:00:00"))

// Keep only the visible rows and a buffer on either side mounted, even for long bank statements.
export function Rows<T>({ items, height, render, label, jump }: {
  items: T[], height: number, render(item: T, index: number): ReactNode, label: string, jump?: { index: number }
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const [size, setSize] = useState(16)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setSize(Math.ceil(entry.contentRect.height / height)))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [height])
  useLayoutEffect(() => {
    if (!jump) return
    const list = ref.current!
    list.scrollTop = jump.index * height - (list.clientHeight - height) / 2
    setTop(Math.floor(list.scrollTop / height))
    // The target may be outside the mounted rows until the next render.
    const frame = requestAnimationFrame(() => {
      list.querySelector<HTMLElement>(`[aria-posinset="${jump.index + 1}"] .money-decision`)?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [jump, height])
  const start = Math.max(0, Math.min(top, items.length - size) - 8)
  const end = Math.min(items.length, top + size + 8)
  return <div ref={ref} className="money-scroll" aria-label={label} role="list"
    onScroll={e => setTop(Math.floor(e.currentTarget.scrollTop / height))}>
    <div style={{ paddingTop: start * height, paddingBottom: (items.length - end) * height }}>
      {items.slice(start, end).map((item, i) =>
        <div key={start + i} role="listitem" aria-posinset={start + i + 1} aria-setsize={items.length}
          style={{ height }}>{render(item, start + i)}</div>)}
    </div>
  </div>
}
