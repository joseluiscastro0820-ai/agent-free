/**
 * Click-to-WhatsApp: el primer mensaje de quien llega desde un anuncio/post
 * trae messages[].referral. Este helper puro valida y sanea ese objeto antes
 * de guardarlo o mostrarlo.
 */
export interface AdReferral {
  source_url: string | null
  source_id: string | null
  /** 'ad' | 'post' | otro (truncado) */
  source_type: string | null
  headline: string | null
  body: string | null
  media_type: 'image' | 'video' | null
  image_url: string | null
  video_url: string | null
  thumbnail_url: string | null
  ctwa_clid: string | null
}

const LIMITS = { id: 200, type: 20, headline: 300, body: 1000, clid: 500, url: 2048 } as const

function str(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  return s ? s.slice(0, max) : null
}

export function safeHttpsUrl(v: unknown): string | null {
  const s = str(v, LIMITS.url)
  if (!s) return null
  try {
    const u = new URL(s)
    return u.protocol === 'https:' ? u.toString() : null
  } catch {
    return null
  }
}

/** Devuelve null si raw no es objeto o no trae ningun dato util. */
export function parseReferral(raw: unknown): AdReferral | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const mt = r.media_type === 'image' || r.media_type === 'video' ? r.media_type : null
  const out: AdReferral = {
    source_url: safeHttpsUrl(r.source_url),
    source_id: str(r.source_id, LIMITS.id),
    source_type: str(r.source_type, LIMITS.type),
    headline: str(r.headline, LIMITS.headline),
    body: str(r.body, LIMITS.body),
    media_type: mt,
    image_url: safeHttpsUrl(r.image_url),
    video_url: safeHttpsUrl(r.video_url),
    thumbnail_url: safeHttpsUrl(r.thumbnail_url),
    ctwa_clid: str(r.ctwa_clid, LIMITS.clid),
  }
  return out.source_id || out.source_url || out.headline || out.body ? out : null
}

/** Clave para decidir si un referral es "otro anuncio". */
export function referralKey(r: AdReferral | null | undefined): string | null {
  return r ? (r.source_id ?? r.source_url ?? null) : null
}

/** true si hay que guardar `next` sobre `prev` (no hay prev, o es otro anuncio). */
export function shouldStoreReferral(prev: unknown, next: AdReferral): boolean {
  const prevKey = referralKey(parseReferral(prev))
  return prevKey === null || prevKey !== referralKey(next)
}
