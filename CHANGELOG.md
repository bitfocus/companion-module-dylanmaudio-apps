# Changelog — dylanmaudio-apps (Bitfocus Companion module)

## 1.2.1 — 2026-12

The 1.2.0 review's fixes (Bitfocus, December 2026), with 1.2.1's own changes.

- **A recorded or learned fader level is the desk's own dB.** On every
  console but the dLive, a fader reports its level in the desk's own units
  (an SQ's run to 16,384) alongside its dB. The Action Recorder and the
  Fader action's Learn ran that wire value through the dLive's 0–127 table,
  which clamps it to the top: a recorded SQ fader move could come out at
  about +10 dB, and a playback would send that to the console. Both now take
  the desk's dB, and a −∞ it reports stays −∞; a dB-only desk (the DiGiCo SD)
  now records and learns at all. A dLive is unchanged.
- **Fader: adjust by dB works on a desk that reports dB only.** On the
  DiGiCo SD every press asked the desk again and said "press again". It now
  steps from the desk's dB, and from −∞ when that is what it reports.
- **Open-app keys from an older page export open their app.** A key built
  before the Press option, arriving with buttons Companion upgrades without
  the connection's settings, was refused as "not in the list of choices".
  It now does what the app does by default.
- The help's link to the talkback flash page points at this repository.
- Test scripts and dated working notes are out of the module's repository.
- **Console Recorder's EXPORT TAKE key** (dylanmaudio/dLive-Utility-Apps#919):
  exports the last take's mix to "Take Mixes" in the export folder. It needs
  a Console Recorder that offers it; an older one simply doesn't list it.
- **Show Recorder is now Console Recorder** (dylanmaudio/dLive-Utility-Apps#886),
  the name it launches under at 1.0. Only names change: the connection,
  its logo key, the actions' names and the help. Every id stays the same
  (the `sr` app, its actions, options and variables), so keys already on a
  page keep working and no upgrade script is needed.
- **Console Recorder's Markers and Marker names variables**
  (dylanmaudio/dLive-Utility-Apps#765): offered by a Console Recorder that
  reports them, with no setup.
- **Previous / Next Region keys, with icons of their own.** Console
  Recorder gains **PREV REGION** and **NEXT REGION**
  (dylanmaudio/dLive-Utility-Apps#905), which step through regions only;
  PREV / NEXT MARKER still step through markers and regions alike. They
  need a Console Recorder that offers them; an older one simply doesn't
  list them. Console Control's region keys get the same icons: the region
  bracket with the marker keys' arrow, in place of the cue arrows they
  borrowed. Presets only: keys already on a page keep their look.
- **Console Control has one CUE SCENE key and one CUE ACTION key, and both
  choose.** They open Console Control's dialog, as in 1.2.0. The fixed-number
  **CUE SCENE #** and **CUE ACTION #** keys are gone from the presets; the
  **Insert Cue: Scene…** and **Insert Cue: Action…** actions stay, so a key
  already built on them keeps working, and a fixed number can still go on
  any key, as a fixed fader level does.

## 1.2.0 — 2026-12

- **Console Control's cue keys can ask** (dylanmaudio/dLive-Utility-Apps#873).
  **CUE SCENE**, **CUE ACTION** and the new **CUE VALUE** open Console
  Control's own dialog for the selected track — the same one its S, A and V
  keys open — so one key covers every scene, action or fader level, typed at
  the Mac. Needs a Console Control that offers them; an older one simply
  doesn't list these keys. The keys that insert a number fixed on the key
  are still there, now labelled **CUE SCENE #** and **CUE ACTION #**, and a
  fixed fader level is the **Insert Cue: Value…** action on any key.
- **Previous / Next Region keys for Console Control** (#801), beside
  Previous / Next Marker. Needs Console Control 0.4.1 or later.
- **Another app's failures are no longer reported as this module's**
  (#808). Every app's acks share one stream from the bridge, and on 28 Nov
  Console Control's Sync acks were logged here as failed presses. Each
  command now carries a cid unique to this connection, which works on every
  bridge including MIDI Bridge 1.4.5, and from Console Bridge 1.5.0 an ack
  naming another lane is ignored outright.

- **Every open-app key works again, and the two windowed apps only open**
  (#705). The Birmingham rehearsal's Companion log (26 Nov 2026) has 13
  presses that did nothing, across the Show Recorder, Console Control and
  Time Code Tool connections: `Failed to parse action options for action
open_app: {"window":"Value is not in the list of choices"}`. #705 gave
  `open_app` a `window` dropdown, and Companion refuses a dropdown whose
  stored value isn't one of the choices — it does not fall back to the
  option's default. Every key built before that option existed has no value
  for it, and so does every key dropped from the module's own presets, since
  Companion builds a preset's actions from the preset's options and fills in
  no defaults. All 18 open-app keys on the operator's own machine were in
  that state. Two fixes, because it takes both: the presets now carry the
  option, and an upgrade script fills a missing or invalid one on every key
  already on a page. The option id is unchanged.

  What it gets filled with is now per app (the operator, 27 Nov 2026). The
  four menu-bar apps toggle, as before: their window is a panel. Show
  Recorder and Console Control only bring the window forward — those two
  _are_ their window, and a second press hiding it mid-show takes away what
  the first press opened. Both remain settable per key.

- **A feedback the bridge cannot answer now says so.** Nine of the module's
  21 feedbacks read the param family — the three assigns, mix assign, send
  level, HPF and the three preamps — and Client API v1 has no mirror path
  for any of them, so in bridge mode they only ever reflect what this module
  itself set. That limitation is real and companion/HELP.md has always
  stated it; what it also promised was that the limitation is _visible_, in
  `$(<label>:unsupported_gets)`. It was not. The only thing that filled that
  variable was `BridgeLink.query()`, and nothing but an **action** ever
  called it — a feedback just registered its path. So an operator who put an
  "HPF is on" feedback on a button got a button stuck at false, an empty
  diagnostic variable and not one line in the log. Reported by a customer on
  1.1.2 (23 Nov 2026) as "all the companion feedbacks that pull actual
  values from the console don't seem to be working", having found the HPF
  and then the assign. Each of the nine now asks for its value when its
  subscription is new — on placing the feedback, on editing its options, and
  after a reconnect — which in bridge mode sends nothing and records the op
  instead, and in direct mode primes the feedback from the desk. Each also
  carries the limitation in its own description, so it reads in the picker
  before a button is built on it. The mirror paths themselves are the
  bridge's to add; nothing here changes what the module can know.

- **Show Recorder's view keys: 31 more controls** (#704, #705). Its side
  panel's seven sections, each as a key that lights while the section shows
  and a second key that pops the same section into its own window; the four
  pages (Tracks, Patch Matrix, Mixer, Processing); meters, zoom, track
  height, arm and disarm all, add region, find songs, sync from the console,
  and recall scenes in playback. The last one carries the red bar and lights
  amber, not green: the app calls it show-critical while it is on, because
  playback then moves the desk by itself. The fixture came from the monorepo
  by the usual sync; tx.json, rx.json and protocol.md were identical first,
  so nothing was promoted upstream.

- **The log stops saying a console it doesn't know means dLive only.** A
  console Console Bridge drives but this version hasn't been checked against
  now reads "has not been checked against one" — the module drives seven
  others. The log also says "an LV1", "an SQ" and "an Avantis".

- **The Qu and the LV1 are driven.** The module now tells Console Bridge it
  handles an Allen & Heath Qu (the current range) and a Waves LV1, so the
  bridge no longer refuses what it sends them. On both, as on the SQ: mutes,
  scene recalls by their place in the list, and levels in dB once the bridge
  has verified that desk's dB law; a dLive 0–127 level is never sent. Needs
  Console Bridge 1.5.0 or later set to that console.
- **The bridge is called Console Bridge, its own name since 1.5.0,** and the
  settings, help and store listing now say which consoles this version
  drives. They said "dLive Console Bridge", and the help still said this
  module drives only a dLive, which stopped being true when levels in dB and
  the bridge's desk checks arrived (below). Named now: the dLive, and with
  Console Bridge 1.5.0 or later the Avantis, SQ, Qu, WING, DiGiCo SD and
  Quantum, and LV1: the families the bridge has checked on a desk and this
  module tells the bridge it handles. DiGiCo is named by series, not by the
  SD11 and Quantum 112 that were checked, so people with other SD and
  Quantum desks can try it (#716). No action, option or setting changed, so no
  key needs touching.
- **Show Recorder is the sixth app** (port 8775), built from its own control
  catalogue like the other four: transport, markers, dropout reset, takes and
  the session's state on the keys. Its Master Out mute is a red key while the
  output is muted, not the green a toggle's own state would give it, and it
  carries the show-critical bar, because un-muting is the half that can
  surprise a room.
- **Show Recorder's Add marker has a ready-made key.** It drops a marker
  with no name, as Console Control's Add Marker does; the app names it. A
  control that takes typed text gets a preset only when the app's own pattern
  says a blank value is allowed. Today that is this one control: Console
  Control's and Time Code Tool's text controls all need something typed, so
  they still have no preset. The action itself is unchanged, so a key you
  built with a marker name keeps its name.
- **The logo key closes the window it opened** (dylanmaudio/dLive-Utility-Apps#705).
  Opening an app's window from a deck was handy, but closing it took the
  mouse. Now, where an app offers its window as a switch, the logo and
  menu-bar keys open the window, close it on the next press, and light a
  bar along the bottom while it is open. An app version without that switch
  is brought to the front as before. Keys already on a page get the new
  behaviour with no change; a new **Press** option on the action keeps
  "only bring it to the front" for anyone who wants that.
- **A key can say which app it belongs to.** Two new connection settings,
  each on its own: _Frame preset keys in the app's colour_ puts a frame in
  the app's bright colour on all four edges, and _Add the app's initials_
  puts a badge (CB, TL, PT, TC, CC, SR) in the top-left corner. Together or
  apart, they let Console Control's Next Marker and Show Recorder's Next
  share a page without being mistaken for each other. Both are off by
  default: on a page of one app, the logo key says whose page
  it is, and the deck stays neutral so that state stands out. Text moves
  clear of the badge and inside the frame. A show-critical bar is still
  drawn over the frame. Keys already on a page are untouched. The look was
  chosen from four candidates on a real deck.
- **MIDI Bridge is now Console Bridge** (dylanmaudio/dLive-Utility-Apps#694).
  The app is renamed at its 1.5.0, because it no longer speaks only MIDI —
  OSC to the Wing and the DiGiCo SD — and because the old
  name was crowded. This module follows it in every word you see: the
  connection's name and help, the status and log lines, the key labels, the
  store description. For this release it says "formerly MIDI Bridge" where
  you would go looking, and the store lists both names, so a customer still
  running 1.4.x finds the connection they know. **Nothing you have built
  moves**: every action and option id, the `bridge` connection type, your
  variables and your buttons are untouched, and no upgrade script is needed.
  Two sentences keep the old name on purpose — the ones that say Run and
  Restart need the bridge app at 1.1.9 or later, because that version only
  ever shipped as MIDI Bridge.

- **The transport keys carry a mark, not just a word.** Record, stop, play,
  to start, previous and next now draw ⏺ ■ ▶ ⏮ ⏪ ⏩ above their label, and the
  state keys an operator hunts for in a dark venue carry one too: mute, panic,
  chase, lock, undo and redo. The marks are text, drawn from Companion's own
  symbol fonts, so they add nothing to the module's size and a feedback
  recolours a mark exactly as it recolours a label — one REC key goes red
  while it records, rather than needing a picture per state. Nothing is marked
  that a mark would not help: a name, a value or a mode stays a word, because
  if every key is a picture the transport has nothing to stand out against.
  `tools/glyph-check.mjs` renders each mark through Companion's own canvas and
  fonts and records what came back, and the suite holds the table to that
  record — a mark that would arrive on a key as a missing-glyph box, or in the
  emoji font's own colours where a feedback could not light it, fails here
  instead of in a show.

- **And 71 of them now carry drawn icons.** The apps' own artwork — play,
  stop, record, markers, cues, windows and the rest — replaces the font mark
  on the controls it was drawn for: white, at the top of the key, with the
  word beneath it at one size across a row, so the ring and the background
  still carry the state. A control the artwork has no drawing for keeps its
  character mark. Show Recorder's logo now fills its key like the other
  apps' do. Console Control gains **CUE SCENE** and **CUE ACTION** keys, a
  fixed number per key that you set on the key (each starts at 1). As
  before, keys already on a page keep the look they were placed with; a
  newly placed preset has the new one.

- **Each app's key wears the app's own colour, as the app reports it.** The
  identity key — the logo that opens the app — is painted from the `brand`
  block in `/ctl/v1/info`, so a colour the apps re-pick reaches Companion
  with no module change. Which of the two reported colours a key takes is
  settled by measurement, not taste: text on `main` reaches 3.8:1 for
  Console Control and about 4.0:1 for Pilot Tone, Time Code and Show
  Recorder — fine behind the large semibold titles their own windows put
  there, short of the 4.5:1 that small text needs — so a key takes `deep`,
  which is 4.9:1 or better everywhere, and the test re-measures it. An app
  too old to report a block, or one that reports a colour in a shape this
  can't read, falls back to the hand-typed table field by field; that table
  is held against every control fixture on each run, so it cannot quietly go
  stale. The rest of the deck stays neutral: a lit key means something
  happened, not which app it belongs to.

- **A fade that didn't land now says so.** A fade and a cold sync's Gets are
  accepted rather than finished — the bridge answers "pending" and states the
  outcome once, in an ack on the stream (#602). Every failed ack went to the
  log at debug, which Companion doesn't show by default, so a fade the desk
  never ran read exactly like one that worked: no line, no status, the fader
  simply where it was. Those now warn and name the op, which the ack itself
  doesn't carry. The one that doesn't warn is a fade stopped by your own next
  write to that fader, or by a second fade on it: that is what those presses
  mean, and it logs at info instead of crying wolf.

- **A desk the bridge verifies while you are connected now works** without
  reconnecting. MIDI Bridge re-sends its console block whenever it changes,
  and the module was reading it only at connect — so on a console the bridge
  can only identify after asking the desk its model, the connection could sit
  there saying "this module version drives a dLive only" for the whole
  session on a desk it was free to drive. The scene settings are re-read from
  the same block.
- **A value the bridge says it no longer knows is no longer invented.** The
  Client API sends `null` for a path it cannot answer, and on an Allen &
  Heath Avantis every scene recall — including one pressed from Companion —
  forgets every mute and level, because the desk sends the recall and none
  of the values it changed. The module read that `null` as a value: a
  forgotten mute became "not muted", and a forgotten fader became level 0,
  which is −∞. So after a recall on that desk every input read un-muted at
  −∞, stated as fact. It now un-learns the field instead, and the variable
  goes blank, which is the honest answer and what the Client API asks a
  client to show. On a dLive nothing changes: that mirror keeps the values
  until something re-reads them.
- **A recall that reports no place no longer puts the current scene at 0.**
  A scene event can carry `number: null` with the number on screen beside
  it, and `Number(null)` is 0, so the current scene went to 0; the module
  now reads the screen number instead. The two families whose own recall
  the bridge announces at send (the Wing, the Avantis) count their scenes
  and so fill the place in, so this is a guard against a 0 that no shipped
  desk produces today, not a fix an operator will see. Same cause as the
  snapshot fix above it in this list, in the live stream rather than at
  connect.
- **And the current scene no longer blanks on a recall by number** (a
  DiGiCo). The module applies what its own press implies, so a feedback
  lights without waiting for the desk — but a recall by number carries no
  place to apply ("9.99" is not the ninth snapshot), and it was applying
  the missing one anyway, emptying `scene_current` on every recall until
  the desk's echo arrived a few milliseconds later. Where no echo came —
  a Quantum 112 refusing a snapshot that doesn't exist — the variable
  stayed empty for the rest of the session. A number is no longer taken
  for a place: the variable now waits for the desk's own word, and a
  refused recall leaves it as it was.

- **Linked stereo pairs are no longer invisible** (#268). MIDI Bridge
  reports `{linked, half, partner}` per strip and the module was dropping
  it, so a pair looked like two unrelated strips: a fader move on one
  half showed nothing on the other, and a channel picker stepped through
  both halves of a pair. It now lands at connect with the rest of the
  mirror. New per-strip variables `linked_*` and `partner_*`, and three
  feedbacks — partner number, half (A/B), and is-linked. The partner
  feedback takes an expression index on purpose: a picker needs the
  partner of whichever channel it is pointed at, and Companion can't
  nest `$(dlive:partner_ch$(custom:ch))`.
- **Levels on a console that isn't a dLive.** A fader was a 0–127 dLive
  wire value all the way down, which is unity here and near silence on a
  14-bit desk. The level a caller asks for now carries its own scale —
  dB, or a dLive lv — and the link resolves it against the family it is
  attached to: dB goes to another desk as `db` / `to_db` and the bridge
  converts with the law that desk is actually set to. A raw 0–127 is
  refused there and says why, because there is no honest way to read it.
- **The level that comes back is the desk's own.** Another family's
  mirror sends `{wire, db, steps}`; we keep its dB rather than running
  its wire value through the dLive taper. The dLive's `{lv, db}` is
  unchanged, and its dB still comes from our measured table.
- **Nudges step in dB**, which every family understands, instead of
  stepping the dLive's table.
- Levels stay held back when `capabilities.fader_db` is false: that means
  the bridge hasn't verified that family's law on a desk, so a dB would
  not land where it says.
- **The current scene no longer reads blank until the first recall**
  (#342). The mirror reports it as `{number, name}`, an object, and the
  module read that as a number: `Number({…})` is NaN, so the value was
  dropped without a word. A connection made mid-show — which is every
  connection, after a Companion restart — left `scene_current` and
  `scene_current_name` empty while the desk sat on a scene, and they only
  filled in when someone recalled the next one. Seen on a Behringer Wing,
  27 Oct, parked on scene 2 with both variables blank. A decimal scene
  number (an SD's 1.50) is kept rather than discarded as well.
- **Console Control's reference-out mute has a key.** The app added the
  control, so the presets carry it: REF OUT MUTE, lit red while the output
  is muted rather than the green a toggle's own state would give it, and
  carrying the show-critical bar, because un-muting is the half that can
  surprise a room.

## 1.1.2 — 2026-11

A review-fix release. Nothing in it changes what a button does — except
that two things now stop sooner than they used to.

- **Stopping a button now stops the press.** Companion's "Abort actions on
  button" reaches an app press: a Console Control or MIDI Bridge key left
  waiting on a slow app — the bridge's Restart is the one that can take
  seconds — gives up at the abort instead of waiting out its 15 s. An
  aborted press logs nothing and doesn't mark the app as not answering,
  because the app never failed.
- **The link check reuses its connection.** The "is the app still there?"
  check read nothing back from the app's reply, and Node holds a connection
  until its reply is read. At the size these apps answer today nothing was
  wrong, but a larger reply would have opened a fresh connection every
  check.

The rest is repo housekeeping the Bitfocus review asked for, with no effect
on the module inside Companion: the module template's `.gitignore`,
pre-commit hook, husky and lint-staged, its release workflow, CI that
doesn't keep Git credentials after checkout, and the Node 26 runtime that
API 2.1 expects.

## 1.1.1 — 2026-10

Same module as 1.1.0, which was submitted and withdrawn before review —
the store's submission page won't take a version number twice, so the
release is renumbered. It also carries two dependency bumps the Bitfocus
fork merged after 1.1.0 was tagged (brace-expansion, source-map-js).

## 1.1.0 — 2026-10 (withdrawn, never published)

A dLive release. It also makes sure it stays one: MIDI Bridge can now
drive other Allen & Heath consoles, and this version refuses them rather
than half-driving them.

- **This version drives a dLive, and refuses any other console.** MIDI
  Bridge is learning to drive other Allen & Heath desks. Every op this
  module sends carries dLive meaning — the raw path is dLive bytes, and
  even a plain fader is 0–127, which on a 14-bit desk is not unity but
  near silence. So when the bridge reports a console family this version
  doesn't know, the module sends nothing at all, says which desk it found
  in the log, and shows it in the connection status. It doesn't move its
  own keys either: a refused press leaves the button where it was.
  It doesn't ask such a desk anything either: a cold sync's dLive-shaped
  Gets earn one rejection per strip from a bridge driving an SQ.
  A bridge that reports no console family is a dLive, so every bridge in
  the field today is driven exactly as before. Refusing is the reversible
  choice — a later version can turn a console on without breaking a
  button anyone has built.
- `capabilities.raw: false` from the bridge is now honoured: the raw path
  stays quiet instead of sending bytes the bridge will reject.

Ground work for Companion on another machine than the apps (#106): a
CompanionPi, through a tunnel today and the apps' LAN access later.

- **A bridge or app that stops answering shows within about 20 s.** A Mac
  that sleeps, or a network that drops, used to leave the connection green
  for about 70 s, and presses in that time changed the keys but never
  arrived. While a stream is quiet the module now asks whether the app is
  still there. A lost press logs a warning and asks at once.
- **Console is answering goes off when the bridge goes away.** It stayed
  lit, and `$(dlive:connected)` true, after the bridge quit or became
  unreachable.
- **Tokens are secrets.** The bridge token is a secret-text field, kept in
  Companion's secrets store rather than the connection config; an upgrade
  script moves one that was set. It also goes to the bridge app's control
  port. Each app connection has an **App token** too. Both stay empty while
  the apps accept connections from their own Mac only.
- **A refused token says so**, and is asked about every 10 s, not read as
  an expired lane and retried every 2 s.
- Status messages give the address and the reason (connection refused, no
  answer, unreachable, address not found), and no longer say "this Mac"
  about an app on another one. An IPv6 bridge address makes a valid URL.

Talk Light Trigger and Pilot Tone Trigger 1.3.0 reach the console
through MIDI Bridge. These keys come from the apps' own catalogues, so
they appear once the apps are updated:

- **MIDI Bridge link**, a variable and a feedback on each app's
  connection: connected, no console, reconnecting, not responding,
  absent, or direct (the app's old Direct TCP or MIDI port).
- **Not reaching the console**, lit while the app is armed and can't
  reach the console: the app's red tile.
- **Pilot Tone: Send now** (a SEND NOW key). It sends the failover or
  signal OK that wasn't delivered within 10 seconds, and is enabled only
  while one is waiting.

## 1.0.3 — 2026-09

- **Cue list, Scene Go / Next / Previous and Send CC to the Surface now
  refuse.** They belong on the console's Surface socket, which the MIDI
  Bridge doesn't open; its one console connection is the MixRack's, where
  the same bytes mean something else. Verified on the Virtual dLive: "cue
  list: recall ID 11" recalled **scene 12**. They now send nothing and say
  why, in the log and in their own names, rather than moving the show to
  the wrong scene. **Scene recall** is unaffected. The GO / Next /
  Previous presets are gone.
- The styled **Run** key read "RUN / NING" while an app ran; its label now
  holds the word whole.
- Every key on the importable **TALK page** read "TAL / K"; same fix.
- Pilot Tone's **Signal Degraded** is purple on the menu-bar icon and the
  level meter, matching the app since 1.1.3 (it was orange).
- The **bridge token** setting and the help no longer speak of LAN access:
  the bridge listens on its own Mac.

## 1.0.2 — 2026-09

- **Names and colours arrive on connect.** The desk announces only what
  changes, and the bridge's mirror starts empty, so a connection made
  mid-show showed nothing until someone moved something. The module now
  asks the bridge for each strip in scope on connect and on **Resync**,
  through its `query` op. **Ask the console for** in the connection
  settings chooses how much: names and colours, plus mutes and levels, or
  nothing.
- **Muted keys say MUTED**, on a red darker than any desk colour — a
  channel coloured red read the same muted or not.
- **One text size for desk text** across the MIDI Bridge presets — names,
  levels, scene names, MUTED — chosen to hold a full-length dLive name
  whole. `auto` picked a size per label, and a fixed size that is too big
  breaks the word rather than shrinking it ("Maste r").

## 1.0.1 — 2026-09

- `legacyIds` is empty, as the module review asked for a first release.
- Pilot Tone Trigger 1.1: the **Flip A/B** key, the **Signal Degraded**
  state on the status tile (violet), the menu-bar icon (orange) and the
  level meter, and the `integrity_errors` variable.

## 1.0.0 — 2026-09 (submitted to Bitfocus)

First release. One connection per dylanmaudio app:

- **dLive MIDI Bridge** — attaches to the bridge's Client API as a named
  lane (never to the console directly): mutes, fader levels with timed
  fades, names, colours, scene recall and Actions, with full state
  feedback, variables and self-labelling presets; bridge start / stop /
  restart and status through the bridge's own control endpoint.
- **Talk Light Trigger** — Run and Threshold, live state, and the Talk
  flash page (`companion/talk-flash.companionconfig`).
- **Pilot Tone Trigger** — Run, Failback mode, Reset, the tone generator,
  the threshold; state reflected on the keys.
- **Time Code Tool** — Start/Stop, Read/Generate, input source, MTC and
  LTC output, counters, generator start and rate, and multi-key timecode
  readout presets.
- **Console Control** — every remote-flagged command of the app's
  registry (transport, locate, record, Show Mode, conform), state from
  the app's tick.
- Every app: an "open app" key that brings the running app forward,
  a status feed, and the app's own "Companion control" and "Lock
  show-critical controls" switches honoured.

Requires the apps (MIDI Bridge 1.1.9+ for the bridge controls). Companion
5.0+ (`@companion-module/base` 2.1). MIT.
