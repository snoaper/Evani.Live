import { useEffect, useState } from 'react'
import { request } from './channel'
import type { CalendarDraft, CalendarRequest, CalendarResponse } from './calendarTypes'

export async function send(input: CalendarRequest): Promise<CalendarResponse> {
  try {
    return await request('calendar', input)
  } catch {
    return {
      error:
        input.action === 'list'
          ? 'Unable to load the calendar. Try Refresh.'
          : 'Could not confirm the change. Refresh the calendar before trying again.',
    }
  }
}

export function useDraftImage(draft?: CalendarDraft) {
  const [loaded, setLoaded] = useState<{ version: string; image?: string; error?: string }>()
  const version = draft?.hasThumbnail && draft.version
  const id = draft?.id
  useEffect(() => {
    if (!id || !version) {
      setLoaded(undefined)
      return
    }
    let active = true
    void send({ action: 'draftThumbnail', id, version }).then((result) => {
      if (active)
        setLoaded(
          'thumbnail' in result
            ? { version, image: result.thumbnail }
            : { version, error: 'Could not load the thumbnail. Reopen this draft or replace its picture in Producer.' },
        )
    })
    return () => {
      active = false
    }
  }, [id, version])
  return version && loaded?.version === version ? loaded : undefined
}
