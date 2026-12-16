/**
 * The Surface-socket actions refuse (#55). The MIDI Bridge has one console
 * connection, the MixRack's, and these bytes mean something else there:
 * on the Virtual dLive, "cue list: recall ID 11" recalled SCENE 12. A key
 * marked "cue" must not move the show to the wrong scene, so they send
 * nothing and say why.
 */
import { describe, expect, it } from 'vitest'
import { buildActions } from './actions.js'
import { stepFromDb } from './protocol/levels.js'
import { DEFAULT_CONFIG } from './config.js'
import type { ModuleContext } from './context.js'

type Json = Record<string, any>

function ctxOf(): { ctx: ModuleContext; sent: Json[]; logs: string[] } {
	const sent: Json[] = []
	const logs: string[] = []
	const ctx = {
		link: {
			send: (intent: Json) => sent.push(intent),
			state: { currentScene: undefined },
			subscriptions: { touch: () => undefined, remove: () => undefined },
		},
		config: { ...DEFAULT_CONFIG, goCc: 85, goValue: 127, nextCc: 86, nextValue: 127, prevCc: 87, prevValue: 127 },
		actionsMap: [],
		label: 'midi_bridge',
		log: (_level: string, message: string) => logs.push(message),
		reloadShowFile: async () => undefined,
		resync: () => undefined,
	} as unknown as ModuleContext
	return { ctx, sent, logs }
}

const SURFACE = ['scene_go', 'scene_next', 'scene_prev', 'cue_list_recall', 'surface_cc']

describe('Surface-socket actions', () => {
	for (const id of SURFACE) {
		it(`${id} sends nothing, and the log says why`, async () => {
			const { ctx, sent, logs } = ctxOf()
			const def = buildActions(ctx)[id]
			expect(def, id).toBeDefined()
			await def?.callback({ options: { id: 11, cc: 85, value: 127 } }, {})
			expect(sent, id).toEqual([])
			expect(logs.join(' '), id).toMatch(/Surface socket/)
		})
	}

	it('says so in the name too, so the action list shows it', () => {
		const defs = buildActions(ctxOf().ctx)
		for (const id of SURFACE) expect(defs[id]?.name, id).toMatch(/Surface socket/)
	})

	it('scene recall still goes out — it is a MixRack message', async () => {
		const { ctx, sent } = ctxOf()
		await buildActions(ctx).scene_recall?.callback({ options: { scene: 12 } }, {})
		// Both keys leave the action; BridgeLink drops whichever the console
		// cannot use, because only it knows the family. An empty number box
		// means "the Scene field is the number", which is true on every desk
		// where place and number coincide.
		expect(sent).toEqual([{ op: 'scene', scene: 12, scene_number: 12 }])
	})

	it('carries a decimal scene number no integer field could hold', async () => {
		// the SD11, 27 Oct: a snapshot inserted between 1 and 2 is numbered 1.50
		const { ctx, sent } = ctxOf()
		await buildActions(ctx).scene_recall?.callback({ options: { scene: 2, scene_number: '1.5' } }, {})
		expect(sent).toEqual([{ op: 'scene', scene: 2, scene_number: 1.5 }])
	})

	it('carries the scene list only when the button names one', async () => {
		// A DM7 Compact keeps two lists (Client API v1 §8). An EMPTY box must
		// send no field at all: the bridge answers 400 bad_intent for
		// `scene_list: ""`, so an empty string would refuse every recall on
		// every desk. BridgeLink drops the field again where the console
		// declares no lists.
		const { ctx, sent } = ctxOf()
		const defs = buildActions(ctx)
		await defs.scene_recall?.callback({ options: { scene: 1, scene_number: '2.5', scene_list: 'B' } }, {})
		await defs.scene_recall?.callback({ options: { scene: 1, scene_number: '2.5', scene_list: '' } }, {})
		await defs.scene_recall?.callback({ options: { scene: 1, scene_number: '2.5', scene_list: '  ' } }, {})
		expect(sent).toEqual([
			{ op: 'scene', scene: 1, scene_number: 2.5, scene_list: 'B' },
			{ op: 'scene', scene: 1, scene_number: 2.5 },
			{ op: 'scene', scene: 1, scene_number: 2.5 },
		])
	})

	it('refuses a scene number that is not one, rather than recalling something else', async () => {
		// run() logs and swallows, as it does for a bad dB value: a typo must
		// not fall back to the Scene field and recall a different snapshot.
		const { ctx, sent, logs } = ctxOf()
		await buildActions(ctx).scene_recall?.callback({ options: { scene: 1, scene_number: 'two' } }, {})
		expect(sent).toEqual([])
		expect(logs.join('\n')).toMatch(/not a scene number/)
	})
})

