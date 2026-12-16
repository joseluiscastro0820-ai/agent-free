import { describe, it, expect } from 'vitest'
import { parseReferral, shouldStoreReferral, type AdReferral } from './ad-referral'

const FULL = {
  source_url: 'https://fb.me/abc',
  source_id: '120210000000',
  source_type: 'ad',
  headline: 'Oferta de verano',
  body: 'Compra hoy con descuento',
  media_type: 'image',
  image_url: 'https://scontent.xx.fbcdn.net/img.jpg',
  video_url: 'https://video.xx.fbcdn.net/v.mp4',
  thumbnail_url: 'https://scontent.xx.fbcdn.net/thumb.jpg',
  ctwa_clid: 'AffClid123',
}

describe('parseReferral', () => {
  it('conserva todos los campos de un payload completo de Meta', () => {
    const r = parseReferral(FULL)
    expect(r).not.toBeNull()
    expect(r!.source_id).toBe('120210000000')
    expect(r!.source_type).toBe('ad')
    expect(r!.headline).toBe('Oferta de verano')
    expect(r!.body).toBe('Compra hoy con descuento')
    expect(r!.media_type).toBe('image')
    expect(r!.image_url).toBe('https://scontent.xx.fbcdn.net/img.jpg')
    expect(r!.video_url).toBe('https://video.xx.fbcdn.net/v.mp4')
    expect(r!.thumbnail_url).toBe('https://scontent.xx.fbcdn.net/thumb.jpg')
    expect(r!.ctwa_clid).toBe('AffClid123')
    expect(r!.source_url).toBe('https://fb.me/abc')
  })

  it('devuelve null para null, string o array', () => {
    expect(parseReferral(null)).toBeNull()
    expect(parseReferral('hola')).toBeNull()
    expect(parseReferral([FULL])).toBeNull()
  })

  it('devuelve null para objeto vacio o solo ctwa_clid', () => {
    expect(parseReferral({})).toBeNull()
    expect(parseReferral({ ctwa_clid: 'x' })).toBeNull()
  })

  it('trunca headline de 5000 caracteres a 300', () => {
    const r = parseReferral({ source_id: '1', headline: 'a'.repeat(5000) })
    expect(r!.headline).toHaveLength(300)
  })

  it('solo acepta URLs https', () => {
    expect(parseReferral({ source_id: '1', source_url: 'http://fb.me/x' })!.source_url).toBeNull()
    expect(parseReferral({ source_id: '1', source_url: 'javascript:alert(1)' })!.source_url).toBeNull()
    expect(parseReferral({ source_id: '1', source_url: 'no url' })!.source_url).toBeNull()
    expect(parseReferral({ source_id: '1', source_url: 'https://fb.me/x' })!.source_url).toBe('https://fb.me/x')
  })

  it('media_type desconocido queda en null', () => {
    expect(parseReferral({ source_id: '1', media_type: 'gif' })!.media_type).toBeNull()
  })

  it('no incluye campos desconocidos', () => {
    const r = parseReferral({ ...FULL, foo: 'bar' })!
    expect(Object.keys(r)).not.toContain('foo')
    expect(Object.keys(r).sort()).toEqual(Object.keys(parseReferral(FULL)!).sort())
  })

  it('valores no string quedan en null', () => {
    const r = parseReferral({ source_id: '1', headline: 123 })!
    expect(r.headline).toBeNull()
  })
})

describe('shouldStoreReferral', () => {
  const next = parseReferral({ source_id: 'A1', source_url: 'https://fb.me/a' }) as AdReferral

  it('true si no hay referral previo', () => {
    expect(shouldStoreReferral(null, next)).toBe(true)
  })

  it('false con el mismo source_id', () => {
    expect(shouldStoreReferral({ source_id: 'A1' }, next)).toBe(false)
  })

  it('true con source_id distinto', () => {
    expect(shouldStoreReferral({ source_id: 'B2' }, next)).toBe(true)
  })

  it('false sin source_id pero con el mismo source_url', () => {
    const n = parseReferral({ source_url: 'https://fb.me/a' }) as AdReferral
    expect(shouldStoreReferral({ source_url: 'https://fb.me/a' }, n)).toBe(false)
  })
})
