export type CameraPreset = { id: string; name: string; media: Blob }
export type CameraProfile = { active: string; presets: CameraPreset[] }

export function cameraKey(track: MediaStreamTrack) {
  const id = track.getSettings().deviceId
  return id && id !== 'default' ? id : undefined
}

export function addPreset(profile: CameraProfile, name: string, media: Blob): CameraProfile {
  name = name.trim()
  if (!name || name.length > 50) throw Error('Name this background in 50 characters or fewer.')
  if (['off', 'blur', ...profile.presets.map((p) => p.name.toLowerCase())].includes(name.toLowerCase()))
    throw Error('Choose a different name for this camera.')
  const photo = ['image/jpeg', 'image/webp', 'image/png'].includes(media.type)
  if (!photo && !['video/mp4', 'video/webm', 'video/quicktime'].includes(media.type))
    throw Error('Use JPG, PNG, WebP, MP4, MOV or WebM.')
  const mb = photo ? 20 : 150
  if (!media.size || media.size > mb * 1024 * 1024) throw Error('Choose a file up to ' + mb + ' MB.')
  const id = crypto.randomUUID()
  // Keep the bytes locally, without the original File name or path.
  return { active: id, presets: [...profile.presets, { id, name, media: media.slice(0, media.size, media.type) }] }
}

export function activeMedia(profile: CameraProfile) {
  if (profile.active === 'off' || profile.active === 'blur') return undefined
  const preset = profile.presets.find((p) => p.id === profile.active)
  if (!preset || !(preset.media instanceof Blob) || !preset.media.size) throw Error('Missing saved background.')
  return preset.media
}

// Each write commits the selection and its assets together. Structured cloning
// stores local media as blobs without serializing large clips as base64.
export async function cameraProfile(key: string, save?: CameraProfile): Promise<CameraProfile> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('evani-camera-backgrounds', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('cameras')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
  try {
    return await new Promise<CameraProfile>((resolve, reject) => {
      const tx = db.transaction('cameras', save ? 'readwrite' : 'readonly')
      const store = tx.objectStore('cameras')
      const request = save ? store.put(save, key) : store.get(key)
      tx.onabort = () => reject(tx.error)
      tx.oncomplete = () => {
        const profile = save ?? request.result
        if (profile === undefined) return resolve({ active: 'off', presets: [] })
        if (typeof profile?.active !== 'string' || !Array.isArray(profile.presets)) return reject(Error())
        resolve(profile)
      }
    })
  } finally {
    db.close()
  }
}
