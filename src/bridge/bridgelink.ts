/**
 * BridgeLink — the module as a MIDI Bridge lane (Client API v1).
 *
 * Spec: monorepo docs/bridge-client-api-v1.md; wire shapes pinned by
 * fixtures/api/exchanges.json (authored bridge-side, vendored here).
 *
 * Division of labour versus direct mode: the bridge owns the console
 * socket, the state mirror, the heartbeat and timed
 * fades. This side is deliberately thin — hello, one snapshot, an SSE
 * delta stream mapped into the same ConsoleState the feedbacks already
 * read, and commands posted as fixture-contract intents. Ops the API
 * does not encode first-class ride `{"op":"raw"}` using the module's
 * own encoder, so the full action set keeps working.
 *
 * v1.1 feedback coverage via the bridge mirror: mutes, faders, names,
 * colours, scene, connection. The param family (assigns, HPF, preamp,
 * sends) has no mirror paths yet — those feedbacks stay at their
 * optimistic/local values in bridge mode and `diag().unsupported`
 * says so.
 */

import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { CHANNEL_TABLE, isChannelType, type ChannelRef, type Colour } from '../protocol/channels.js'
import { encode, toHex } from '../protocol/encode.js'
import { dbToLv } from '../protocol/levels.js'
import { intentSocket, type ConsoleEvent, type Intent } from '../protocol/intents.js'
import { ConsoleState, CONNECTION_PATH } from '../state/model.js'
import { SubscriptionRegistry } from '../state/subscriptions.js'
import type { LevelRequest, LinkApi, LinkDiag, LinkEvents, LinkStatus, SyncScope } from '../link-api.js'
import { localEvent } from '../protocol/localevent.js'
import { hostPort, httpOrigin, netReason } from '../util/net.js'
import { StreamWatchdog } from '../util/watchdog.js'

/** Ops the shipped v1.1 bridge encodes first-class (everything else → raw). */
const FIRST_CLASS = new Set([
	'mute',
	'fader',
	'scene',
	'set_name',
	'set_colour',
	'get_name',
	'get_colour',
	'get_mute',
	'get_fader',
])

/**
 * Capability-gated ops are sent verbatim, NEVER wrapped in `raw`: the raw
 * escape hatch would silently bypass the bridge's gate, and the polite
 * `capability_off` ack is the behaviour we want.
 *
 * send_level was gated until the send LV↔dB law was measured. The 5 Sep
 * 2026 sweep found it identical to the fader law at all 128 steps, and
 * bridge 1.1.8 ungated it — but it stays here, because a 1.1.7 bridge
 * still gates it and must still be able to say so.
 *
 * Note the gate governs *sending* only. Whether sends are displayed in dB
 * is the operator's `sendsInDb` setting, and does not read this capability.
 */
const GATED = new Set(['send_level'])

/**
 * Ops whose value is a dLive fader scale (0-127 lv). Another family's bridge
 * takes dB for these, so they stay refused even on a verified desk until the
 * module speaks that scale.
 */
const SCALED_OPS = new Set(['fader', 'fade', 'send_level', 'get_fader', 'get_send_level'])

/**
 * The console families this build will write to at all, declared at hello
 * (Client API §1b). A bridge from 1.4.93 refuses writes from a client that
 * didn't say, on any family but the dLive.
 *
 * Naming one here is not a claim that it works: the per-op gate still needs
 * the bridge's own `verified_on_desk` for that family, and still refuses a
 * dLive-scaled value or a dLive byte on any of them.
 *
 * `avantis` and `yamaha` are here for the four-desk day on 4 Nov 2026, and
 * both ids are read from the monorepo rather than taken from a message.
 *
 * `yamaha` is the driver's own: `YamahaTargetDriver.name` returns it and
 * `client_profile` puts `"driver": self.name` in the console block, so it is
 * the string this module will actually compare (topic/yamaha-driver,
 * shared/target/yamaha/driver.py at d2471478 — a draft, and not registered
 * yet). One id covers the Rivage and the DM7; the model comes from the desk's
 * own devinfo, not from the family.
 *
 * `avantis` is the family registry's: Family("avantis", "Allen & Heath
 * Avantis") in sim/session/families.py on topic/cxc-avantis-yamaha. That is
 * the convention every other family here follows, but it is not the driver
 * declaring its own name the way the Yamaha's does, so it is the weaker of
 * the two.
 *
 * Neither branch is on the monorepo's main. If a desk reports something else
 * on the day, this line is the only place that needs it.
 *
 * `qu` and `lv1` from 22 Nov 2026, for 1.2.0 (the operator: "yes add Qu and
 * LV1 for 1.2.0"). Each is its driver's own `name` on the monorepo's main
 * (shared/target/qu/driver.py and lv1/driver.py at 407f540e), and both are
 * `verified_on_desk` there. Neither needs anything of its own here: the LV1
 * takes a scene by its place from 1, as every place-numbered desk does (its
 * driver subtracts the one), and both report levels in dB, so the per-op gate
 * treats them exactly as it treats the SQ.
 */
const CONSOLES = ['dlive', 'sq', 'wing', 'digico', 'avantis', 'yamaha', 'qu', 'lv1']

/** Gets in flight during a cold sync: enough to be quick, not a spray (client API §11). */
const COLD_SYNC_LANES = 4

export interface BridgeLinkOptions {
	host: string
	port: number
	token?: string
	laneName: string
	/** used only until /info reports the bridge's own base channel */
	baseChannel: number
	/** the strips to ask the bridge about on connect — variables.ts scopedStrips, the same set that gets variables */
	strips?: ChannelRef[]
	/** how much of each strip to ask for; 'none' asks for nothing */
	syncScope?: SyncScope
	retryMs?: number
	/** wait before asking again after the bridge refused this connection (default 10 s) */
	refusedRetryMs?: number
	/** per request (default 5 s) */
	requestTimeoutMs?: number
	/** a stream quiet this long gets its link checked (default 15 s; util/watchdog.ts) */
	idleMs?: number
	/** how often the watchdog looks (default 1 s) */
	idleTickMs?: number
	now?: () => number
}

/**
 * The bridge said no to this connection: a token it won't take, or an
 * address it won't serve. Retrying quickly can't change that.
 */
class Refused extends Error {}

/** The stream's cursor fell off the bridge's event ring. */
class Resync extends Error {}

