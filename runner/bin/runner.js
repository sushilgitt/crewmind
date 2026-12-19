#!/usr/bin/env node
import { main } from '../src/main.js'

let runner = null
let signals = 0
const stop = () => {
  /* The first Ctrl-C stops the runs and finishes them as stopped; a second
     one does not wait — but kills what the runs started first, at once, so
     no CLI is left running with nobody to stop it. */
  if (++signals > 1 || !runner) {
    runner?.kill()
    process.exit(130)
  }
  console.log('Stopping…')
  runner.shutdown()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
/* The terminal closed: as Ctrl-C. Left to its default, the runner would
   die at once — its runs, in process groups of their own, going on with
   nobody to stop them, and their folders, the token in them, left. */
process.on('SIGHUP', stop)

const code = await main(process.argv.slice(2), {
  onRunner: (r) => {
    runner = r
  },
})
process.exit(code)
