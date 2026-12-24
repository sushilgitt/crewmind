import type { ReactNode } from 'react'
import { Site } from './Site.jsx'
import { DETAILS as D } from './details.js'

/*
 * The terms of service, the privacy policy and the refund policy —
 * `/terms`, `/privacy` and `/refunds`, read by anybody.
 *
 * A DRAFT, not legal advice: standard terms for software sold as a
 * service, written to match what CrewMind does, with the company's own
 * details read from `details.ts`. Have them reviewed before launch.
 */
type Part = { head: string; body: (ReactNode | string[])[] }

function To({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="underline underline-offset-4">
      {children}
    </a>
  )
}

function Document({ title, signedIn, intro, parts }: { title: string; signedIn: boolean; intro: string; parts: Part[] }) {
  return (
    <Site title={title} signedIn={signedIn}>
      <article className="mx-auto flex max-w-[720px] flex-col gap-8" data-testid="legal">
        <header className="flex flex-col gap-3">
          <h1 className="text-hero font-semibold" style={{ letterSpacing: '-0.02em', lineHeight: 1.1 }}>
            {title}
          </h1>
          <p className="text-sm text-ink-3">Last updated {D.updated}</p>
          <p className="text-md leading-[1.7] text-ink-2">{intro}</p>
        </header>
        {parts.map((part, i) => (
          <section key={part.head} className="flex flex-col gap-3">
            <h2 className="text-xl font-semibold">
              {i + 1}. {part.head}
            </h2>
            {part.body.map((b, j) =>
              Array.isArray(b) ? (
                <ul key={j} className="flex list-disc flex-col gap-2 pl-6 text-md leading-[1.7] text-ink-2">
                  {b.map((line: string) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : (
                <p key={j} className="text-md leading-[1.7] text-ink-2">
                  {b}
                </p>
              ),
            )}
          </section>
        ))}
      </article>
    </Site>
  )
}

const TERMS: Part[] = [
  {
    head: 'Who we are and what this is',
    body: [
      `${D.product} is a project tracker for teams and the AI agents they work with, offered at ${D.site} by ${D.company}, ${D.address} (“we”, “us”).`,
      `These terms are the agreement between you and us for using ${D.product}. By creating an account or using the service you agree to them. If you use it for a company or another organization, you agree on its behalf and confirm you are allowed to.`,
    ],
  },
  {
    head: 'Your account',
    body: [
      'You need an account to use the service. Give us a real email address, keep your password and any second factor to yourself, and tell us promptly if you think somebody else has been in your account.',
      'You are responsible for what is done through your account, including by API tokens you create and AI agents you connect.',
      'You must be old enough to enter into a contract where you live, and at least 16.',
    ],
  },
  {
    head: 'Workspaces and the people in them',
    body: [
      'A workspace has one owner. The owner decides who is invited, what each person may do, which plan the workspace is on, and whether it is deleted. If you are invited to somebody else’s workspace, its owner controls what you put there.',
    ],
  },
  {
    head: 'Plans, payment and changes',
    body: [
      `${D.product} has a free plan and paid plans, described on the pricing page. Each plan holds a workspace to a number of people and an amount of storage, and the free plan does not include AI agents, API tokens or a feedback page.`,
      <>
        Paid plans are sold by an online reseller, which is the merchant of record for your order: either Polar Software, Inc. (“Polar”) or
        Paddle.com Market Limited or Paddle.com Inc. (“Paddle”). The one selling to you is named at checkout and on your receipt; these
        terms call it the seller. It takes the payment, collects any sales tax or VAT, sends the invoice and issues refunds. Its buyer terms
        (<To href="https://polar.sh/legal/checkout-buyer-terms">Polar</To>, <To href="https://www.paddle.com/legal/buyer-terms">Paddle</To>)
        apply to the payment as well as these terms, and its name may appear on your card statement.
      </>,
      'A paid plan is charged in advance for each month or year, in US dollars, and renews for the same period until it is cancelled. Prices do not include taxes, which are added at checkout where they apply.',
      'Moving to a higher plan takes effect at once, and you are charged the difference for the rest of the period. Moving to a lower plan, or cancelling, takes effect at the end of the period you have paid for.',
      'The owner can move the workspace to a higher or a lower plan, or back to the free plan, at any time in Settings → Plan. A workspace cannot move to a lower paid plan that holds fewer people than it has, but the owner can always cancel. A workspace that is over a plan’s limits after that keeps its people and files, and can add no more until it is under them.',
      'If a renewal payment fails, the seller may try the card again over the following days or weeks and will tell the owner by email. The plan stays on while it is tried; if no payment succeeds, the paid plan ends and the workspace moves to the free plan.',
      <>
        If you ask within 7 days of your first payment, we will approve a full refund and ask the seller to issue it. The seller makes the
        final decision under its own refund policy. Later payments are not refunded for a period that has already begun, unless the law
        requires it or the seller decides to. See our <To href="/refunds">Refund &amp; Cancellation Policy</To>. If you see a charge you do
        not recognize, contact {D.email} and we will look into it.
      </>,
      'We may change prices or what a plan includes. We will tell the owner by email at least 30 days before a change that affects a plan they pay for, and it takes effect at the next renewal.',
    ],
  },
  {
    head: 'Your content',
    body: [
      'What you and your team put into the service — tasks, messages, documents, files — is yours. You give us only the permission we need to store it, show it to the people you share it with, back it up and otherwise run the service for you.',
      'You are responsible for having the right to put it there, and for keeping copies of anything you cannot afford to lose. The owner can export a workspace from its settings.',
    ],
  },
  {
    head: 'AI agents and connected services',
    body: [
      'You may connect AI agents and other tools to a workspace. They are yours, not ours: they act with the access you give them, what they do is done on your account, and any service that runs them is governed by your agreement with whoever provides it. Review what an agent produces before you rely on it.',
    ],
  },
  {
    head: 'What you may not do',
    body: [
      [
        'Break the law, or infringe or violate anybody else’s rights.',
        'Upload malware, or content that is unlawful, abusive or deceptive.',
        'Try to get into accounts, workspaces or systems that are not yours, or test the service’s security without our written permission.',
        'Disrupt the service or put an unreasonable load on it, or get around a plan’s limits.',
        'Resell the service or offer it as your own without our written agreement.',
      ],
      'We may suspend an account or a workspace that does any of this, after telling you where that is reasonable and at once where it is not.',
    ],
  },
  {
    head: 'The software',
    body: [
      <>
        {D.product} is based on <To href={D.original}>{D.basedOn}</To>, open-source software released under the GNU Affero General Public
        License, version 3. The source code of the version we run is available at <To href={D.source}>{D.source}</To>. That license, and not
        these terms, governs the source code; these terms govern the service we run with it.
      </>,
    ],
  },
  {
    head: 'Availability and changes to the service',
    body: [
      'We work to keep the service running and your data safe, and we may change, add or remove features. The service is provided as it is and as it is available: to the extent the law allows, we give no warranties, express or implied, including of fitness for a particular purpose.',
    ],
  },
  {
    head: 'Liability',
    body: [
      'To the extent the law allows, we are not liable for indirect or consequential loss, or for lost profits, revenue or data, and our total liability for any claim about the service is limited to what you paid us for it in the twelve months before the claim arose. Nothing in these terms limits liability that cannot be limited by law.',
    ],
  },
  {
    head: 'Ending this agreement',
    body: [
      'You can stop at any time: the owner deletes the workspace in its settings, and anybody deletes their own account in theirs. A paid plan stops being charged when it is cancelled or its workspace is deleted. Deleting a workspace ends its paid plan at once.',
      'We may end the agreement if you seriously or repeatedly break these terms, or if we stop offering the service, with reasonable notice where we can give it.',
    ],
  },
  {
    head: 'Changes to these terms',
    body: [
      'We may update these terms. When a change matters, we will tell you by email or in the service before it takes effect. Using the service after that means you accept the new terms.',
    ],
  },
  {
    head: 'Law and contact',
    body: [
      ...(D.state
        ? [
            `These terms are governed by the laws of the State of ${D.state}, USA, and its courts hear any dispute about them, unless the law where you live says otherwise.`,
          ]
        : []),
      `Questions about these terms: ${D.reach}.`,
    ],
  },
]

const PRIVACY: Part[] = [
  {
    head: 'Who is responsible',
    body: [
      `${D.company}, ${D.address}, runs ${D.product} at ${D.site} and is responsible for the personal data described here. For what your team puts into a workspace, we act on the instructions of the workspace’s owner.`,
      `Questions, or requests about your data: ${D.reach}.`,
    ],
  },
  {
    head: 'What we collect',
    body: [
      [
        'Account details: your name, your email address, a picture if you add one, and your password, which we store only in hashed form. If you sign in with another provider, we receive your name and email address from it.',
        'What you put in: tasks, comments, messages, documents and files, and who they are shared with.',
        'How you sign in: the browsers and devices you are signed in on, with their IP address and when they were last used, so you can see and end them and so we can warn you about a new sign-in.',
        'Workspace records: who is in a workspace, what they may do, and a log of administrative changes for its owner.',
        'Billing: which plan a workspace is on and its payment status. Card details are given to the reseller that sells our paid plans, and never reach our servers.',
        'Notifications: your notification settings and, if you turn on push notifications, the address your browser gives us to send them to.',
      ],
    ],
  },
  {
    head: 'What we use it for',
    body: [
      [
        'To run the service: showing your work to you and the people you share it with, and sending the emails and notifications you ask for.',
        'To keep it secure: confirming it is you, preventing abuse, and investigating problems.',
        'To bill for paid plans and keep the records the law requires.',
        'To tell you about changes to the service or to these documents.',
      ],
      'We do not sell personal data, show advertising, or use your content to train AI models.',
    ],
  },
  {
    head: 'Cookies and storage in your browser',
    body: [
      'We keep your session and a few preferences, such as your theme and language, in your browser’s storage so that you stay signed in. We also set a few cookies the service needs to work: one, lasting up to 7 days, lets your browser open your workspace’s files, and short-lived ones keep signing in secure. We do not use advertising or cross-site tracking cookies.',
    ],
  },
  {
    head: 'Who else handles it',
    body: [
      'We use other companies to run the service, and they handle personal data only on our instructions:',
      [
        'a hosting provider, for the servers, the database and file storage;',
        'an email provider, to send account and notification emails.',
      ],
      <>
        Paid plans are sold by an online reseller, the merchant of record: Polar Software, Inc. or Paddle (Paddle.com Market Limited or
        Paddle.com Inc.), whichever is named at checkout. When an owner goes to pay, we give that seller, and not the other, their name,
        email address and IP address, and which workspace and plan the payment is for. The seller collects the card and billing details
        itself, tells us whether the plan is paid for, and handles this data in its own right, under its own privacy policy (
        <To href="https://polar.sh/legal/privacy-policy">Polar</To>, <To href="https://www.paddle.com/legal/privacy">Paddle</To>).
      </>,
      'If you turn on push notifications, they are delivered through the push service of your browser or device.',
      'If you connect an AI agent or another tool to a workspace, the content you give it access to is sent to it. That is your choice and is governed by that provider’s own terms.',
      'We disclose personal data to authorities only when the law requires it.',
    ],
  },
  {
    head: 'Where it is kept and for how long',
    body: [
      'Data is stored on servers operated by our hosting provider and may be processed in countries other than yours. We keep it for as long as the account or workspace exists. A deleted workspace is removed from the live service for good after about 30 days, and from backups as they expire. When you delete your account, your sign-in details and profile are removed at once, along with any workspace only you were in. What you wrote in other people’s workspaces stays there under the name “Deleted account”. We keep billing records for as long as tax and accounting law requires.',
    ],
  },
  {
    head: 'Your choices and rights',
    body: [
      [
        'See and correct your details in your account settings.',
        'Export a workspace from its settings, if you own it.',
        'Delete your account, or a workspace you own, in settings.',
        'Depending on where you live, ask us for a copy of your personal data, ask us to correct or delete it, object to or restrict how we use it, and complain to your data protection authority.',
      ],
      `To use any of these, ${D.ask}. If your data is in a workspace somebody else owns, we may refer your request to its owner.`,
    ],
  },
  {
    head: 'Security',
    body: [
      'Connections to the service are encrypted, passwords are hashed, access to each workspace’s data is enforced in the database itself, and you can turn on a second factor for your account. No system is perfectly secure; if we learn of a breach that affects your data, we will tell you as the law requires.',
    ],
  },
  {
    head: 'Children',
    body: ['The service is not meant for anybody under 16, and we do not knowingly collect their data.'],
  },
  {
    head: 'Changes to this policy',
    body: [
      'We may update this policy. When a change matters, we will tell you by email or in the service before it takes effect; the date at the top says when it last changed.',
    ],
  },
]

const REFUNDS: Part[] = [
  {
    head: 'Renewal',
    body: [
      'A paid plan is charged in advance, in US dollars, and renews automatically every month or every year until you cancel it. Payments are taken by our online reseller, Polar or Paddle, whichever is named at checkout and on your receipt. It is the merchant of record, and its name may appear on your card statement.',
    ],
  },
  {
    head: 'Cancelling',
    body: [
      'You can cancel a paid plan at any time in Settings → Plan. Your plan stays active until the end of the paid period, and you will not be charged again.',
      'Until that date you can change your mind on the same screen. Moving to a lower plan works the same way: it starts when the paid period ends.',
      'Deleting a workspace is different: its paid plan ends at once, and the rest of the period is not refunded except as set out below.',
    ],
  },
  {
    head: 'Refunds',
    body: [
      'If you ask within 7 days of your first payment, we will approve a full refund and ask the reseller to issue it.',
      <>
        The reseller is the seller of your plan, so it makes the final decision under its own terms (
        <To href="https://polar.sh/legal/checkout-buyer-terms">Polar’s buyer terms</To>,{' '}
        <To href="https://www.paddle.com/legal/refund-policy">Paddle’s refund policy</To>).
      </>,
      'Later payments are not refunded for a period that has already begun, unless the law requires it or the reseller decides to. Nothing here limits a right to a refund that the law where you live gives you.',
      'A refund may end your paid plan at once, and the workspace then moves to the free plan. If you do not want the plan to renew, cancel it as well.',
    ],
  },
  {
    head: 'How to ask',
    body: [
      <>
        For a refund or a billing problem, email <To href={`mailto:${D.email}`}>{D.email}</To> with the email address you paid with. We
        reply within 2 business days. You can also ask the reseller directly, using the contact details on your receipt. Approved refunds go
        back to the original payment method, usually within 14 days of approval.
      </>,
    ],
  },
]

export function Refunds({ signedIn }: { signedIn: boolean }) {
  return (
    <Document
      title="Refund & Cancellation Policy"
      signedIn={signedIn}
      intro={`How paid ${D.product} plans renew, how to cancel one, and when we give money back.`}
      parts={REFUNDS}
    />
  )
}

export function Terms({ signedIn }: { signedIn: boolean }) {
  return (
    <Document
      title="Terms of Service"
      signedIn={signedIn}
      intro={`The rules for using ${D.product}: what we provide, what we ask of you, and how plans and payment work.`}
      parts={TERMS}
    />
  )
}

export function Privacy({ signedIn }: { signedIn: boolean }) {
  return (
    <Document
      title="Privacy Policy"
      signedIn={signedIn}
      intro={`What personal data ${D.product} collects, what it is used for, who else handles it, and the choices you have.`}
      parts={PRIVACY}
    />
  )
}