/**
 * The console family from /info, or null for a dLive.
 *
 * An absent block means a dLive: every bridge in the field before 1.4.90
 * sends none, and this module must go on driving those exactly as before.
 *
 * WHEN THIS OPENS UP (the rule, agreed with the bridge, Client API spec
 * §1b, MIDI Bridge 1.4.91). A family may be driven when
 *
 *     console.driver === 'dlive' || console.verified_on_desk === true
 *
 * `verified_on_desk` is the driver's own flag — the same one the bridge
 * uses to decide which families its Console drop-down offers — and it is
 * **deliberately absent on the dLive**, which is verified by definition.
 * So absence means opposite things either side of that check: on a dLive
 * "verified", on anything else "not yet". Write the condition above, not
 * `if (!verified_on_desk) refuse`, which would refuse the dLive.
 *
 * Per capability where they differ: `console.names.verified` says whether
 * names from that source were checked on a desk, so showing names wants
 * `names.available && names.verified`. `names.available: false` means keep
 * the names already on the keys, not blank them.
 *
 * Opening a family is additive and breaks nobody; half-driving a desk
 * cannot be taken back. See the CHANGELOG entry for 1.1.0.
 */
export function foreignFamily(info: Record<string, unknown>): string | null {
	const block = info.console
	if (typeof block !== 'object' || block === null) return null
	const { driver, title } = block as { driver?: unknown; title?: unknown }
	if (typeof driver !== 'string' || driver === '' || driver === 'dlive') return null
	return typeof title === 'string' && title !== '' ? title : driver
}

/**
 * "a" or "an" before a console's name, by how it is said: an Avantis, an SQ,
 * an LV1, an SD11 (letters said one by one), but a WING, a Qu, a DM7, a Rivage.
 */
export function aOrAn(name: string): string {
	const spelt = /^[FHLMNRSX][A-Z0-9]/.test(name)
	return `${/^[AEIOU]/i.test(name) || spelt ? 'an' : 'a'} ${name}`
}

/** This console names its scenes by number (the DiGiCo SD), not by place. */
export function sceneByNumber(info: Record<string, unknown>): boolean {
	const block = info.console
	if (typeof block !== 'object' || block === null) return false
	const scenes = (block as { scenes?: unknown }).scenes
	if (typeof scenes !== 'object' || scenes === null) return false
	return (scenes as { by_number?: unknown }).by_number === true
}

/**
 * The scene lists this console keeps, such as a DM7 Compact's `["A", "B"]`
 * (Client API v1 §8, `scenes.lists`). Empty on a desk with one list, which
 * is every other desk we have met.
 *
 * Read it from the `console` EVENT as well as from /info: §8 says the block
 * "can change once the desk says its model", and a Yamaha's model is only
 * known once the desk has answered with its name.
 */
export function sceneLists(info: Record<string, unknown>): string[] {
	const block = info.console
	if (typeof block !== 'object' || block === null) return []
	const scenes = (block as { scenes?: unknown }).scenes
	if (typeof scenes !== 'object' || scenes === null) return []
	const lists = (scenes as { lists?: unknown }).lists
	if (!Array.isArray(lists)) return []
	return lists.filter((l): l is string => typeof l === 'string' && l !== '')
}

/** The bridge says this console's driver has been run against a real desk. */
export function familyVerified(info: Record<string, unknown>): boolean {
	const block = info.console
	if (typeof block !== 'object' || block === null) return false
	return (block as { verified_on_desk?: unknown }).verified_on_desk === true
}

function errorOf(json: Record<string, unknown>): { code?: string; message?: string } {
	const e = json.error
	if (typeof e !== 'object' || e === null) return {}
	const { code, message } = e as { code?: unknown; message?: unknown }
	return {
		code: typeof code === 'string' ? code : undefined,
		message: typeof message === 'string' ? message : undefined,
	}
}

/**
 * 401 or 403 outside /cmd is the bridge refusing this connection. API v1
 * has neither today (its one 401 is a reaped lane, on /cmd). The LAN mode
 * (spec §4, #106) gates requests with a token, and #105 refuses some hosts.
 */
function refusal(status: number, json: Record<string, unknown>): Refused | null {
	if (status !== 401 && status !== 403) return null
	const { code, message } = errorOf(json)
	return new Refused(
		`Console Bridge refused this connection (${message ?? code ?? `HTTP ${status}`}). Check the bridge token in this connection's settings.`,
	)
}

interface BridgeCaps {
	fade?: boolean
	raw?: boolean
	send_level?: boolean
	/** the bridge's dB conversion is verified on a desk for this family's law */
	fader_db?: boolean
}

export class BridgeLink extends EventEmitter<LinkEvents> implements LinkApi {
	readonly state = new ConsoleState()
	readonly subscriptions = new SubscriptionRegistry()
	private _status: LinkStatus = 'disconnected'
	private _statusMessage: string | undefined
	private started = false
	private laneId: string | null = null
	private caps: BridgeCaps = {}
	/**
	 * The console family the bridge is driving, when this module doesn't know it.
	 * `null` means a dLive, which is the only family this version drives.
	 */
	private foreignFamily: string | null = null
	/** the bridge says this family's driver has been run against a real desk */
	private familyVerified = false
	/** this desk names its scenes by number, not by place in a list */
	private sceneByNumber = false
	/** the scene lists this desk declares, or empty where it keeps one */
	private sceneListsDeclared: string[] = []
	private saidForeign = false
	private readonly saidScaled = new Set<string>()
	private baseN: number
	/** the bridge's own base channel, adopted from /info */
	public bridgeBaseChannel: number | undefined
	private consoleState: string | undefined
	private seq = -1
	private cidCounter = 0
	/**
	 * Prefixed to every cid this link sends (#808). A cid is client-chosen and
	 * only unique within its lane (Client API §8), and every lane's acks come
	 * on one stream. A bare counter made every client's first command `c1`, so
	 * Console Control's Sync acks matched this module's own pending cids on 28
	 * Nov and were warned about as this module's failures. A per-link random
	 * tag makes a stranger's cid miss. Bridges echo the cid untouched
	 * (`data.get("cid")`, MIDI Bridge 1.4.5 = 3ea689b, Mac and Windows), so it
	 * works on every bridge in the field, before `lane_id` on acks existed.
	 */
	private readonly cidTag = randomBytes(3).toString('hex')
	/** Counts sessions (one hello each), so a cold sync from an ended one stops asking */
	private session = 0
	private streamAbort: AbortController | null = null
	private watchdog: StreamWatchdog | null = null
	private retryTimer: NodeJS.Timeout | null = null
	private generation = 0
	private unsupportedOps = new Set<string>()
	/**
	 * cid -> op, for commands the bridge answered `pending: true` (spec §9: a
	 * fade or a query). Their real answer is an ack on the stream, which is
	 * the only place a failure is ever stated, so the log line needs to know
	 * what it was. Capped: an ack that never comes must not grow this forever.
	 */
	private pendingOps = new Map<string, string>()
	public stats = { cmdsSent: 0, cmdsFailed: 0, deltas: 0, resyncs: 0 }

