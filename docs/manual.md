# AgentLoops manual

AgentLoops is a DAW for AI agents, in the spirit of FL Studio. A **song** is a project file (`*.alp.json`): channels play notes with an instrument each, patterns are placed on a timeline, and the studio plays the song and exports it as audio. Every channel is also an agent, so a song can be a multi-agent pipeline too: the channels' output flows through a mixer of buses, and what reaches **Master** is the result. You write the song with a generator script or the Studio MCP tools, listen, and iterate.

Three reference files sit next to this manual. Read one when you need it:

- [sounds.md](sounds.md): every instrument, with its range, what `vel` does, and whether a long note holds or rings out.
- [genres.md](genres.md): genre menus (progressions, rhythms and sounds) for about 30 genres: pop and mainstream, electronic, J-pop and J-rock, band and groove, acoustic and world, cinematic.
- [pipelines.md](pipelines.md): songs as agent pipelines: the barrier rule, buses and gates, `llm.agent` and `harness` channels, and runs.

## Concept map

| Term | What it is |
|---|---|
| **channel** | An agent definition: a generator (`script`, `llm.agent` or `harness`), a keymap, input buses, an output bus. An instrument channel leaves out generator and keymap. |
| **instruction / keymap** | A channel's keymap is a list of instructions. Each has a `key` (integer, 60 is the default), a `name`, a prompt `template`, and an optional output `schema`. |
| **note** | One call of a channel: `{start, len, key, text?, bend?, when?, pass?, slide?}`. A running note is a **voice**. `bend: [[tick, semitones], ...]` moves its pitch (see pattern notes). |
| **chord** | Several notes at the same `start`: they run concurrently (parallel agents). |
| **pattern** | A bar-sized (default 16 steps) set of notes. `steps` is a shorthand (key 60), `notes` is the full form. |
| **loop** | `loop: {max, until}` on a pattern or a clip. Replays the pattern until the CEL `until` is true or `max` passes. `max` is required. |
| **arrangement** | The timeline: clips that place patterns at positions. `run_start` plays one. |
| **bus** | A mixer lane. Channels write to their `output` bus (default `master`); channels read buses via `inputs`. |
| **sends** | A bus forwards frames to other buses: `mode` is `all`, `final` (only final frames), or `sidechain`. No `sends` means everything goes to Master. |
| **sidechain** | A sidechain send delivers frames to `side.last` of the target bus, for its gate to read, instead of passing them through. |
| **processors** | Slots on a bus (`slots`): `fx.gate`, `fx.validator`, `fx.formatter`, `fx.limiter`. Use `plugin_search` for params. |

## Time

- Positions are ticks (24 per step, 384 per bar) or `"bar:step"` strings, 1-based, 16 steps per bar: `"1:01"` is the start, `"1:09"` is half a bar in, `"2:01"` is bar 2. `"bar:step:tick"` also works. Prefer the strings.
- When notes are agent calls, time is barrier based: a channel only sees what a bus received at an earlier barrier. See [pipelines.md](pipelines.md).

## Project JSON, by entity

Field notes for the music side (the agent side is in [pipelines.md](pipelines.md)):

