// A new job in this chat is a send. A growing reply follows only if the
// reader was at the bottom before layout changed (scroll events can be late).
export function follow(previous: { session: string, jobs: number, bottom: number } | null,
  session: string, jobs: number, top: number) {
  return !previous || previous.session !== session || jobs > previous.jobs || top >= previous.bottom - 4;
}