	constructor(private readonly opts: BridgeLinkOptions) {
		super()
		this.baseN = (opts.baseChannel - 1) & 0x0f
	}

	// ------------------------------------------------------------ LinkApi

	get status(): LinkStatus {
		return this._status
	}

	get statusMessage(): string | undefined {
		return this._statusMessage
	}

	get isOk(): boolean {
		return this._status === 'ok'
	}

	start(): void {
		if (this.started) return
		this.started = true
		this.setStatus('connecting', `Waiting for Console Bridge at ${this.where}`)
		void this.runSession(++this.generation)
	}

	private get where(): string {
		return hostPort(this.opts.host, this.opts.port)
	}

	stop(): void {
		this.started = false
		this.generation++
		if (this.retryTimer) clearTimeout(this.retryTimer)
		this.retryTimer = null
		this.watchdog?.stop()
		this.streamAbort?.abort()
		this.streamAbort = null
		if (this.laneId) {
			// best-effort clean detach
			void this.http('DELETE', `/api/v1/lane/${this.laneId}`).catch(() => undefined)
			this.laneId = null
		}
		// Whatever was mid-ramp ends with the session, and its ack will never come.
		this.pendingOps.clear()
		this.setStatus('disconnected', undefined)
	}

	setBaseChannel(_baseChannel: number): void {
		// The bridge owns the base channel; /info tells us. Nothing to do.
	}

	send(intent: Intent): boolean {
		if (!this.laneId) {
			this.emit('log', 'debug', `Bridge lane not up; dropped ${intent.op}`)
			return false
		}
		if (this.refuseForeign(intent.op)) return false
		const outgoing = intent.op === 'scene' ? this.sceneForConsole(intent) : intent
		// A scene recall this console cannot be asked for is refused HERE, not
		// sent and refused there: a 400 comes back after the press, and we do
		// not retry one (#318), so the operator would be left with a button
		// that did nothing and a line in the bridge's log, not ours.
		if (!outgoing) return false
		void this.postIntent(outgoing)
		const local = localEvent(outgoing)
		if (local) {
			const changed = this.state.apply(local)
			if (changed.length) this.emit('changed', changed)
		}
		return true
	}

	query(intent: Intent, _path: string, _priority?: 'high' | 'normal' | 'low'): void {
		if (!this.laneId) return
		// No point asking a desk we won't drive, and the answers wouldn't fit:
		// a cold sync against an SQ earns one bad_intent per strip.
		if (this.refuseForeign(intent.op)) return
		if (FIRST_CLASS.has(intent.op)) {
			void this.postIntent(intent)
			return
		}
		// The mirror has no paths for the param family in v1 — a Get would
		// have nowhere to land. Record it as unsupported instead of asking.
		if (!this.unsupportedOps.has(intent.op)) {
			this.unsupportedOps.add(intent.op)
			this.emit(
				'log',
				'info',
				`${intent.op}: no bridge mirror support in API v1 — feedback for it stays local in bridge mode`,
			)
		}
	}

	fadeTo(ref: ChannelRef, to: LevelRequest, durationMs: number): void {
		const ms = Math.round(durationMs)
		// Another family: dB is the only unit that crosses, and the bridge does
		// the conversion with the law the desk is actually set to.
		if (this.foreignFamily) {
			if (!this.familyVerified) {
				this.refuseForeign('fade')
				return
			}
			if (!('db' in to)) {
				this.sayOnce(
					`raw-${ref.type}`,
					`A raw 0-127 level isn't sent to a ${this.foreignFamily}: that is a dLive wire value. Use Fader: set level (dB).`,
				)
				return
			}
			if (this.caps.fader_db === false) {
				this.sayOnce(
					'fader_db',
					`Levels aren't sent to a ${this.foreignFamily}: Console Bridge hasn't verified its dB law, so a dB here wouldn't land where it says.`,
				)
				return
			}
			const body =
				durationMs <= 0 || this.caps.fade === false
					? { op: 'fader', type: ref.type, index: ref.index, db: to.db }
					: { op: 'fade', type: ref.type, index: ref.index, to_db: to.db, over_ms: ms }
			// No optimistic local apply: the desk's own value comes back on the
			// mirror, and inventing one in a scale we don't own would be a guess.
			void this.postCmd(body)
			return
		}
		const toLv = 'lv' in to ? to.lv : dbToLv(to.db)
		if (this.refuseForeign('fade')) return
		if (durationMs <= 0 || this.caps.fade === false) {
			this.send({ op: 'fader', type: ref.type, index: ref.index, level: toLv })
			return
		}
		void this.postCmd({ op: 'fade', type: ref.type, index: ref.index, to_lv: toLv, over_ms: ms })
	}

	/**
	 * Address a scene the way this console does, and send only that key.
	 *
	 * A dLive, SQ or Wing counts its scenes: `scene` is the position down the
	 * list. A DiGiCo numbers them, and the number carries decimals — on the
	 * SD11 of 27 Oct the list ran 1.00, 1.01, 1.03, 1.93, 2.83, so "Scene 4"
	 * as a place recalls 1.93, the snapshot the desk calls '2'. That is the
	 * wrong snapshot during a show, the same hazard as #55.
	 *
	 * Whichever key does not apply is REMOVED, never left to ride along: a
	 * `scene` reaching a by_number driver is exactly the place-based recall
	 * this exists to stop, and the driver would have no way to know we meant
	 * otherwise. The bridge refuses a number no snapshot has, or one that two
	 * share, or any recall taken while it is re-reading the list (MIDI Bridge
	 * 1.4.111, #289), and that refusal is logged.
	 */
	private sceneForConsole(intent: Extract<Intent, { op: 'scene' }>): Intent | null {
		const asked = (intent.scene_list ?? '').trim()
		const { scene_list: _asked, ...plain } = intent
		let out: Extract<Intent, { op: 'scene' }>
		if (!this.sceneByNumber) {
			const { scene_number: _unused, ...byPlace } = plain
			out = byPlace
		} else {
			// An empty box falls back to the Scene field, so a button built before
			// this option existed recalls the number its own label claims.
			const number = plain.scene_number ?? plain.scene
			const { scene: _place, ...rest } = plain
			// The cast is what lets a scene intent exist with no `scene` at
			// all. Anything reading one downstream has to allow for that —
			// localEvent() does, and blanked `scene_current` until it did.
			out = { ...rest, scene_number: number } as Extract<Intent, { op: 'scene' }>
		}
		if (asked === '') return out
		const list = this.resolveSceneList(asked)
		return list === null ? null : { ...out, scene_list: list }
	}

