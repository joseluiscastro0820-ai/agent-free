/**
 * Traduce al renderizar los literales "[audio]", "[image]"... que el webhook
 * guarda como vista previa cuando el mensaje no tiene texto.
 */
export type PreviewKey =
  | 'photo' | 'video' | 'document' | 'voiceMessage' | 'sticker'
  | 'location' | 'contact' | 'interactive' | 'unsupported'

const MAP: Record<string, PreviewKey> = {
  image: 'photo',
  video: 'video',
  document: 'document',
  audio: 'voiceMessage',
  voice: 'voiceMessage',
  sticker: 'sticker',
  location: 'location',
  contacts: 'contact',
  interactive: 'interactive',
  button: 'interactive',
  unsupported: 'unsupported',
}

/** "[audio]" -> "voiceMessage"; cualquier otro texto -> null (se muestra tal cual). */
export function previewKey(text: string | null | undefined): PreviewKey | null {
  const m = /^\[([a-z_]+)\]$/.exec((text ?? '').trim())
  return m ? MAP[m[1]] ?? null : null
}

export function previewLabel(
  text: string | null | undefined,
  t: (key: PreviewKey) => string,
): string {
  const k = previewKey(text)
  return k ? t(k) : text ?? ''
}

/** Literal que guarda el webhook cuando no hay texto: mismo formato en realtime. */
export function fallbackPreviewText(
  contentText: string | null | undefined,
  contentType: string | null | undefined,
): string {
  return contentText || (contentType ? `[${contentType}]` : '')
}
