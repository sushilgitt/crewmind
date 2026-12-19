/**
 * Markdown an agent writes, as the document the editor keeps — the parser
 * itself is in the shared schema (`shared-schema/src/markdown.ts`), since
 * the web reads a Markdown attachment with it too.
 * The server still runs it only inside the pool's workers.
 */
export * from '@tracker/shared-schema/markdown'
