/**
 * A note: a comment written for people, or for an
 * agent to read later, that wakes no agent. Said by starting the line with
 * `/note`, as Multica has it: no switch to find and no setting.
 */
const NOTE = /^\/note(?=\s|$)\s*/i

/** The words without `/note`, and whether they are a note. */
export function noteOf(text: string): { text: string; note: boolean } {
  const m = NOTE.exec(text)
  return m ? { text: text.slice(m[0].length), note: true } : { text, note: false }
}