	/**
	 * The desk's own spelling of the list the button asked for, or null to
	 * refuse the press.
	 *
	 * An undeclared list, and any list at all on a console with none, is 400
	 * `bad_intent` at the bridge (spec §8). Refusing here instead says which
	 * button it was and what the desk actually offers, and says it before the
	 * press leaves — the alternative is a recall that quietly went to list A.
	 * Each press says it: a scene recall is one deliberate press, not a stream
	 * like a fader, and a show button that did nothing has to be loud.
	 */
	private resolveSceneList(asked: string): string | null {
		const lists = this.sceneListsDeclared
		if (lists.length === 0) {
			this.emit(
				'log',
				'warn',
				`Nothing recalled: this console keeps one scene list, so there is no list "${asked}" to recall from. ` +
					`Clear the Scene list box on the button.`,
			)
			return null
		}
		if (lists.includes(asked)) return asked
		// The desk's spelling wins where the typing differs only in case: "b"
		// for a DM7's "B" can only have meant that list, and a show button that
		// fails on a capital is a bad trade. An ambiguous match is still refused.
		const fold = lists.filter((l) => l.toLowerCase() === asked.toLowerCase())
		if (fold.length === 1) return fold[0]
		this.emit(
			'log',
			'warn',
			`Nothing recalled: this console has no scene list "${asked}". It offers ${lists.map((l) => `"${l}"`).join(' and ')}.`,
		)
		return null
	}

	/** One log line per reason, not one per press. */
	private sayOnce(key: string, message: string): void {
		if (this.saidScaled.has(key)) return
		this.saidScaled.add(key)
		this.emit('log', 'info', message)
	}

	fadeSend(src: ChannelRef, dst: ChannelRef, _fromLv: number, toLv: number, _durationMs: number): void {
		// Sends are capability-gated until calibration; a ramp would be
		// rejected step by step. Send the target once; the ack reports the gate.
		this.send({
			op: 'send_level',
			type: src.type,
			index: src.index,
			dest_type: dst.type,
			dest_index: dst.index,
			level: toLv,
		})
	}

	sync(scope: SyncScope): void {
		const session = this.session
		void (async () => {
			await this.refetchState('resync requested')
			await this.coldSync(scope, 'resync', session)
		})()
	}

	diag(): LinkDiag {
		return {
			getsInFlight: 0,
			getsMissed: this.stats.cmdsFailed,
			unsupported: [...this.unsupportedOps].join(', '),
		}
	}

	// ------------------------------------------------------------ HTTP plumbing

	private baseUrl(): string {
		return httpOrigin(this.opts.host, this.opts.port)
	}

	private headers(): Record<string, string> {
		const h: Record<string, string> = { 'Content-Type': 'application/json' }
		if (this.opts.token) h.Authorization = `Bearer ${this.opts.token}`
		return h
	}

	private async http(
		method: string,
		path: string,
		body?: unknown,
	): Promise<{ status: number; json: Record<string, unknown> }> {
		const res = await fetch(this.baseUrl() + path, {
			method,
			headers: this.headers(),
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(this.opts.requestTimeoutMs ?? 5000),
		})
		let json: Record<string, unknown> = {}
		try {
			json = (await res.json()) as Record<string, unknown>
		} catch {
			/* non-JSON body */
		}
		return { status: res.status, json }
	}

	private nextCid(): string {
		return `${this.cidTag}-c${++this.cidCounter}`
	}

	private async postCmd(intentObj: Record<string, unknown>): Promise<void> {
		const op = String(intentObj.op)
		if (!this.laneId) {
			// the session ended (a cold sync or fade still running): the next one starts afresh
			this.emit('log', 'debug', `Bridge lane not up; dropped ${op}`)
			return
		}
		const cid = this.nextCid()
		const envelope = () => ({ v: 1, session: 'main', lane_id: this.laneId, cid, intent: intentObj })
		try {
			let { status, json } = await this.http('POST', '/api/v1/cmd', envelope())
			this.stats.cmdsSent++
			if (status === 401 && errorOf(json).code === 'unknown_lane') {
				// lane reaped — re-hello and retry once
				this.emit('log', 'debug', 'Bridge lane expired; re-registering')
				await this.hello()
				;({ status, json } = await this.http('POST', '/api/v1/cmd', envelope()))
			}
			if (json.ok === false) {
				this.stats.cmdsFailed++
				const err = errorOf(json)
				// capability_off and unsupported_op are settled states: this stays
				// off until something is changed. Everything else lost a press,
				// including the self-clearing 503 <op>_unavailable (#318) — the
				// operator needs to know it didn't land, and we deliberately do
				// not retry: a scene recall arriving late is its own hazard.
				const level = err.code === 'capability_off' || err.code === 'unsupported_op' ? 'info' : 'warn'
				this.emit('log', level, `Bridge rejected ${op}: ${err.code ?? status}${err.message ? ` (${err.message})` : ''}`)
			} else if (status < 200 || status >= 300) {
				// A refusal the bridge didn't phrase as {ok: false} — a proxy's
				// error page, a 503 with no JSON. Without this the press vanishes
				// with nothing in the log at all.
				this.stats.cmdsFailed++
				this.emit('log', 'warn', `Bridge rejected ${op}: HTTP ${status}`)
			} else if (json.pending === true) {
				// Accepted but not finished: the ramp is running, or the Gets are
				// out. Its real answer is an ack on the stream, so remember which
				// op this cid was for — the ack carries neither.
				if (this.pendingOps.size >= 64) {
					const oldest = this.pendingOps.keys().next().value
					if (oldest !== undefined) this.pendingOps.delete(oldest)
				}
				this.pendingOps.set(cid, op)
			}
		} catch (e) {
			this.stats.cmdsFailed++
			if (e instanceof Refused) {
				// the token stopped working mid-session: end it, and the reconnect says so
				this.streamAbort?.abort(e)
				return
			}
			// A lost press matters, and may mean the link is down. A lost cold-sync
			// query is asked again by the next session's cold sync.
			if (op !== 'query') this.watchdog?.suspect()
			this.emit('log', op === 'query' ? 'debug' : 'warn', `${op} didn't reach Console Bridge (${netReason(e)})`)
		}
	}

