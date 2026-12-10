/**
 * The marks on the keys.
 *
 * A mark is only worth having if Companion really draws it, in one colour, on
 * every machine. That can't be decided here — it needs Companion's own fonts
 * and canvas — so tools/glyph-check.mjs renders each one through them and
 * records the result, and these tests hold the table to that record. Adding a
 * mark without re-running the tool fails, which is the point: the last way to
 * find out that a glyph is a missing-glyph box should not be a show.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { load } from '../../../test/ctlmock.js'
import { buildControlActions, buildControlPresets } from '../definitions.js'
import type { Catalogue } from '../types.js'
import { GLYPH_PNG } from './glyph-images.js'
import { GLYPH_BADGE, GLYPH_DISPLAY_ONLY, GLYPH_FOR_CONTROL, GLYPH_NATIVE } from './glyph-map.js'
import { GLYPH, glyphImage, KEY_LOOKS, type Mark } from './labels.js'

interface Verified {
	companion: string
	glyphs: Record<string, { codepoint: string; drawn: boolean; mono: boolean; needsEmoji: boolean }>
}
const record = JSON.parse(
	readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'glyphs-verified.json'), 'utf8'),
) as Verified

const marks = Object.entries(GLYPH) as [string, Mark][]

describe('every mark was drawn by Companion before it was used', () => {
	it('the record covers the table, and nothing else', () => {
		expect(Object.keys(record.glyphs).sort()).toEqual(marks.map(([n]) => n).sort())
	})

	for (const [name, mark] of marks) {
		it(`${name}: drawn, in one colour, without the emoji font`, () => {
			const r = record.glyphs[name]
			expect(r, `${name} is not in glyphs-verified.json — run tools/glyph-check.mjs --write`).toBeTruthy()
			expect(`U+${mark.char.codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0')}`).toBe(r.codepoint)
			expect(r.drawn, `${name} draws nothing, or draws the missing-glyph box`).toBe(true)
			// An emoji is painted in its own colours, so a feedback could not light it.
			expect(r.mono, `${name} is drawn in colour, so a feedback cannot recolour it`).toBe(true)
			expect(r.needsEmoji, `${name} comes from the emoji font`).toBe(false)
		})
	}

	it('each mark is one character — a key has room for one', () => {
		for (const [name, mark] of marks) expect([...mark.char].length, name).toBe(1)
	})

	it('a scale is a nudge, not a redesign', () => {
		for (const [name, mark] of marks) {
			if (mark.scale === undefined) continue
			expect(mark.scale, name).toBeGreaterThanOrEqual(0.6)
			expect(mark.scale, name).toBeLessThanOrEqual(1.6)
		}
	})
})

describe('a marked key', () => {
	type Json = Record<string, any>
	const catOf = (app: string): Catalogue => {
		const fx = load(`${app}.json`)
		return { app: fx.app.id, name: fx.app.name, version: 'x', hash: 'h', ...fx.catalogue } as Catalogue
	}
	const presets = (app: string): Record<string, Json> =>
		buildControlPresets(catOf(app), app).presets as Record<string, Json>
	const elements = (p: Json): Json[] => p.elements as Json[]
	const el = (p: Json, id: string): Json | undefined => elements(p).find((e) => e.id === id)

	it('carries the mark above its word, both as their own elements', () => {
		const p = presets('sr').p_sr__record
		// REC is in the drawn set, so its mark is the image, not the character.
		expect(el(p, 'mark')?.base64Image).toBe(GLYPH_PNG.record)
		expect(el(p, 'label')?.text).toBe('REC')
		// the word sits below the mark, and inside the key
		expect((el(p, 'mark') as Json).y).toBeLessThan((el(p, 'label') as Json).y)
		expect((el(p, 'label') as Json).y + (el(p, 'label') as Json).height).toBeLessThanOrEqual(100)
	})

	it('leaves the mark clear of the show-critical bar', () => {
		const p = presets('sr').p_sr__stop // Stop is critical: it stops a take
		expect(el(p, 'critical')).toBeTruthy()
		expect((el(p, 'mark') as Json).y).toBeGreaterThanOrEqual((el(p, 'critical') as Json).height)
	})

	it('is given more of the key than its word', () => {
		const mark = el(presets('sr').p_sr__play_stop, 'mark') as Json
		const word = el(presets('sr').p_sr__play_stop, 'label') as Json
		// A drawn mark has no fontsize to compare, so the claim is about the
		// boxes: the picture leads and the word captions it.
		expect(mark.height as number).toBeGreaterThan(word.height as number)
	})

	it('changes nothing for a control with no mark', () => {
		// Not `sr.show`: the drawn set marks that one. Every app's window
		// toggle is a noun with no mark in either vocabulary.
		const p = presets('sr').p_sr__window
		expect(el(p, 'mark')).toBeUndefined()
		expect(el(p, 'label')?.height).toBe(100)
	})

	it('a drawn mark carries no colour of its own', () => {
		// The design rule, enforced where it is drawn rather than only in the
		// artwork: the ring and the panel say what the state is. A glyph with
		// a colour on it would fight them in exactly one state.
		for (const app of ['bridge', 'tlt', 'ptt', 'tct', 'cxc', 'sr']) {
			for (const [pid, preset] of Object.entries(presets(app))) {
				const mark = el(preset, 'mark')
				if (mark?.type !== 'image') continue
				expect(mark.color, `${pid} tints its glyph`).toBeUndefined()
			}
		}
	})

	it('every control the map names wears that glyph, and no other', () => {
		// The pairing labels.test.ts holds for words, held here for pictures:
		// a map entry that never reaches a key is dead artwork, and a key
		// drawn from the wrong entry is worse.
		let checked = 0
		for (const app of ['bridge', 'tlt', 'ptt', 'tct', 'cxc', 'sr']) {
			const built = presets(app)
			for (const c of catOf(app).controls ?? []) {
				const want = GLYPH_FOR_CONTROL[c.id]
				if (!want) continue
				const pid = `p_${c.id.replace(/\./g, '__')}`
				// A number that can be read wears its glyph as a badge on its
				// readout tile instead of on a key of its own.
				const key = built[pid]
				const tile = built[`${pid}__show`]
				if (!key && !tile) continue // a kind that draws nothing of its own
				const worn = key ? el(key, 'mark')?.base64Image : el(tile, 'badge')?.base64Image
				expect(worn, c.id).toBe(GLYPH_PNG[want])
				checked++
			}
		}
		// A resolver that silently returned nothing would pass every line above.
		expect(checked).toBeGreaterThan(60)
	})

	it('the scene and action keys are the ones that ask: no fixed-number twins', () => {
		// The operator, 10 Dec: one CUE SCENE and one CUE ACTION, and they open
		// the chooser. The fixed-number controls keep their actions (on a key
		// someone has already built, or set by hand) but get no preset.
		const cxc = presets('cxc')
		expect(cxc['p_cxc__insert-cue-scene']).toBeUndefined()
		expect(cxc['p_cxc__insert-cue-action']).toBeUndefined()
		expect(el(cxc['p_cxc__insert-cue-scene-ask'], 'label')?.text).toBe('CUE\nSCENE')
		expect(el(cxc['p_cxc__insert-cue-action-ask'], 'label')?.text).toBe('CUE\nACTION')
		const actions = Object.keys(buildControlActions(catOf('cxc'), async () => undefined))
		expect(actions).toEqual(expect.arrayContaining(['ctl_cxc__insert-cue-scene', 'ctl_cxc__insert-cue-action']))
	})

	it('the cue keys that ask open the dialog, and wear the same marks as the fixed ones (#873)', () => {
		// The operator, 6 Dec: a key that opens Console Control's picker rather
		// than inserting a number fixed on the key. A plain press, no value.
		for (const [id, mark] of [
			['insert-cue-scene-ask', GLYPH_PNG.scene],
			['insert-cue-action-ask', GLYPH_PNG.action],
		] as const) {
			const p = presets('cxc')[`p_cxc__${id}`]
			expect(p, `${id} has no key`).toBeTruthy()
			expect(el(p, 'mark')?.base64Image).toBe(mark)
			const down = (p.steps as Json[])[0].down as Json[]
			expect(down[0].actionId).toBe(`ctl_cxc__${id}`)
		}
		// The value key stays a word, like CUE UNITY and CUE -inf beside it.
		const value = presets('cxc')['p_cxc__insert-cue-value-ask']
		expect(value, 'insert-cue-value-ask has no key').toBeTruthy()
		expect(el(value, 'mark')).toBeUndefined()
	})

	it('Previous / Next Region wear the region arrows, not the cue ones', () => {
		// The operator, 10 Dec: a styled icon of their own. Before it, the
		// region keys borrowed Previous / Next Cue's plain chevrons.
		const cxc = presets('cxc')
		expect(el(cxc['p_cxc__prev-region'], 'mark')?.base64Image).toBe(GLYPH_PNG.region_prev)
		expect(el(cxc['p_cxc__next-region'], 'mark')?.base64Image).toBe(GLYPH_PNG.region_next)
		expect(GLYPH_PNG.region_prev).not.toBe(GLYPH_PNG.prev)
		expect(GLYPH_PNG.region_next).not.toBe(GLYPH_PNG.next)
		// #905: Console Recorder's region keys wear the same pair, and its
		// marker-or-region keys keep the marker arrows.
		const sr = presets('sr')
		expect(el(sr.p_sr__prev_region, 'mark')?.base64Image).toBe(GLYPH_PNG.region_prev)
		expect(el(sr.p_sr__next_region, 'mark')?.base64Image).toBe(GLYPH_PNG.region_next)
		expect(el(sr.p_sr__prev_region, 'label')?.text).toBe('PREV\nREGION')
		expect(el(sr.p_sr__prev, 'mark')?.base64Image).toBe(GLYPH_PNG.marker_prev)
	})

	it('and only where the drafts drew one', () => {
		// Five other stateless numbers are not keys anyone asked for.
		expect(presets('cxc')['p_cxc__go-to']).toBeUndefined()
		expect(presets('cxc')['p_cxc__go-to-marker']).toBeUndefined()
	})

	it('a readable number is badged on its readout, not given a fourth key', () => {
		const tile = presets('tlt').p_tlt__threshold__show
		expect(el(tile, 'badge')?.base64Image).toBe(GLYPH_PNG.threshold)
		// the tile already has the value, and the nudges have their own keys
		expect(presets('tlt').p_tlt__threshold).toBeUndefined()
		expect(presets('tlt').p_tlt__threshold__up).toBeTruthy()
	})

	it('a badge clears the name and the value it sits beside', () => {
		const tile = presets('ptt').p_ptt__threshold__show
		const badge = el(tile, 'badge') as Json
		const name = el(tile, 'caption') as Json
		const value = el(tile, 'value') as Json
		// beside the name, not over it — and on the right, clear of the app badge
		expect((name.x as number) + (name.width as number)).toBeLessThanOrEqual(badge.x as number)
		// and above the value
		expect((badge.y as number) + (badge.height as number)).toBeLessThanOrEqual(value.y as number)
	})

	it('the map entries nothing reads yet are exactly these, and no more', () => {
		// `controls` and `choices` are wired; `words` needs nothing, because
		// labels.ts already sets those faces as text (AUTO/LATCH, LTC/MTC, the
		// rates, GO). These three are not wiring jobs and each wants a decision:
		//
		//  display_only — the drafts draw a key with no action behind it. The
		//    nearest thing the module has is the menu-bar key, which has an
		//    action and already mirrors the app's own icon state by state, so
		//    this is a new key rather than a glyph on an old one.
		//  badges — tct.timecode could sit on the timecode readouts, but
		//    sr.disk_left is a string state with no control, so no preset shows
		//    it at all.
		//  native — src/presets.ts builds `type: 'simple'` presets, which have a
		//    style and no elements, so they cannot carry an image until they are
		//    layered, feedbacks and all.
		//
		// Pinned so new artwork cannot arrive unread: adding an entry fails here
		// until someone decides where it goes, and wiring one up means striking
		// it off deliberately.
		expect(Object.keys(GLYPH_DISPLAY_ONLY).sort()).toEqual(['ptt.state', 'tlt.talk'])
		expect(Object.keys(GLYPH_BADGE).sort()).toEqual(['sr.disk_left', 'tct.timecode'])
		expect(
			Object.entries(GLYPH_NATIVE)
				.filter(([, glyph]) => glyph)
				.map(([id]) => id)
				.sort(),
		).toEqual(['console_action_<n>', 'down_<type>', 'scene_current', 'up_<type>'])
	})

	it('resolves a choice by its value, the way the looks table is keyed', () => {
		expect(glyphImage('tct.mode=read')).toBe('read')
		expect(glyphImage('tct.mode=generate')).toBe('generate')
		expect(glyphImage('tct.mode')).toBeUndefined()
		expect(glyphImage('tct.mode=nonesuch')).toBeUndefined()
	})

	it('only marks controls the table knows, and every mark is from the vocabulary', () => {
		const chars = new Set(marks.map(([, m]) => m.char))
		for (const [id, look] of Object.entries(KEY_LOOKS))
			if (look.glyph) expect(chars.has(look.glyph.char), id).toBe(true)
	})
})
