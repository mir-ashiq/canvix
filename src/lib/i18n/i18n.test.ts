import { describe, expect, it } from 'vitest'
import { LOCALES, interpolate, isLocale, translate } from './index'

describe('i18n', () => {
  it('English is the identity — source text renders unchanged', () => {
    expect(translate('en', 'Add a text box')).toBe('Add a text box')
    expect(Object.keys(LOCALES.en.dict)).toHaveLength(0)
  })

  it('a translated locale returns its entry', () => {
    expect(translate('ko', 'Add a text box')).toBe('텍스트 상자 추가')
  })

  it('a missing entry falls back to the English source text', () => {
    expect(translate('ko', 'A string nobody translated yet')).toBe('A string nobody translated yet')
  })

  it('interpolates {placeholders} in source and translation alike', () => {
    expect(translate('en', '{title} search', { title: 'Photos' })).toBe('Photos search')
    expect(translate('ko', '{title} search', { title: '사진' })).toBe('사진 검색')
    expect(interpolate('{a} and {b}', { a: 1 })).toBe('1 and {b}')
  })

  it('every translation keeps the placeholders of its source', () => {
    const names = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join()
    for (const [locale, { dict }] of Object.entries(LOCALES))
      for (const [src, out] of Object.entries(dict))
        expect(names(out), `${locale}: ${src}`).toBe(names(src))
  })

  it('a ##context suffix disambiguates without changing the English text', () => {
    expect(translate('en', 'to##page range')).toBe('to')
    // no entry for the contextual key → the English text, never the raw key
    expect(translate('ko', 'to##page range')).toBe('to')
  })

  it('isLocale guards unknown values', () => {
    expect(isLocale('ko')).toBe(true)
    expect(isLocale('xx')).toBe(false)
    expect(isLocale(null)).toBe(false)
  })
})