/**
 * The 1.2.0 review (Bitfocus, Dec 2026): on every family but the dLive a
 * fader's `level` is the desk's own wire value — an SQ's runs to 16,384 —
 * and the dLive's 0–127 table clamps it to the top, about +10 dB. The desk's
 * own dB is the honest figure; a dB-only desk (the DiGiCo SD) has no wire
 * level at all.
 */
describe('a fader on a desk that reports its own dB', () => {
	function faderCtx(strip: { level?: number; db?: number | null }) {
		const fades: Json[] = []
		const queries: Json[] = []
		const logs: string[] = []
		const ctx = {
			link: {
				send: () => undefined,
				fadeTo: (ref: Json, target: Json, fade: number) => fades.push({ ref, target, fade }),
				query: (intent: Json) => queries.push(intent),
				state: { strip: () => ({ level: strip.level, db: strip.db }) },
				subscriptions: { touch: () => undefined, remove: () => undefined },
			},
			config: { ...DEFAULT_CONFIG },
			actionsMap: [],
			label: 'midi_bridge',
			log: (_level: string, message: string) => logs.push(message),
		} as unknown as ModuleContext
		return { defs: buildActions(ctx), fades, queries, logs }
	}
	const ch = { type: 'input', index: 3 }

	it('learns the desk’s dB, not its wire value through the dLive table', () => {
		const sq = faderCtx({ level: 12000, db: -6.5 })
		expect(sq.defs.fader?.learn?.({ options: { ...ch, db: '0', fade: 0 } }, undefined as never)).toEqual({
			db: '-6.5',
		})
		// the DiGiCo SD: dB only, no wire level
		const sd = faderCtx({ db: -12 })
		expect(sd.defs.fader?.learn?.({ options: { ...ch, db: '0', fade: 0 } }, undefined as never)).toEqual({
			db: '-12.0',
		})
		const off = faderCtx({ level: 0, db: null })
		expect(off.defs.fader?.learn?.({ options: { ...ch, db: '0', fade: 0 } }, undefined as never)).toEqual({
			db: '-inf',
		})
	})

	it('still learns a dLive lv through the measured table', () => {
		const dlive = faderCtx({ level: 107 })
		expect(dlive.defs.fader?.learn?.({ options: { ...ch, db: '0', fade: 0 } }, undefined as never)).toEqual({
			db: '0.0',
		})
	})

	it('nudges a dB-only desk at once, instead of asking it forever', async () => {
		const sd = faderCtx({ db: -10 })
		await sd.defs.fader_step?.callback({ options: { ...ch, delta: 2, fade: 0 } }, {})
		expect(sd.queries).toEqual([])
		expect(sd.fades).toEqual([{ ref: ch, target: { db: -8 }, fade: 0 }])
	})

	it('steps from the desk’s own dB, and takes a reported −∞ as a level', async () => {
		const sq = faderCtx({ level: 12000, db: -3 })
		await sq.defs.fader_step?.callback({ options: { ...ch, delta: -1, fade: 0 } }, {})
		expect(sq.fades[0]?.target).toEqual({ db: -4 })
		// null is −∞: up from there is the bottom of the scale, not the dLive table's reading of wire 0
		// (a wire value the dLive table would read as the top of the scale)
		const off = faderCtx({ level: 12000, db: null })
		await off.defs.fader_step?.callback({ options: { ...ch, delta: 3, fade: 0 } }, {})
		expect(off.queries).toEqual([])
		expect(off.fades[0]?.target).toEqual({ db: stepFromDb(null, 3) })
		expect((off.fades[0]?.target as { db: number }).db).toBeLessThan(-50)
	})

	it('asks the desk only when it has reported neither a level nor a dB', async () => {
		const unknown = faderCtx({})
		await unknown.defs.fader_step?.callback({ options: { ...ch, delta: 1, fade: 0 } }, {})
		expect(unknown.fades).toEqual([])
		expect(unknown.queries).toHaveLength(1)
		expect(unknown.logs.join(' ')).toMatch(/not known yet/)
	})
})
