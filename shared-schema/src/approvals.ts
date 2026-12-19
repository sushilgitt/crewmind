import { z } from 'zod'

/**
 * An agent's approval. A question whose
 * choices are the server's, never the agent's, in this order.
 */
export const APPROVAL_CHOICES = ['Approve', 'Approve always', 'Deny'] as const
export type ApprovalChoice = (typeof APPROVAL_CHOICES)[number]

/**
 * The kinds the runner holds shut until a person approves them, one at a
 * time — `runner/src/approvals.js` keeps the same three, and drops anything
 * else a claim says.
 */
export const RUNNER_HELD_KINDS = ['git.push', 'branch.delete', 'github.merge'] as const
export type RunnerHeldKind = (typeof RUNNER_HELD_KINDS)[number]

/**
 * Kinds with no Approve always: every push, every merge and every branch
 * deleted is a press of its own — the kinds the runner holds, every one of
 * them. A standing branch deletion opened every run in its project once
 * (the review of).
 */
export const NEVER_ALWAYS: readonly string[] = [...RUNNER_HELD_KINDS]

/** A kind: lower-case words joined by dots, at most four, 60 characters. */
export const APPROVAL_KIND = /^[a-z][a-z0-9_-]{0,29}(\.[a-z0-9_-]{1,30}){0,3}$/
export const ApprovalKind = z.string().max(60).regex(APPROVAL_KIND)
/** What exactly it asks about — a commit, a version, a file's rev. */
export const APPROVAL_REF = /^[A-Za-z0-9._/:@+-]{1,100}$/

/** The choices an approval of this kind offers. */
export const approvalChoices = (kind: string): ApprovalChoice[] =>
  NEVER_ALWAYS.includes(kind) ? ['Approve', 'Deny'] : [...APPROVAL_CHOICES]

/** What a pressed choice means, read by its label, since the list is shorter for some kinds. */
export function approvalMeaning(
  choices: readonly { label: string }[] | null | undefined,
  answer: number | null | undefined,
): 'approve' | 'always' | 'deny' | null {
  if (answer == null || !choices) return null
  const label = choices[answer]?.label
  return label === 'Approve' ? 'approve' : label === 'Approve always' ? 'always' : label === 'Deny' ? 'deny' : null
}
