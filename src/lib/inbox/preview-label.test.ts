import { describe, it, expect } from 'vitest'
import { previewLabel, fallbackPreviewText } from './preview-label'

const t = (k: string) => 'T:' + k

describe('previewLabel', () => {
  it('traduce los literales conocidos', () => {
    expect(previewLabel('[audio]', t)).toBe('T:voiceMessage')
    expect(previewLabel('[image]', t)).toBe('T:photo')
    expect(previewLabel('[sticker]', t)).toBe('T:sticker')
    expect(previewLabel(' [video] ', t)).toBe('T:video')
  })

  it('deja tal cual lo desconocido o con texto alrededor', () => {
    expect(previewLabel('[order]', t)).toBe('[order]')
    expect(previewLabel('hola [audio]', t)).toBe('hola [audio]')
    expect(previewLabel('[AUDIO]', t)).toBe('[AUDIO]')
  })

  it('devuelve cadena vacia para null o vacio', () => {
    expect(previewLabel(null, t)).toBe('')
    expect(previewLabel('', t)).toBe('')
  })
})

describe('fallbackPreviewText', () => {
  it('usa el texto o el tipo entre corchetes', () => {
    expect(fallbackPreviewText(null, 'image')).toBe('[image]')
    expect(fallbackPreviewText('hola', 'text')).toBe('hola')
    expect(fallbackPreviewText(null, null)).toBe('')
  })
})