	private async postIntent(intent: Intent): Promise<void> {
		if (FIRST_CLASS.has(intent.op) || GATED.has(intent.op)) {
			await this.postCmd(intent)
			return
		}
		// Module-side encoding, bridge-side transmission: op "raw".
		if (this.caps.raw === false) {
			if (!this.unsupportedOps.has('raw')) {
				this.unsupportedOps.add('raw')
				this.emit('log', 'info', `${intent.op}: this bridge doesn't accept raw bytes, so it isn't being sent`)
			}
			return
		}
		let bytes: number[]
		try {
			bytes = encode(this.baseN, intent)
		} catch (e) {
			this.emit('log', 'warn', `Refusing to send ${intent.op}: ${(e as Error).message}`)
			return
		}
		if (intentSocket(intent) === 'surface' && !this.unsupportedOps.has('surface_socket')) {
			this.unsupportedOps.add('surface_socket')
			this.emit(
				'log',
				'info',
				'Surface-role messages ride the bridge’s MixRack socket (the bridge has one console connection)',
			)
		}
		await this.postCmd({ op: 'raw', hex: toHex(bytes) })
	}

	// ------------------------------------------------------------ session

	private async runSession(gen: number): Promise<void> {
		while (this.started && gen === this.generation) {
			let wait = this.opts.retryMs ?? 2000
			try {
				await this.connectOnce(gen)
			} catch (e) {
				if (!this.started || gen !== this.generation) return
				this.laneId = null
				// A resync is the bridge still answering: the desk hasn't gone anywhere.
				if (!(e instanceof Resync)) this.consoleUnknown()
				if (e instanceof Refused) {
					this.setStatus('refused', e.message)
					wait = this.opts.refusedRetryMs ?? 10_000
				} else this.setStatus('connecting', `Waiting for Console Bridge at ${this.where} (${netReason(e)})`)
			}
			if (!this.started || gen !== this.generation) return
			await new Promise((r) => (this.retryTimer = setTimeout(r, wait)))
		}
	}

	/**
	 * The session ended, so nothing says the console is answering any more.
	 * Without this, "Console is answering" stayed lit while the bridge was gone.
	 */
	private consoleUnknown(): void {
		if (!this.state.connected) return
		this.state.connected = false
		this.emit('changed', [CONNECTION_PATH])
	}

	private async connectOnce(gen: number): Promise<void> {
		const session = ++this.session
		// 1. info: adopt the bridge's base channel + capabilities
		const info = await this.http('GET', '/api/v1/info')
		const refused = refusal(info.status, info.json)
		if (refused) throw refused
		if (info.status !== 200) throw new Error(`info ${info.status}`)
		const base = Number(info.json.base_channel)
		if (Number.isInteger(base) && base >= 1 && base <= 16) {
			this.bridgeBaseChannel = base
			this.baseN = (base - 1) & 0x0f
		}
		// `mirror_from_broadcast` is stored here and deliberately not consulted
		// (2026-09-08). The flag means the bridge's mirror is broadcast-fed after
		// connect, so no polling is needed — which this module already never does.
		// It does NOT mean the connect-time cold sync can be skipped: names,
		// colours, mutes and levels are only broadcast when they *change*, and the
		// full state dump only arrives on a show load, so a client connecting
		// mid-show has nothing until it asks once. Keep the cold sync.
		// See the session report §3.2 and §5.
		this.caps = info.json.capabilities ?? {}
		this.foreignFamily = foreignFamily(info.json)
		this.familyVerified = familyVerified(info.json)
		this.sceneByNumber = sceneByNumber(info.json)
		this.sceneListsDeclared = sceneLists(info.json)

		// 2. hello
		await this.hello()

		// 3. snapshot, then stream from its seq
		await this.refetchState('connect')
		this.applyConsoleState()

		// 4. the cold sync itself, in the background: the stream matters more
		void this.coldSync(this.opts.syncScope ?? 'names_state', 'connect', session)

		// 5. stream (returns on drop; throws on resync/other errors)
		await this.consumeStream(gen)
		throw new Error('stream closed')
	}

	/**
	 * Ask the bridge, once, for what the desk never volunteers. The console
	 * announces only what changes and the bridge's mirror starts empty, so a
	 * lane that joins mid-show sees nothing until someone moves something —
	 * names and colours above all. Results arrive as ordinary deltas.
	 */
	private async coldSync(scope: SyncScope, why: string, session: number): Promise<void> {
		if (scope === 'none') return
		// Only a dLive is asked. On every other family the mirror is the
		// better source and the only one: `query` carries dLive-shaped Gets,
		// which earn one bad_intent per strip there, and the snapshot at
		// GET /state already holds whatever the bridge knows.
		//
		// This used to go through refuseForeign('query'), which gave the same
		// answer for the right reason on an unverified desk and the wrong
		// sentence on a verified one — the operator read "query isn't sent on
		// a Wing: it is encoded as dLive bytes" on a desk the module was
		// driving perfectly well. The refusal an operator does need to see,
		// for an unverified family, is the one applyConsoleState puts on the
		// connection, and refuseForeign still says it on the first real send.
		if (this.foreignFamily) {
			this.emit(
				'log',
				'debug',
				`No cold sync on ${aOrAn(this.foreignFamily)}: its values come from the bridge's mirror, not from Gets.`,
			)
			return
		}
		const wide = scope !== 'names'
		const jobs = (this.opts.strips ?? []).map(({ type, index }) => {
			const fields = ['name', 'colour']
			if (wide) fields.push('mute')
			if (wide && type !== 'mute_group') fields.push('fader')
			return { type, index, fields }
		})
		if (jobs.length === 0) return
		let next = 0
		const lane = async (): Promise<void> => {
			for (let i = next++; i < jobs.length; i = next++) {
				// that session ended; the next one runs its own cold sync
				if (session !== this.session || !this.laneId) return
				const job = jobs[i]
				await this.postCmd({ op: 'query', type: job.type, index: job.index, fields: job.fields })
			}
		}
		await Promise.all(Array.from({ length: COLD_SYNC_LANES }, lane))
		this.emit('log', 'debug', `cold sync (${why}): asked the bridge about ${jobs.length} strips`)
	}

	private async hello(): Promise<void> {
		const res = await this.http('POST', '/api/v1/hello', {
			v: 1,
			session: 'main',
			name: this.opts.laneName,
			kind: 'companion',
			// MIDI Bridge 1.4.93+: a client that doesn't declare its families is
			// treated as dLive-only and has its writes refused on any other desk.
			// We name what this build actually handles; the per-op gate above is
			// still what stops a dLive-scaled value reaching one of them.
			consoles: CONSOLES,
		})
		const refused = refusal(res.status, res.json)
		if (refused) throw refused
		if (res.status !== 200) throw new Error(`hello ${res.status}`)
		this.laneId = String(res.json.lane_id)
	}

