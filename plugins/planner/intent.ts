// Shared with the composer so these local commands work without an AI account.
export function planIntent(text: string) {
  const request = text.trim().replace(/^(?:(?:can|could|would) you |please )+/i, '').replace(/[.?!]+$/, '')
  if (/^(?:mark .+ (?:as )?(?:done|complete)|complete (?:the |my )?to-?do .+)$/i.test(request)) return 'done'
  if (/^(?:cancel|delete|remove) (?:the |my )?(?:event|appointment|to-?do|reminder|meeting|call) .+/i.test(request)) return 'delete'
  if (/^(?:move|reschedule|postpone)\s+.+\s+(?:to|until|for)\s+/i.test(request)) return 'move'
  if (/^(?:remind me to |(?:add|schedule|book) (?:.+\b(?:today|tomorrow|at \d)|(?:a )?(?:to-?do|event|reminder)\b))/i.test(request))
    return 'add'
  if (/^(?:plan my (?:day|week)|show (?:me )?(?:my )?(?:plan|agenda|calendar|schedule|to-?dos)|what(?:'s|’s| is| do i have| have i got) (?:on |planned|scheduled|happening|coming up|today|tomorrow)|(?:am i|when am i) (?:free|busy)|do i have (?:anything|plans|meetings|calls))/i.test(request)
      && /\b(?:today|tomorrow|week|day|schedule|calendar|plan|agenda|to-?dos|free|busy|planned|scheduled|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d\d-\d\d)\b/i.test(request))
    return 'list'
}
