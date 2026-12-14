export const api = window.studio
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)