	private async refetchState(why: string): Promise<void> {
		const res = await this.http('GET', '/api/v1/state')
		const refused = refusal(res.status, res.json)
		if (refused) throw refused
		if (res.status !== 200) throw new Error(`state ${res.status}`)
		this.seq = Number(res.json.seq ?? -1)
		const snapshot = (res.json.state ?? {}) as Record<string, unknown>
		const changed: string[] = []
		for (const [path, value] of Object.entries(snapshot)) {
			if (path === 'connection.console') {
				this.consoleState = String(value)
				continue
			}
			const gone = forgotten(path, value)
			if (gone) {
				for (const p of this.state.forget(gone.ref, gone.field)) changed.push(p)
				continue
			}
			const ev = deltaToEvent(path, value)
			if (!ev) continue
			for (const p of this.state.apply(ev)) changed.push(p)
		}
		if (changed.length) this.emit('changed', changed)
		this.emit('log', 'debug', `mirror snapshot: ${Object.keys(snapshot).length} paths (${why})`)
	}

	/**
	 * The console block, re-read from the `console` event.
	 *
	 * The bridge re-sends the whole block whenever it changes (spec §1b: "An
	 * SSE `console` event carries the whole block"), and two of the things it
	 * carries are not knowable at connect:
	 *
	 * - **`verified_on_desk` on a family verified per model.** The Yamaha
	 *   driver is checked on the Rivage PM5 and on the DM7 Compact
	 *   separately, and the bridge can only say which desk it is once that
	 *   desk has answered with its name. Reading the block at connect alone
	 *   left this connection refusing every write for the whole session on a
	 *   desk the bridge had meanwhile verified — the gate of audit §1,
	 *   failing for a reason no operator could see.
	 * - **`scenes.lists`**, for the same reason: §8 says to read it from
	 *   here, because the block "can change once the desk says its model".
	 *
	 * Only the gate and the scene shape are re-read. The strips, the mirror
	 * and the stream are untouched: a block that says more about the desk we
	 * are already talking to is not a reconnect.
	 */
	private applyConsoleBlock(payload: Record<string, unknown>): void {
		const block = payload.console
		if (typeof block !== 'object' || block === null) return
		const info = { console: block }
		const wasFamily = this.foreignFamily
		const wasVerified = this.familyVerified
		this.foreignFamily = foreignFamily(info)
		this.familyVerified = familyVerified(info)
		this.sceneByNumber = sceneByNumber(info)
		this.sceneListsDeclared = sceneLists(info)
		if (this.foreignFamily === wasFamily && this.familyVerified === wasVerified) return
		// The gate moved. Let every refusal be said once more — the reasons
		// they were said for have just changed — and put the new answer on the
		// connection, which is the only place an operator sees it.
		this.saidForeign = false
		this.saidScaled.clear()
		if (this.foreignFamily && this.familyVerified && !wasVerified) {
			this.emit(
				'log',
				'info',
				`Console Bridge has verified its ${this.foreignFamily} driver on a desk, so this connection will drive it now.`,
			)
		}
		this.applyConsoleState()
	}

	private applyConsoleState(): void {
		if (this.foreignFamily && !this.familyVerified) {
			// Not a transport failure: the link is fine and the desk is the wrong one.
			this.setStatus(
				'failure',
				`Console Bridge is driving a ${this.foreignFamily}; this module version drives a dLive only`,
			)
			if (this.state.connected) {
				this.state.connected = false
				this.emit('changed', [CONNECTION_PATH])
			}
			return
		}
		const console_ = this.consoleState ?? 'connected'
		if (console_ === 'connected') {
			if (this._status !== 'ok') {
				this.state.connected = true
				this.setStatus('ok', undefined)
				this.emit('changed', [CONNECTION_PATH])
			}
		} else {
			const wasOk = this._status === 'ok'
			this.setStatus('failure', `Console Bridge is running but its console link is ${console_} — check the bridge app`)
			if (wasOk) {
				this.state.connected = false
				this.emit('changed', [CONNECTION_PATH])
			}
		}
	}

	private async consumeStream(gen: number): Promise<void> {
		const abort = new AbortController()
		this.streamAbort = abort
		// The stream has no timeout of its own, but its headers must still arrive.
		const headersDue = setTimeout(() => abort.abort(new Error('no answer')), this.opts.requestTimeoutMs ?? 5000)
		let res: Response
		try {
			res = await fetch(`${this.baseUrl()}/api/v1/stream`, {
				headers: { ...this.headers(), 'Last-Event-ID': String(this.seq) },
				signal: abort.signal,
			})
		} finally {
			clearTimeout(headersDue)
		}
		if (res.status === 409) {
			this.stats.resyncs++
			await this.refetchState('event ring resync')
			this.applyConsoleState()
			throw new Resync('resync')
		}
		if (res.status === 401 || res.status === 403) {
			let json: Record<string, unknown> = {}
			try {
				json = (await res.json()) as Record<string, unknown>
			} catch {
				/* non-JSON body */
			}
			const refused = refusal(res.status, json)
			if (refused) throw refused
		}
		if (res.status !== 200 || !res.body) throw new Error(`stream ${res.status}`)

		// API v1's stream carries no keepalives: a quiet desk and a dead link
		// look alike from here, so the watchdog asks when it's been quiet.
		const watchdog = new StreamWatchdog({
			idleMs: this.opts.idleMs,
			tickMs: this.opts.idleTickMs,
			probe: async () => {
				await this.http('GET', '/api/v1/info') // any answer means the link is up
				return true
			},
			onDead: () => abort.abort(new Error('stopped answering')),
		})
		this.watchdog = watchdog
		watchdog.start()
		try {
			const reader = res.body.getReader()
			const decoder = new TextDecoder()
			let buf = ''
			for (;;) {
				const { value, done } = await reader.read()
				if (done || !this.started || gen !== this.generation) return
				watchdog.feed()
				buf += decoder.decode(value, { stream: true })
				let idx: number
				while ((idx = buf.indexOf('\n\n')) >= 0) {
					const frame = buf.slice(0, idx)
					buf = buf.slice(idx + 2)
					this.handleFrame(frame)
				}
			}
		} finally {
			watchdog.stop()
			if (this.watchdog === watchdog) this.watchdog = null
		}
	}

	private handleFrame(frame: string): void {
		let kind = 'message'
		let data = ''
		let id: string | undefined
		for (const line of frame.split('\n')) {
			if (line.startsWith('event:')) kind = line.slice(6).trim()
			else if (line.startsWith('data:')) data += line.slice(5).trim()
			else if (line.startsWith('id:')) id = line.slice(3).trim()
		}
		if (id !== undefined && id !== '') this.seq = Number(id)
		if (!data) return
		let payload: Record<string, unknown>
		try {
			payload = JSON.parse(data) as Record<string, unknown>
		} catch {
			return
		}
		this.handleEvent(kind, payload)
	}

