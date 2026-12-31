// The film in the enlarger, kept in this browser so that it is there at once
// the next time. It has a database of its own: nothing here can reach a print.
const db = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('Hikinobashi film', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('last')
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})
async function change(mode, job) {
  const database = await db()
  try {
    return await new Promise((resolve, reject) => {
      const tx = database.transaction('last', mode), out = job(tx.objectStore('last'))
      tx.oncomplete = () => resolve(out)
      tx.onabort = tx.onerror = () => reject(tx.error)
    })
  } finally { database.close() }
}
// setup: film, paper and so on. film: see keep() in negative.js, with the
// photographs it was made of. Without it only the setup changes; null removes it.
export const remember = (setup, film) => change('readwrite', store => {
  store.put(setup, 'setup')
  if (film) store.put(film, 'film'); else if (film === null) store.delete('film')
})
// The picture on each cel, as the file it came from. null: that cel is not out.
const celKeys = ['cel', 'cel2', 'cel3']
export const rememberCel = (n, picture) => change('readwrite', store => { if (picture) store.put(picture, celKeys[n]); else store.delete(celKeys[n]) })
export async function recall() {
  const [setup, film, ...cels] = await change('readonly', store => ['setup', 'film', ...celKeys].map(key => store.get(key)))
  return { setup: setup.result, film: film.result, cels: cels.map(c => c.result) }
}
