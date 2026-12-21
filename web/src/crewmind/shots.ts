/*
 * The front page's pictures of the app: each at two widths, as WebP, with
 * names the build stamps so a browser keeps them for good. Its own small
 * file, apart from the page, so the front door can ask for the first
 * picture while the page's code is still on its way.
 */
const files = import.meta.glob<string>('./shots/*.webp', { eager: true, query: '?url', import: 'default' })

export type ShotName = 'board' | 'timeline' | 'chat' | 'people' | 'my-tasks'

const at = (name: ShotName, width: 1280 | 2160) => files[`./shots/${name}-${width}.webp`] ?? ''

export const shot = (name: ShotName) => ({
  src: at(name, 1280),
  srcSet: `${at(name, 1280)} 1280w, ${at(name, 2160)} 2160w`,
})

/** How wide a picture is drawn: the page's whole column at the top, seven twelfths of it in the tour beside its words. */
export const SIZES = {
  wide: '(min-width: 1120px) 1072px, calc(100vw - 48px)',
  beside: '(min-width: 1024px) 620px, calc(100vw - 48px)',
}