- **channel**: `id` (unique), `name`, `generator`, `keymap` (leave both out for an instrument channel), `inputs`, `context` (`fresh` | `persistent` | `per-pattern`: how long the conversation lasts across notes), `output` (bus id, default `master`), `polyphony` (concurrent voices, default 4), `retries` (default 1), `onFail` (`stop` halts the run, `skip` records an error frame and continues), `mute` (`true`: its notes are skipped), `solo` (if any channel is soloed, only soloed channels play).
- **channel `samples`** (only with `"sound": "sample"`; see Making music): `{"60": "sfx/riser.wav"}`, MIDI key -> an audio file in the song's folder. The path is relative to the song file, uses forward slashes, stays inside the folder (no `..`, nothing absolute) and ends in `.wav`, `.ogg`, `.flac` or `.mp3`. Validation checks the spelling, not that the file exists: a missing file fails `audio_export` with `sample files failed to load: <path>`. `channel_upsert` replaces the whole `samples`.
- **channel `gate`** (only with `"sound": "sample"`): `true` ends each note at its `len` with a short release. Without it a file plays to its end. Use it for a pitched instrument made from your own files; leave it off for vocals and effects.
- **channel `synth`** (only with `"sound": "synth"`): the channel's own synth patch: oscillator layers, drive, a filter and an envelope. The fields are in [sounds.md](sounds.md). `channel_upsert` replaces the whole `synth`.
- **clock**: `{bpm}` (default 120) is the studio's playback tempo: a speed limit, not a schedule (see `pace`). The grid is fixed at 16 steps per bar, 24 ticks per step.
- **channel `mix`** (how the channel sounds in the mix; `mixer` is something else: it routes the agents' frames): `{"pan": -0.3, "eq": {"highpass": 120, "lowpass": 9000, "bands": [{"f": 350, "q": 1, "db": -3}]}, "comp": {"threshold": -18, "ratio": 3, "knee": 6, "attack": 0.01, "release": 0.15}, "reverb": 0.1, "delay": 0.15, "duck": 0.7, "duckBy": "drums"}`. Every field is optional, and a channel without `mix` sounds as before. The channel's notes go through EQ, then the compressor, then the duck. The sends are taken after the compressor. `channel_upsert` replaces the whole `mix`; to change one field, use `project_patch`.
  - `pan` (-1…1) is added to each note's `pan` (clamped to -1…1).
  - `eq`: `highpass` and `lowpass` in Hz (12 dB per octave), and up to 8 peaking `bands` (`f` in Hz, `q` default 1, `db` -24…24).
  - `comp`: a compressor, with the defaults shown. Web Audio adds makeup gain (about +3.6 dB at -18 dB and ratio 3), so lower `gain` to compensate. The channel's notes start 6 ms early to make up for its lookahead.
  - `reverb` (0–1) replaces the sound's own reverb send (for a kit, every piece's); 0 makes it dry. `delay` (0–1) sends to the song's delay; the default is none.
  - `duck` (0–1) is how far the kick pushes the channel down: 0.72 for the pumped sounds, 0 for the rest; 1 is silence on the hit. `duckBy` names the drum channel whose kick (35/36) does it, and a `rock` kit works too, as does a `sample` channel that plays its kick on 35 or 36. Without `duckBy`, the kick of any kit except `rock` ducks it.
- **song `mix`**: `{"master": "limiter", "delay": {"time": 3, "feedback": 0.35}}`.
  - `master`: `limiter` (default) catches peaks at about -1 dBTP and leaves the balance between parts and sections alone. `compressor` is the heavy master compressor that songs had before the limiter; it evens sections out. `none` has no master stage, so a loud song clips; use it to master elsewhere.
  - `delay`: the shared delay that every channel's `mix.delay` feeds. `time` is in 16th steps (0.25–16; 3 is a dotted 8th) and follows the tempo. `feedback` is 0–0.95.
- **pattern notes**: `steps: {"channelId": [1,0,0,0, ...]}` is a quick drum-style row (key 60, one step each). `notes: {"channelId": [{start, len, key, text, bend, vel, when, pass, slide}]}` is the full form; `len` is in ticks (default 24). A channel with no `keymap` takes any key from 0 to 127; with one, the key must be in it.
  - `bend: [[tick, semitones], ...]` bends the note's pitch. `tick` counts from the note's start (96 to a beat): whole numbers, 0 or more, each later than the one before, none past `len`. `semitones` is relative to `key` (fractions are fine, -48 to 48). The pitch moves in a straight line from point to point: before the first point it sits on `key`, after the last it holds. A scoop up into the note: `[[0,-2],[24,0]]`. A slide at the end of a note, to land on the next one 5 semitones up: `[[72,0],[96,5]]`. A slur with no new attack: one long note that bends near its end, `[[80,0],[96,7]]`. It is not `slide`, which continues an agent's conversation. Every synth and recorded sound bends, a chord of oscillators (`supersaw`, `pad`) as one, and the vibrato and wobble LFOs keep their rates. Cymbals and `shout` do not bend, and the noise band of `noise`, `chop` and `growl` and their vowel filters stay where they are.
