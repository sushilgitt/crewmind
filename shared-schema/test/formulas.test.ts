import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formulas, isFormulaLanguage } from '../src/index.js'

/* A formula in a line of words. */

const tex = (s: string) => formulas(s).map((f) => f.tex)

test('a formula between two dollars is found, with where it stands', () => {
  assert.deepEqual(formulas('Energy is $E = mc^2$, roughly.'), [{ index: 10, text: '$E = mc^2$', tex: 'E = mc^2' }])
  assert.deepEqual(tex('$a$ and $b_{1}$ and $\\frac{1}{2}$'), ['a', 'b_{1}', '\\frac{1}{2}'])
  assert.deepEqual(tex('($x$)'), ['x'])
  assert.deepEqual(tex('$x$.'), ['x'])
})

test('money is not a formula', () => {
  for (const s of [
    'It costs $5 and $10.',
    'It costs $5-$10.',
    'Between $5 to $10',
    'US$5 and US$6',
    '$HOME/$USER',
    'cd $HOME and $PATH',
    'a$b$c',
    '$ x $',
    '$x $',
    '$ x$',
    '$$',
    '$$x$$',
    '$',
    '$x',
  ]) {
    assert.deepEqual(tex(s), [], s)
  }
})

test('a dollar after a backslash is a dollar sign, inside a formula and out', () => {
  assert.deepEqual(tex('\\$5 and $x$'), ['x'])
  assert.deepEqual(tex('$a\\$b$'), ['a\\$b'])
  assert.deepEqual(tex('\\\\$x$'), ['x'])
})

test('a formula stays on its line', () => {
  assert.deepEqual(tex('$a\nb$'), [])
  assert.deepEqual(tex('$a$\n$b$'), ['a', 'b'])
})

/* How long it takes is not asserted here — `pnpm bench` holds budgets.
   That a line made of openings is read as none, and one of formulas as
   all of them, is. */
test('a line of dollars is read, and a long stretch is not one formula', () => {
  assert.deepEqual(tex('$a '.repeat(100_000)), [])
  assert.equal(tex('$a$ '.repeat(50_000)).length, 50_000)
  assert.deepEqual(tex(`$a${'b'.repeat(3000)}$`), [])
})

test('a block is a formula when its language says math', () => {
  assert.equal(isFormulaLanguage('math'), true)
  assert.equal(isFormulaLanguage('KaTeX'), true)
  assert.equal(isFormulaLanguage('latex'), false)
  assert.equal(isFormulaLanguage(null), false)
})
