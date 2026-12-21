/*
 * The top of My Tasks on CrewMind: the time of day, the date, and what is
 * waiting — said once, in a band of the page's one colour, over the
 * numbers below it. Drawn only on Assigned, the tab that is about the
 * reader, and only from what that screen already read.
 */
const hello = (hour: number) => (hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening')

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function Welcome({ open }: { open: { overdue: boolean }[] | null }) {
  const now = new Date()
  const overdue = open?.filter((t) => t.overdue).length ?? 0
  const said =
    open === null
      ? 'Here is what is on your plate.'
      : open.length === 0
        ? 'Nothing is waiting on you. Enjoy it.'
        : overdue > 0
          ? `You have ${count(open.length, 'open task', 'open tasks')}, and ${count(overdue, 'is', 'are')} overdue.`
          : `You have ${count(open.length, 'open task', 'open tasks')}, and nothing is overdue.`
  return (
    <div
      data-testid="welcome"
      className="mb-6 flex flex-wrap items-end gap-x-6 gap-y-2 rounded-[16px] px-6 py-5"
      style={{
        backgroundImage: 'linear-gradient(120deg, #007aff 0%, #5856d6 60%, #7c3aed 100%)',
        color: '#fff',
        boxShadow: '0 12px 32px -16px rgb(0 80 220 / 0.6)',
      }}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xl font-semibold" style={{ letterSpacing: '-0.01em' }}>
          {hello(now.getHours())}
        </span>
        <span className="text-base" style={{ color: 'rgb(255 255 255 / 0.86)' }}>
          {said}
        </span>
      </div>
      <span className="ml-auto shrink-0 text-sm" style={{ color: 'rgb(255 255 255 / 0.78)' }}>
        {now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
      </span>
    </div>
  )
}