	private handleEvent(kind: string, payload: Record<string, unknown>): void {
		switch (kind) {
			case 'delta': {
				this.stats.deltas++
				const path = typeof payload.path === 'string' ? payload.path : ''
				const gone = forgotten(path, payload.value)
				if (gone) {
					const unlearned = this.state.forget(gone.ref, gone.field)
					if (unlearned.length) this.emit('changed', unlearned)
					return
				}
				const ev = deltaToEvent(path, payload.value)
				if (!ev) return
				this.emit('event', ev, 'mixrack')
				const changed = this.state.apply(ev)
				if (changed.length) this.emit('changed', changed)
				return
			}
			case 'scene': {
				// `number` is the place. A desk whose recall has no place to
				// resolve to sends `number: null` and puts the number on screen
				// in `scene_number` (spec §8, "A recall that stays a number";
				// the Yamaha's). `Number(null)` is 0, so the current scene went
				// to 0 on every recall there — #342 a second time, in the
				// stream rather than the snapshot.
				const n = Number(payload.number ?? payload.scene_number)
				if (!Number.isFinite(n) || n < 1) return
				const ev: ConsoleEvent = { kind: 'scene', scene: n }
				this.emit('event', ev, 'mixrack')
				const changed = this.state.apply(ev)
				if (changed.length) this.emit('changed', changed)
				return
			}
			case 'connection': {
				this.consoleState = typeof payload.console === 'string' ? payload.console : 'down'
				this.applyConsoleState()
				return
			}
			case 'console': {
				this.applyConsoleBlock(payload)
				return
			}
			case 'ack': {
				const cid = typeof payload.cid === 'string' || typeof payload.cid === 'number' ? String(payload.cid) : ''
				// Another lane's ack is another client's business (spec §8: "a
				// client keeps its own by lane_id as well as cid"). Console Bridge
				// names the lane on every ack from 1.5.0; an older bridge names none,
				// and there the cid tag alone tells ours apart.
				const ackLane = payload.lane_id
				if (
					(typeof ackLane === 'string' || typeof ackLane === 'number') &&
					String(ackLane) !== '' &&
					String(ackLane) !== this.laneId
				)
					return
				// Only a cmd the POST answered `pending` has its answer in an ack,
				// and only those are remembered. An ack for anything else is about
				// work that was already settled synchronously -- in practice the
				// attempt `postCmd` retried after a reaped lane, whose nack arrives
				// once the retry has already landed. Warning about it told the
				// operator a press failed while the press was on the desk, and
				// named no op because there was none to name (29 Nov, on the
				// tour's dLive: two `command didn't finish: unknown_lane` with both
				// presses read back). `postCmd` returns early with no lane, so a
				// missing lane_id is never this module's cmd in the first place.
				const pending = this.pendingOps.has(cid)
				const op = this.pendingOps.get(cid) ?? 'command'
				this.pendingOps.delete(cid)
				if (payload.ok === false) {
					const err = (payload.error ?? {}) as { code?: string; message?: string }
					const code = err.code ?? 'error'
					const why = err.message ? ` (${err.message})` : ''
					// A stopped fade is not a failure: #522 has both a write to that
					// fader and a second fade on it end the first one and say so, so
					// warning about it would warn about the operator's own next press.
					// Everything else — console_down, query_timeout, wrong_console —
					// is work that didn't happen, and this ack is the only place it is
					// ever said: the POST itself answered 200 pending.
					if (code === 'fade_stopped') this.emit('log', 'info', `${op} stopped${why}`)
					else if (!pending) this.emit('log', 'debug', `ack for a settled cmd: ${code}${why}`)
					else this.emit('log', 'warn', `${op} didn't finish: ${code}${why}`)
				}
				return
			}
			default:
				return // midi feed etc. — the monitor's business, not ours
		}
	}

	/**
	 * This version drives a dLive and nothing else (#SQ). Every op the module
	 * sends carries dLive meaning: the raw path is literally dLive bytes, and
	 * the first-class ops carry a dLive value scale — a fader is 0–127, which
	 * on a 14-bit desk is not "unity" but near silence. So a console family
	 * this version doesn't know gets nothing at all, rather than the half of
	 * the vocabulary that happens to travel.
	 *
	 * Refusing is the reversible choice: a later version turns a family on
	 * without breaking a button anyone built. Half-driving a desk cannot be
	 * taken back once someone's show depends on it.
	 */
	private refuseForeign(op: string): boolean {
		const family = this.foreignFamily
		if (!family) return false
		// A verified family may be driven — but only with ops whose values carry
		// no dLive scale. A fader is 0-127 here and the bridge wants dB on any
		// other desk, so those stay shut until the dB path exists (#SQ 1.2.0).
		if (this.familyVerified) {
			// Anything not first-class is encoded here as dLive bytes, so it can
			// never travel to another desk whatever the bridge says it verified.
			const dliveBytes = !FIRST_CLASS.has(op) && !GATED.has(op)
			if (!SCALED_OPS.has(op) && !dliveBytes) return false
			if (!this.saidScaled.has(op)) {
				this.saidScaled.add(op)
				this.emit(
					'log',
					'info',
					dliveBytes
						? `${op} isn't sent on ${aOrAn(family)}: it is encoded as dLive bytes, which mean something else there.`
						: `${op} isn't sent on ${aOrAn(family)}: its value is a dLive fader scale, and this desk wants dB. ` +
								`Mutes, scenes and names work; levels come with the console's own scale.`,
				)
			}
			return true
		}
		if (!this.saidForeign) {
			this.saidForeign = true
			this.emit(
				'log',
				'warn',
				`Console Bridge is driving ${aOrAn(family)}, and this module version has not been checked against one. ` +
					`Nothing is being sent to the console: a dLive fader value means a different level on ${aOrAn(family)}. ` +
					`Watch for a module version that lists ${family} support.`,
			)
		} else {
			this.emit('log', 'debug', `Not sending ${op}: the bridge is driving ${aOrAn(family)}`)
		}
		return true
	}

	private setStatus(status: LinkStatus, message: string | undefined): void {
		if (this._status === status && this._statusMessage === message) return
		this._status = status
		this._statusMessage = message
		this.emit('status', status, message)
	}
}

// ---------------------------------------------------------------- mapping

/** Bridge mirror path + value → the fixture-contract event our state applies. */
/**
 * The field a null delta un-learns, or undefined where a null means nothing
 * to us. Client API v1 §8: "A path that is absent or null is not known; a
 * client shows it as such." The Avantis nulls every mute, fader and send on
 * every recall, a lane's own included ("A recall forgets").
 *
 * Sends are not here because nothing reads them in bridge mode anyway: their
 * path has five segments and `deltaToEvent` takes three (audit §4 item 1).
 * Names and colours are never nulled by that rule.
 */
