// Gives every script and the style sheet a version made from its contents, so
// that browsers never mix old files with new ones. Run after any change:
//   node stamp.mjs
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const read = async name => (await readFile(new URL(name, import.meta.url), 'utf8')).replaceAll('\r\n', '\n')
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 10)

// The page as it should be for the files as they are.
export async function stamp() {
  const found = new Map()
  const walk = async name => {
    if (found.has(name)) return
    found.set(name, '')
    const text = await read(name)
    found.set(name, hash(text))
    for (const [, next] of text.matchAll(/(?:from |resolve\()'\.\/([\w-]+\.js)'/g)) await walk(next)
  }
  await walk('app.js')
  const page = await read('index.html'), app = found.get('app.js'), style = hash(await read('style.css'))
  found.delete('app.js')
  const imports = Object.fromEntries([...found].sort().map(([name, v]) => ['./' + name, `./${name}?v=${v}`]))
  const next = page
    .replace(/(<script type="importmap">).*?(<\/script>)/s, (_, a, b) => a + JSON.stringify({ imports }) + b)
    .replace(/app\.js(\?v=\w*)?"/, `app.js?v=${app}"`).replace(/style\.css(\?v=\w*)?"/, `style.css?v=${style}"`)
  const mark = /(<meta name="version" content=")\w*/
  return { page, next: next.replace(mark, (_, a) => a + hash(next.replace(mark, '$1'))), files: [...found.keys(), 'app.js'] }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { page, next, files } = await stamp()
  if (next !== page) await writeFile(new URL('index.html', import.meta.url), next)
  console.log(next === page ? 'Already up to date' : `Stamped ${files.length + 1} files`)
}
