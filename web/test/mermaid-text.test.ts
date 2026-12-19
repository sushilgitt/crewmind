import { test } from 'node:test'
import assert from 'node:assert/strict'
import { looksLikeMermaid } from '../src/data/mermaidText.js'

/* Words that read as a diagram. */

test('the diagrams Mermaid opens with are diagrams', () => {
  for (const text of [
    'flowchart LR\n  A --> B',
    'graph TD\nA-->B',
    'graph TD;\n  A-->B;',
    'sequenceDiagram\n  Alice->>Bob: Hi',
    'classDiagram\n  Animal <|-- Duck',
    'stateDiagram-v2\n  [*] --> Still',
    'stateDiagram\n  [*] --> Still',
    'erDiagram\n  CUSTOMER ||--o{ ORDER : places',
    'gantt\n  title A plan\n  dateFormat YYYY-MM-DD',
    'pie title Pets\n  "Dogs" : 386',
    'pie\n  "Dogs" : 386',
    'journey\n  title My day',
    'gitGraph\n  commit',
    'mindmap\n  root((mindmap))',
    'timeline\n  title History\n  2002 : LinkedIn',
    'quadrantChart\n  title Reach',
    'requirementDiagram\n  requirement test_req {',
    'C4Context\n  title System Context',
    'sankey-beta\nA,B,10',
    'xychart-beta\n  title "Sales"',
    'block-beta\n  columns 3',
    'packet-beta\n  0-15: "Source Port"',
    'architecture-beta\n  group api(cloud)[API]',
    'kanban\n  Todo\n    [Write]',
  ]) {
    assert.equal(looksLikeMermaid(text), true, text)
  }
})

test('blank lines, comments, an init directive and a front matter before it are passed over', () => {
  assert.equal(looksLikeMermaid('\n\n%% the flow\nflowchart LR\n  A --> B\n'), true)
  assert.equal(looksLikeMermaid('%%{init: {"theme": "dark"}}%%\ngraph LR\n  A --> B'), true)
  assert.equal(looksLikeMermaid('---\ntitle: Checkout\nconfig:\n  look: neo\n---\nflowchart TD\n  A --> B'), true)
  assert.equal(looksLikeMermaid('\r\nsequenceDiagram\r\n  A->>B: hi\r\n'), true)
})

test('prose that opens with a diagram word is prose', () => {
  for (const text of [
    'graph',
    'graph\nThe numbers went up.',
    'graph of the week\nup and to the right',
    'Graph TD\n  A --> B',
    'flowchart\n  A --> B',
    'flowchart of the release\nfirst we build',
    'pie is good\nespecially apple',
    'pie\nwas eaten',
    'timeline\n- March: kickoff\n- April: ship',
    'journey\nWe went to Lyon.',
    'gantt\nlater',
    'kanban\nmoved to Done',
    'mindmap\nideas for later',
  ]) {
    assert.equal(looksLikeMermaid(text), false, text)
  }
})

test('one line is never a diagram, nor is anything that is not words', () => {
  assert.equal(looksLikeMermaid('flowchart LR'), false)
  assert.equal(looksLikeMermaid('sequenceDiagram\n\n%% only a comment'), false)
  assert.equal(looksLikeMermaid(''), false)
  assert.equal(looksLikeMermaid('   \n  '), false)
  assert.equal(looksLikeMermaid('---\ntitle: no end'), false)
  assert.equal(looksLikeMermaid(null), false)
  assert.equal(looksLikeMermaid(42), false)
  assert.equal(looksLikeMermaid('const a = 1\nconst b = 2'), false)
})