- **pattern `chords`**: the pattern's chord chart, `"Dm7 | Bbmaj7 | Gm7 | C7sus4 A7"`. `|` separates bars, and the chords in a bar (1, 2, 4, 8 or 16, separated by spaces) share it equally. A chart shorter than the pattern repeats. Write a slash chord as `F/A` and no chord as `N.C.`. Qualities: major (nothing), `m`, `5`, `dim`, `aug`, `sus2`, `sus4`, `6`, `m6`, `69`, `add9`, `madd9`, `7`, `m7`, `maj7`, `mMaj7`, `dim7`, `m7b5`, `7b5`, `7#5`, `7b9`, `7#9`, `7sus4`, `9`, `m9`, `maj9`, `9sus4`, `11`, `m11`, `maj7#11`, `13`, `m13`, `maj13`.
- **pattern `follow`**: instrument channels that play the chart, with no notes to write: `{"pad": {}, "bass": {"part": "bass", "rhythm": "x---x---x---x---"}, "arp": {"part": "arp", "rhythm": "x-"}}`.
  - `part`: `chords` (default; up to 4 notes, each chord voiced close to the one before), `bass` (the root, or the note after the slash) or `arp` (the chord's notes going up, one per `x`).
  - `rhythm`: one character per 16th step, repeated through the pattern: `x` plays, `-` holds, `.` rests. Without it each chord is held. A chord that changes under a held note starts the new chord.
  - `around` (24–96) is the key the part stays near: 55 for chords, 36 for bass and 72 for arp unless you set it.
  - A channel can follow and have `notes` in the same pattern; both play. Followed notes have `vel` 0.5.
- **arrangement clip**: `{type: "pattern", ref, track, start, len?, loop?}`. `loop` here overrides the pattern's. Only pattern clips exist today. The studio's Playlist has one row per channel and draws a clip on the row of every channel its pattern plays; `track` only keeps layered clips on separate lines in `score_view`. The user can split a section there: `verse` becomes a pattern per channel (`verse-drums`, `verse-bass`), each clip on a track named after its channel. Edit those parts; don't put the whole section back.
- **arrangement `markers`**: `[{at, text}]` on an arrangement. `at` is a tick count or `"bar:step[:tick]"`; `text` is a non-empty note. They are the user's notes on the timeline and do not affect playback.

## Tools (Studio MCP)

Read: `project_get` (`summary: true` for an outline), `project_validate`, `score_view`, `plugin_search`, `take_list`, `take_get`, `studio_status`, `studio_focus`, `studio_view`.
Edit: `project_create`, `project_open`, `project_replace`, `project_patch`, `channel_upsert`, `pattern_upsert`, `bus_upsert`, `arrangement_upsert`, `undo`.

To write a whole song at once, write it from a **generator script** kept in the song folder (for example `song.gen.mjs`, writing `song.alp.json`), so the user can rerun and tweak it. When the script rewrites the open song's file, the studio (or, with no studio, your next tool call) loads it as one undoable edit labelled `file`, so `undo` steps back over it. Don't `project_open` the file again: that clears the undo history. `project_replace` sends a whole song inline, which suits a small one. Replacing the `init` starter song ("hello") is fine without asking.
The user's changes to a channel's volume (`gain`), pan, mute, solo and `mix.reverb`/`mix.delay` made in the studio (or over MCP) survive a rerun of the script unless the script changes that same value; the reload's summary says what was kept (`song.alp.json changed on disk; kept the studio's changes: drums volume, ride mute`). To make them part of the song, read them with `project_get` (`summary: true`, which lists each channel's `sound`, `gain`, `mute`, `solo` and `pan`) and copy them into the script. Markers added in the studio are kept the same way (`kept the studio's changes: main markers`), as long as the script does not write `markers` itself. So are a pattern's `chords` and `follow` (`verse chords`), unless the script changes them too.
Run: `run_start`, `run_status`, `run_stop`, `voice_reply`.

Every reply ends with a line `open project: <file>`: the file your edits go to. When the MCP server restarts, it opens its `--project` file again, not the last one you opened, and says so in its first reply. If a song has several project files (a variant, a version with vocals), read that line before you edit, `project_open` the right file again if it changed, and pass `path` to `audio_export`.

Audio (edit scope): `audio_export` renders the song or one pattern to `mp3` or `wav` in the project folder. `path` renders another project file without opening it (the audio lands in that file's folder), and the result's `project` names the file it rendered. The open studio's tab renders it, or headless Chromium when no studio is open; about 0.3x the song's length in Chromium, slower in Firefox (progress is reported). `file` is a plain name, default is the song name; it refuses to overwrite unless `overwrite: true`. Without ffmpeg on PATH an MP3 request keeps the WAV and says so. With `stems: true` it writes one WAV per channel that sounds instead (mute and solo apply), into a folder next to the song: `file` is the folder name (default `<song>-stems`), and each stem is `<nn>-<channel id>.wav`, where `nn` is the channel's place in the channel list. Every stem is the mix's length from the song's start. The stems are pre-master (no limiter), each has its own reverb and delay, and a pumped stem still ducks on the kick. Together they sum to the mix before the master stage. It takes one render per stem, in one browser. `overwrite: true` replaces the folder's old stems. Each export also returns loudness: the whole file's LUFS and sample peak, and each section's (a section is the part between clip edges, with the patterns playing in it). A stem reports its LUFS per section too, so a missing or quiet part shows up there. It also returns `bands`: the mean power (dB re full scale, `null` for none) in `sub` (under 60 Hz), `low` (60–250), `mid` (250–2000), `high` (2000–6000) and `air` (above 6000), for the whole file and each section. With `stems: true` each section lists, per band, the summed `db` and `parts`, the channels with at least 5% of that band's power (as a percent, biggest first), and `buried`: the channels that have notes in the section but can't be heard (a section 20 dB or more under the channel's own loudest one counts as a release tail, not playing): while they sound they reach 5% of no band (masked), or they are 30 dB or more under the section's loudness.

The server lists only what its `--scope` allows. `agentloops init` registers it with `--scope run --budget 1`, so every run is capped at $1 unless the user raises `--budget` in `.mcp.json`. If `run_start` is missing, the server was started with a narrower scope (the bare default is `edit`, which cannot spend money). Either ask the user to add `"--scope", "run"` to the server `args` and restart, or run `node <path to agentloops>/src/cli.ts render song.alp.json` through a shell.

- **Edits are never rejected for validation errors.** Building step by step passes through invalid states (a channel routed to a bus you have not created yet). Every edit returns the current `errors` as `{path, message, fix}`; `path` is a JSON Pointer. They are only rejected when malformed (a bad patch op, a non-object entity, a missing `id`). Each edit is saved to disk immediately and `undo` reverts one edit.
- **Upserts** are by `id`: the fields you pass are shallow-merged into the existing entity (a top-level `null` removes that key), or the entity is appended if the id is new. To change one nested value (say one note), use `project_patch`, e.g. `[{"op": "replace", "path": "/patterns/0/notes/critic/0/start", "value": "1:13"}]`. Ops: add, remove, replace, move, copy, test. The patch is atomic.
- `run_start` refuses to start while there are validation errors. It waits and reports progress by default. It returns the Master output, the cost and the take id. For long runs use `wait: false` and poll `run_status`. **When the user is watching in the studio, pass `pace: "project"`**: the run then plays no faster than the project's `clock.bpm` (a number sets another tempo), so the playhead sweeps and the user can follow it; slow agents still hold it. Without `pace` it runs as fast as the agents allow (right for headless work). `from` (ticks or `"bar:step"`) starts the arrangement at that position, as the studio's song position does. Budget is `min(budget, project budgets.runUsd, server --budget)`.
- `take_get` gives a summary: per voice the channel, pass, status, cost, whether it replayed from cache, and the start of its final text, plus the Master output. Add `frames: true` with `bus`, `channel`, `kind` or `pass` filters for the details (tool calls, error frames).

## Rules when you connect

1. **Inspect first.** `project_get` (`summary: true`) and `score_view` before editing a song you did not just create.
2. **Respect existing ids and naming.** Upsert by `id`; do not add near-duplicates or rename things the user made.
3. **Confirm with the user before destructive edits**: removing channels, patterns, buses or arrangements, or rewriting a song you did not create. `undo` reverts the latest edit.

## The studio is the host

When the user has `agentloops studio` open on the same project file, every tool call from `agentloops mcp` is relayed to it: one live project, **one undo stack shared by you, the user and any other client** (`undo` undoes the latest edit from anyone and returns `{undone: {source, tool, summary}}`; do not undo something the user just did unless asked), and runs the user starts with Play. Without a studio the server runs headless on the file. `studio_status` tells which: `{host: "studio" | "headless", studioUrl?, file, scope}`.

- The user sets each channel's volume and pan with the knobs in the channel rack, and with the faders and knobs of the Mixer's Channels tab, which also has reverb, delay, mute, solo and the master stage. These are the channel's `gain` and `mix`. Mute and solo act on a song that is playing: a muted channel's notes stop being run, and an unmuted one's run from its next note on.
- The user types a pattern's chords in the bar above the piano roll, and picks there what each channel plays from them. "Turn into notes" makes them ordinary notes.
- `studio_focus({panel?, channel?, pattern?, bus?, voice?})` shows the user something: it scrolls to and flashes a panel (`playlist`, `rack`, `pianoroll`, `mixer`, `tracer`, `monitor`; a closed window opens) and selects the entity. **After an edit the user should see, or when something failed, call it** ("look at the Critic in the Tracer"). It errors when no studio is open.
- `studio_view` returns what the user is looking at: `{panel, pattern, channel, voice, selection, windows}` (`windows`: the windows on screen; a tab behind another is not). Use it to resolve "this channel" or "that voice".
- A run started headless stays in the MCP process; the studio does not see it.
- Play in PAT mode repeats the pattern until the user presses Stop, like FL: each repeat is its own run and take (`repeat` in the event log), paced and with `cache: "prefer"`, so your edits land on the next repeat. A loop also ends at its spend cap (default 3 × `budgets.runUsd`, else $1, over all repeats) or after the repeat count the user set. SONG mode plays the arrangement once.

## Making music (the studio plays every voice)

The studio sonifies the song, so it can be actual music. A note is a sound, and an agent is an instrument.
- **Pitch:** a note's `key` is its **MIDI pitch**. In FL naming, 60 is C5 and 69 is A5 (440 Hz). An instrument channel needs only `{id, name, sound}`: leave out `keymap` and `generator`, and it plays any key from 0 to 127 and passes the note's `text` on. Give a channel a `keymap` only when it is an agent with its own instructions; then every key it plays must be a row in it.
- **Slides and scoops:** a note's `bend` moves its pitch. For a bass slide, end the note with a bend to the next note's pitch (`[[72,0],[96,5]]` rises 5 semitones in the last quarter of a beat) and start the next note at that pitch. For a riff scoop, start a few semitones under and rise in a step: `[[0,-2],[24,0]]`. A slur is one long note that bends near its end. Keep bends short (a step or two); a slow bend over a whole bar sounds like a siren.
- **Length:** a note rings for its `len` at `clock.bpm`, or longer while its agent is still running. 24 ticks is a 16th step, 96 a beat, and 384 a bar.
- **Chords:** stack notes at the same `start`. Raise the channel's `polyphony` (default 4) to at least the chord size.
- **Harmony:** give each section's pattern its `chords` and let the pad, bass and arp `follow` them (see Project JSON), so changing a chord changes every part. Write `notes` for the parts that need a hand-made line. With `chords` set, `score_view` ends each pattern with `CLASHES`: notes held a beat or longer, a semitone above a chord tone. Fix them or keep them on purpose; a suspended 4th over a 7th chord is listed too.
- **Instrument:** set the channel's `sound`, plus `gain` (0–1, default 1). A note's `pan` (-1 left … 1 right, default 0) places it in the stereo field, and the reverb stays centred. A channel's `mix.pan` is added to it. The default `auto` picks by generator: script is triangle, llm.agent is saw, harness is square.
  - The sounds, by kind. Read their entries in [sounds.md](sounds.md) before you use them.
    - **Synths:** `triangle`, `sine`, `square`, `saw`, `supersaw` (future-bass chords), `sub`, `chip`, `pulse12`, `pulse25`, `pulse50` (raw 8-bit pulse leads, 12.5%, 25% and 50% wide), `chippiano` (an 8-bit piano), `epiano`, `synorgan`, `eguitar`, `distguitar`, `ebass`, `guitar`, `pad`, `noise` (risers), `synchoir`, `reese`, `acid`, `wobble`, `808`, `brass`, `whistle`, `chop` (vocal chops that sing the note's `text`), `growl` (a kawaii growl bass).
    - **One-shots:** `pluck`, `bell`, `marimba`.
    - **Recorded:** `piano`, `sax`, `trumpet`, `trombone`, `strings`, `violin`, `pizz`, `harp`, `glock`, `timpani`, `upright`, `heavy`, `crunch`, `chug`, `clean`, `finger`, `slap`, `organ`, `flute`, `choir`, `ooh`, `accordion`, `shout`, `vibes`. A note's `vel` is its dynamics: below 0.4 is the soft layer, and the default 0.5 is normal loudness.
    - **Drum kits** (General MIDI keys): `drums`, `rock`, `edm`, `brushes` and `chipkit` (8-bit). 36 kick, 37 side stick, 38 snare, 39 clap, 42 closed hat, 46 open hat, 49 crash and 51 ride; the toms and the rest are in [sounds.md](sounds.md).
    - **Your own patch:** `synth` plays the channel's `synth` settings (oscillators, filter, envelope).
    - **Files:** `sample` plays audio files from the song's folder (see Sound effects below).
- **Instruments are free agents:** a `script` returning `ctx.note.text` costs nothing and replays from cache. Route instrument channels to buses with `sends: []`, so only what you mean to deliver (lyrics, a summary) reaches Master.
- **Patterns and clips:**
  - Write one pattern per section (intro, verse, chorus, drop, break, outro) at the length the section needs (`lengthSteps: 64` is 4 bars, `128` is 8), and place them as clips in the arrangement.
  - To layer, put clips on different `track`s at the same bar.
  - SONG plays the arrangement once; PAT loops the selected pattern.
- **Listening:** the user hears the run, so **always `run_start` with `pace: "project"`**. Unpaced, every note fires at once.
- **Words:** `chop` sings the syllables in its notes' `text`, and `shout` shouts its word. A "Lyricist" script with `inputs: [{bus: "vocal", window: "run", as: "vocal"}]` at the end of a section can join the last N syllables (`ctx.inputs.vocal.frames.slice(-n)`) into a lyric line for Master.
- **Export:** `audio_export` bounces the score to MP3 (or WAV) in the project folder, with the same instruments. It plays the score as written: mute and solo apply, but `when`/`pass` and loops are not evaluated. `stems: true` writes a WAV per channel instead.
- **Sound effects:** risers, impacts, downlifters, vinyl crackle, a rain bed, a recorded shout: put the files in the song's folder (say `sfx/`) and play them from a `sample` channel. One channel with several keys is an effects kit (`"samples": {"60": "sfx/riser.wav", "62": "sfx/impact.wav", "64": "sfx/downlifter.wav"}`, a note per effect).
  - **Making the files:** if `earshot` is installed (a separate, free, CPU-only tool; install with `uv tool install "earshot @ git+https://github.com/Leonxlnx/earshot"` or `pip install "earshot @ git+https://github.com/Leonxlnx/earshot"`; the PyPI package named `earshot` is a different project), describe the sound in words: `earshot make "a riser" -o sfx/riser.wav`, `earshot make "a deep cinematic impact" -o sfx/impact.wav`, `earshot make "a downlifter" -o sfx/downlifter.wav`, `earshot make "vinyl crackle" -o sfx/crackle.wav --dur 60` (a bed like crackle or rain loops seamlessly to `--dur`). Place by the first line it prints, e.g. `riser.wav: rise/breath (2.87 s, peak at 2.85 s, -14 LUFS, clean)`: the length and when it peaks. Read it every time: each take is a new recording-like render with its own length, and a recorded swell or hit lasts as long as it lasts, so `--dur` can give less than you asked. `also:` lists alternatives; `--sound rise/air` takes one. Its sounds are free to use. Any WAV, OGG, FLAC or MP3 the user gives you works too.
  - **Prefer WAV.** MP3 adds encoder padding at the start that shifts the timing by a few tens of milliseconds.
  - **Placement:** start a riser its `peak at` before the drop's downbeat, so the peak lands on it. Seconds to steps: seconds × bpm / 15 (2.85 s at 160 BPM is 30 steps, so the riser starts 30 steps before the drop). An impact lands on the drop's downbeat, and a downlifter right after it. Keep effects under the music with the channel's `gain` and `mix` (a `highpass` and some `reverb` sit them back).
- **Vocals:** put the singer's take (an OpenUtau render, a recording) in the song's folder and play it from a `sample` channel: one note on the bar where the WAV starts, in a pattern of its own placed once, with `len` covering the whole file (ticks = seconds × bpm / 60 × 96), so the studio finds it when playback starts mid-song. It then plays with the band in the studio, from any bar, mutes and solos live, and is in `audio_export`, stems and the loudness report. Don't mix the vocal in with ffmpeg afterwards.
- **Mixing** (a channel's `mix`, see Project JSON): balance with `gain` first. Then:
  - A `highpass` around 100–150 Hz on everything except the kick and the bass keeps the low end clear.
  - `pan` spreads the parts; keep the kick, the bass and the lead in the centre.
  - `reverb` places each part in the room: dry drums and bass, wet pads.
  - A little `delay` on a lead or a chop (the song's `mix.delay.time` 3, a dotted 8th) fills the gaps between phrases.
  - The master limiter only catches peaks, so a section is as loud as its parts: a drop without its bass comes out under the chorus. Check the sections in the `audio_export` result: the drop should usually be the loudest section; if it is not, check the stems' per-section LUFS for the missing part, and mix further in a DAW or with ffmpeg if needed.
  - Read `bands` per section (and `parts` and `buried` with `stems: true`) the way you would read a spectrum:
    - A channel in `buried` can't be heard: raise its `gain`, move its notes to another octave, or thin what covers it.
    - Two channels that each hold 35% or more of `sub` or `low` crowd each other, typically the bass and the kick: move one an octave, shorten the notes, or `duck` the bass by the kick. Sharing `mid` is normal.
    - A band 20 dB or more under the section's loudest band barely sounds, so its `parts` matter little.
    - Compare a section's `bands` with the others: a chorus with less `low` or `air` than the verse sounds smaller.

### Write the song before the arrangement

1. **Concept.** One or two sentences: who sings, what happens, how it should feel. Tempo, key and genre follow from it.
2. **Lyrics and melody.** If the song has a singer (an OpenUtau vocal or a person: see Vocals), write the lyrics and the vocal melody before any accompaniment. Keep the melody in the project as a guide channel (`flute` or `chop`, `mute: true` for the export), so `score_view` shows what the band must leave room for. With no singer, the lead melody plays that role.
3. **Story beats become arrangement events.** List the two to four moments the lyric turns on and give each one a sound or a silence: a cut to silence, a part dropping out, an instrument alone, a sound effect on the word, a chant. These moments are what people remember; a steady wall of parts is not.
4. **Arrange last**, around the melody, with the discipline below.
5. **Length:** 1:30–2:30 unless the user asks otherwise. A bar lasts 240 / bpm seconds, so 2:00 is 80 bars at 160 BPM and 40 bars at 80 BPM.

### Arrangement discipline

- **6–8 audible parts at most** at any moment (the drum kit counts as one), fewer in verses. Two parts with the same job (two pads, two basses) are one too many.
- **Leave the singer's register to the singer.** A voice like Kasane Teto sits around keys 62–69 (OpenUtau names them D4–A4; the FL naming here, D5–A5). While someone sings, at most one harmony instrument plays in that range. Voice chords below it (keys 48–60) or above it (72 and up), and fill the gaps between sung phrases instead of playing over them.
- **Leave space.** If every part plays every 16th, nothing stands out. Rests and sparse parts make the busy moments land.
- **Contrast between sections.** The chorus or drop is the fullest; a verse drops at least half the parts; somewhere a section drops almost everything.
- **The genre lists below are menus, not checklists.** Pick 4–6 sounds and two or three of the ideas for each song. Using everything makes every song dense and alike.
- **Vary the harmony.** Each genre lists several progressions. Choose by the lyric's mood, give the chorus or bridge a different one from the verse, and don't default to the first one listed.

### Genre menus

[genres.md](genres.md) has genre menus (progressions, rhythms and sounds) for about 30 genres: pop and mainstream, electronic, J-pop and J-rock, band and groove, acoustic and world, cinematic. Read the one for the song's genre, and pick from it.

### A worked example

`examples/kawaii-bass.alp.json` in the AgentLoops repo is a full song: 52 bars, 8 script channels and a lyric sheet; the user can open a copy from the studio Browser. A minimal one-bar drop:

```json
{
  "format": "agentloops/1", "name": "One bar of kawaii bass", "clock": { "bpm": 160 },
  "channels": [
    { "id": "drums", "name": "Drums", "sound": "drums", "output": "band" },
    { "id": "chords", "name": "Supersaw", "sound": "supersaw", "gain": 0.85, "polyphony": 8, "output": "band" },
    { "id": "bass", "name": "Sub", "sound": "sub", "output": "band" }
  ],
  "patterns": [{ "id": "drop", "name": "Drop", "lengthSteps": 16, "notes": {
    "drums": [{ "start": "1:01", "key": 36, "text": "kick" }, { "start": "1:11", "key": 36, "text": "kick" }, { "start": "1:09", "key": 38, "text": "snare" },
      { "start": "1:01", "key": 42, "text": "hat" }, { "start": "1:03", "key": 42, "text": "hat" }, { "start": "1:05", "key": 42, "text": "hat" }, { "start": "1:07", "key": 42, "text": "hat" },
      { "start": "1:09", "key": 42, "text": "hat" }, { "start": "1:11", "key": 42, "text": "hat" }, { "start": "1:13", "key": 42, "text": "hat" }, { "start": "1:15", "key": 42, "text": "hat" }],
    "chords": [{ "start": "1:01", "len": 72, "key": 57, "text": "Fmaj9" }, { "start": "1:01", "len": 72, "key": 60, "text": "Fmaj9" }, { "start": "1:01", "len": 72, "key": 64, "text": "Fmaj9" }, { "start": "1:01", "len": 72, "key": 67, "text": "Fmaj9" },
      { "start": "1:04", "len": 72, "key": 57, "text": "Fmaj9" }, { "start": "1:04", "len": 72, "key": 60, "text": "Fmaj9" }, { "start": "1:04", "len": 72, "key": 64, "text": "Fmaj9" }, { "start": "1:04", "len": 72, "key": 67, "text": "Fmaj9" },
      { "start": "1:07", "len": 144, "key": 57, "text": "Fmaj9" }, { "start": "1:07", "len": 144, "key": 60, "text": "Fmaj9" }, { "start": "1:07", "len": 144, "key": 64, "text": "Fmaj9" }, { "start": "1:07", "len": 144, "key": 67, "text": "Fmaj9" }],
    "bass": [{ "start": "1:01", "len": 72, "key": 41, "text": "F" }, { "start": "1:04", "len": 72, "key": 41, "text": "F" }, { "start": "1:07", "len": 144, "key": 41, "text": "F" }] } }],
  "arrangements": [{ "id": "main", "clips": [{ "ref": "drop", "start": "1:01" }] }],
  "mixer": { "buses": [{ "id": "band", "name": "Band", "sends": [] }] }
}
```

## The authoring loop

1. **Write.** For a new song, write the generator script, run it, and let the song load (see Tools). For a change to an existing song, prefer `channel_upsert`, `pattern_upsert` and `project_patch`, or change the script and rerun it if the song has one.
2. **Check.** `project_validate` until `errors` is empty (fix each one using its `fix` hint), and `score_view` to see the arrangement, where the notes are and which ones clash with the chords.
3. **Listen.** With the studio open, the user presses Space to play, and `studio_focus` shows them what you changed. `audio_export` bounces an MP3 or WAV, with or without a studio; read the loudness of each section it returns.
   The user leaves **markers** on the Playlist timeline as notes for you ("the vocal is too quiet here"). Read them in `score_view`'s `MARKERS` block (position and time) or in `project_get`. Act on each, then remove it with a `project_patch` or tell the user what you changed.
4. **Iterate** on what the user hears. An agent pipeline has its own loop (run, read the take, edit): see [pipelines.md](pipelines.md).

## Not supported yet

Say so rather than trying: clocked mode (only barrier mode; of `clock` only `bpm` is read), clip types other than `pattern`, automation, controllers, memory, Inbox/`human` voices, and the generators `human`, `replay`, `project`, `layer`, `remote.agent`. `onFail: "fallback"`, send mode `summary` (needs the not-yet-built Compressor), processors other than the four `fx.*` above, `tests` and `agentloops test`, `serve`, HTTP transport for this server, and the runtime MCP server for agents inside a run. MCP tool servers are stdio only. `script` code is sandboxed: no fs, network, `require` or `import`, and `setInterval` is not provided.