export function forgotten(path: string, value: unknown): { ref: ChannelRef; field: 'mute' | 'fader' } | undefined {
	if (value !== null) return undefined
	const [type, idxStr, field] = path.split('.')
	if (field !== 'mute' && field !== 'fader') return undefined
	const index = Number(idxStr)
	if (!isChannelType(type) || !Number.isInteger(index) || index < 1 || index > CHANNEL_TABLE[type].count)
		return undefined
	return { ref: { type, index }, field }
}

export function deltaToEvent(path: string, value: unknown): ConsoleEvent | undefined {
	const parts = path.split('.')
	if (path === 'scene.current') {
		// The value is an object: `{number, name}` (spec §8, and
		// fixtures/api/exchanges.json state.scene.current.wing — "an object,
		// never a number"). `Number({…})` is NaN, so reading it as a number
		// dropped it in silence. The cold snapshot's scene never landed and
		// scene_current read blank until the first recall of the show, which
		// arrives as a `scene` event instead and goes through another path
		// (#342; seen on a Wing, 27 Oct, sitting on scene 2 with the variable
		// empty). A bare number is still accepted — no spec or fixture says a
		// family sends one, but it costs nothing and an older bridge is not
		// worth guessing about.
		// `number` is the place. A desk that cannot list its scenes has no
		// place to give and sends `number: null` with the screen number in
		// `scene_number` (DEV: Yamaha driver, 28 Oct, for a Yamaha whose
		// profile says `places: false`). Falling back to it only when `number`
		// is absent or null keeps every desk that has places reading exactly
		// as before, and stops the variable going blank on one that doesn't —
		// which is this same bug over again. NOT YET IN THE SPEC: the shape is
		// a driver thread's word until it reaches fixtures/api/exchanges.json,
		// due 2 Nov, and the test for it says so.
		const o =
			typeof value === 'object' && value !== null ? (value as { number?: unknown; scene_number?: unknown }) : null
		const raw = o ? (o.number ?? o.scene_number) : value
		const n = Number(raw)
		// Finite, not integer: an SD11's snapshots are numbered 1.50 and such
		// (27 Oct), and no fixture yet says what it puts here. An integer test
		// would drop those the same silent way this bug did.
		return Number.isFinite(n) && n >= 1 ? { kind: 'scene', scene: n } : undefined
	}
	if (path === 'connection.console') return undefined // handled as status
	if (parts.length !== 3) return undefined
	const [type, idxStr, field] = parts
	const index = Number(idxStr)
	if (!isChannelType(type) || !Number.isInteger(index) || index < 1 || index > CHANNEL_TABLE[type].count)
		return undefined
	const ref: ChannelRef = { type, index }
	// `null` is the bridge saying it does not know (spec §8), and it is not a
	// value. Reading it as one turned a forgotten mute into "not muted" and a
	// forgotten fader into level 0, which is −∞: on an Avantis, where every
	// recall nulls every mute and fader, that was a page of buttons claiming
	// silence. The caller un-learns the field instead (`forgotten()`).
	if (value === null) return undefined
	switch (field) {
		case 'mute':
			return { kind: 'mute', ...ref, on: value === true }
		case 'fader': {
			// Two shapes. The dLive's is {lv, db} and is frozen: lv is 0-127 and
			// dB comes from our own measured table, so the db it sends is ignored.
			// Every other family sends {wire, db, steps} — its own resolution,
			// which may be 16,384 — and its db is the only one we can trust,
			// because the taper that produced it lives on the desk.
			if (typeof value === 'object' && value !== null) {
				const o = value as { lv?: unknown; wire?: unknown; db?: unknown; steps?: unknown }
				// The dLive's shape, and only it, uses our measured table: its own
				// db is ignored because ours is calibrated against that taper.
				if (o.lv !== undefined) {
					const lv = Number(o.lv)
					if (!Number.isInteger(lv) || lv < 0 || lv > 127) return undefined
					return { kind: 'fader', ...ref, level: lv }
				}
				// Everyone else reports dB, which is the portable part. A wire
				// value may come with it (the SQ: {wire, db, steps}) or may not
				// (the DiGiCo SD: {db, steps: null}). Keying off `wire` dropped
				// the SD's levels silently — found on an SD11, 27 Oct.
				const db = o.db === null ? null : Number(o.db)
				if (db !== null && !Number.isFinite(db)) return undefined
				const wire = o.wire === undefined ? undefined : Number(o.wire)
				if (wire !== undefined && !Number.isFinite(wire)) return undefined
				if (o.db === undefined && wire === undefined) return undefined
				return { kind: 'fader', ...ref, level: wire, db }
			}
			const lv = Number(value)
			if (!Number.isInteger(lv) || lv < 0 || lv > 127) return undefined
			return { kind: 'fader', ...ref, level: lv }
		}
		case 'stereo': {
			// Two shapes, per the Client API spec §1b, and a third case that
			// matters more than either:
			//
			//   {linked, half, partner}  the SQ's input pairing. A linked pair
			//                            moves together, so a module that
			//                            ignores it shows a fader move on one
			//                            half and nothing on the other.
			//   {width: mono|stereo}     the Wing's and the SD's inputs, and
			//                            every family's MIXES, the SQ included.
			//                            Says this strip is stereo; says NOTHING
			//                            about a half or a partner.
			//   null / anything else     the family CANNOT SAY. The dLive is
			//                            here: it cannot report an input's link.
			//
			// The spec's words are "`stereo: null` means the family can't say,
			// never mono". We used to answer `linked: o.linked === true` for
			// every shape, which turned "can't say" and "this mix is stereo"
			// alike into a confident "not linked" — wrong on the Wing, wrong on
			// the SD, and wrong on every shipped dLive.
			if (typeof value !== 'object' || value === null) return undefined
			const o = value as { linked?: unknown; half?: unknown; partner?: unknown; width?: unknown }
			const half = o.half === 'A' || o.half === 'B' ? o.half : undefined
			const partner = Number(o.partner)
			const width = o.width === 'mono' || o.width === 'stereo' ? o.width : undefined
			// Only a real boolean is an answer. An absent key is not `false`.
			const linked = typeof o.linked === 'boolean' ? o.linked : undefined
			if (linked === undefined && width === undefined) return undefined
			return {
				kind: 'stereo',
				...ref,
				linked,
				half,
				partner: Number.isInteger(partner) && partner > 0 ? partner : undefined,
				width,
			}
		}
		case 'name':
			return { kind: 'name', ...ref, name: typeof value === 'string' ? value : '' }
		case 'colour':
			return typeof value === 'string' ? { kind: 'colour', ...ref, colour: value as Colour } : undefined
		default:
			return undefined
	}
}
