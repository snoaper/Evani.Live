// One tab's most recent take. Keep blobs off the JS heap during long sessions.
const db = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('evani-recordings', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('chunks', { autoIncrement: true })
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})
export async function chunks(op: 'clear' | 'read' | 'write', data?: Blob): Promise<Blob[]> {
  const database = await db
  return new Promise((resolve, reject) => {
    const tx = database.transaction('chunks', op === 'read' ? 'readonly' : 'readwrite')
    const store = tx.objectStore('chunks')
    const r = op === 'clear' ? store.clear() : op === 'read' ? store.getAll() : store.add(data)
    tx.oncomplete = () => resolve(op === 'read' ? (r.result as Blob[]) : [])
    tx.onabort = () => reject(tx.error)
  })
}
