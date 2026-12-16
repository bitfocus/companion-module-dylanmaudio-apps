/**
 * The Action Recorder on a desk that reports its own dB (the 1.2.0 review,
 * Dec 2026). A fader move becomes a "Fader: set" action in dB, and that dB
 * must be the desk's: an SQ's wire value, run through the dLive's 0–127
 * table, clamps to the top and records about +10 dB, which a playback would
 * then send to the console.
 */
import { describe, expect, it } from 'vitest'
import DliveInstance from './main.js'
import { DEFAULT_CONFIG } from './config.js'

type Recorded = { actionId: string; options: Record<string, unknown> }

function recorder(): { feed: (ev: Record<string, unknown>) => void; recorded: Recorded[] } {
	const recorded: Recorded[] = []
	const inst = new DliveInstance({ _isInstanceContext: true, id: 't', label: 'rec-test', upgradeScripts: [] }) as any
	inst.config = { ...DEFAULT_CONFIG }
	inst.recordAction = (a: Recorded) => recorded.push(a)
	inst.handleStartStopRecordActions(true)
	return { feed: (ev) => inst.onEvent(ev), recorded }
}

describe('the Action Recorder', () => {
	it('records an SQ fader move at the dB the desk reported', () => {
		const { feed, recorded } = recorder()
		feed({ kind: 'fader', type: 'input', index: 5, level: 12000, db: -4.5 })
		expect(recorded).toEqual([{ actionId: 'fader', options: { type: 'input', index: 5, db: '-4.5', fade: 0 } }])
	})

	it('records a dB-only desk, and a reported −∞ as -inf', () => {
		const { feed, recorded } = recorder()
		feed({ kind: 'fader', type: 'input', index: 1, db: -20 })
		feed({ kind: 'fader', type: 'input', index: 2, level: 0, db: null })
		expect(recorded.map((r) => r.options.db)).toEqual(['-20.0', '-inf'])
	})

	it('still records a dLive lv through the measured table', () => {
		const { feed, recorded } = recorder()
		feed({ kind: 'fader', type: 'input', index: 1, level: 107 })
		expect(recorded[0]?.options.db).toBe('0.0')
	})
})
