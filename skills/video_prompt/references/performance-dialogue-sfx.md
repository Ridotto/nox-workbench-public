# Performance, Dialogue, And SFX

Seedance prompts get better when performance and sound are written as concrete, timed actions. This file converts emotion, dialogue, and audio into promptable video instructions.

## Emotion Must Be Visible

Do not rely on emotion labels alone.

Weak:

```text
She is sad and angry.
```

Strong:

```text
Her jaw tightens, she inhales but does not speak, and her thumb presses a crease into the torn contract before she looks up.
```

Promptable emotion signals:

- breath stops
- breath becomes shallow
- jaw tightens
- shoulder rises
- hand grips harder
- fingers tremble
- gaze drops
- eyes avoid contact
- weight shifts back
- voice breaks
- smile fails
- ears redden
- mouth opens then closes

## Micro-Performance Timing

Micro-performance can be sub-second, but visible reactions need enough time.

Useful lower bounds:

- blush / visible reddening: usually about `2.5s`
- crying onset: usually about `3s`
- shock / startle / frozen reaction: usually about `1.2s`
- hesitation before a line: `0.3-0.8s`
- breath catch before impact: `0.2-0.5s`
- held silence after reveal: `0.8-1.5s`
- natural pause around a key word: about `0.2-0.4s`

These are guidelines, not hard formulas. Use them to prevent impossible emotional compression.

## Dialogue Rules

`Dialogue` field:

- original text only
- no translation
- no summary
- no rewrite
- no added line

If the user explicitly requests visible speaking, write lip-sync as a scene constraint:

```text
画面：Her lips sync exactly to the original short line, with a 0.3s pause before the final word and no extra mouth movement after the line ends.
对白：Don't follow me.
```

If subtitles are explicitly requested, the subtitle text must match the dialogue exactly. Otherwise do not add subtitles.

Delivery belongs in `Scene`:

```text
画面：She says the line in a controlled whisper, eyes locked on the elevator display, one hand still trembling around the contract.
对白：Don't follow me.
```

## Dialogue Load

High-risk prompt:

```text
A character runs down the hall, fights two people, opens a safe, cries, and delivers a long monologue.
```

Better:

- Keep the original line.
- Let action pause while the line lands.
- Move long dialogue across several shots if it belongs to a segment.
- Use reaction shots to carry meaning instead of adding explanation.

Rule:

```text
One shot should usually carry at most one key spoken line or one short exchange.
```

## Multi-Speaker Stability

When more than one person speaks, reliability drops quickly if the shot also carries heavy movement.

Safer pattern:

- one short turn per shot when possible
- explicitly name the speaker in `Scene`
- keep framing locked or gently motivated
- let body reaction land before the next line

Example:

```text
画面：The man says the line first without stepping forward; the camera stays locked in a medium two-shot while the woman answers after a half-beat, eyes still on the elevator doors.
对白："I gave you a chance." / "You never trusted me."
```

If a multi-speaker exchange becomes unstable, split it across two shots instead of adding more verbal detail.

For non-Huobao freeform prompt surfaces that do not have a dedicated `Dialogue` field, quoted lines can improve voice and lip-sync reliability. In Huobao's `Style + Shot list` output, keep the original words in `Dialogue` and put speaker/action control in `Scene`.

## Playable Short-Drama Lines

When user gives dialogue, preserve it. When user input only describes dialogue and allows generation, short-drama lines should be:

- short
- playable by an actor
- tied to physical action
- emotionally specific
- not explanatory narration

Example pattern:

```text
画面：She holds the torn contract at chest height, voice low and steady.
对白：You should have read the last page.
```

## Voice Delivery Cues

Use in `Scene`, not as extra dialogue:

- whisper
- trembling
- controlled
- mocking
- breathless
- interrupted
- unfinished
- almost inaudible
- forced calm
- low and flat

Avoid:

- "dramatic voice"
- "emotional voice"
- "movie dialogue"

If voiceover is explicitly requested, keep it inside the same time window as the picture it belongs to. Do not write a separate voiceover paragraph after the visual prompt; that often causes sound-picture drift.

## Sound Layers

Use `SFX` as a structured sound control field:

```text
音效：ambient: cold hallway hum and distant traffic; fx: paper tear, heel click, elevator ding; bgm: restrained low piano pulse; silence: one held beat before she speaks.
```

Common layers:

- `ambient`: room tone, traffic, rain, wind, fluorescent hum
- `fx`: action sounds, cloth rustle, handle click, paper rip, footsteps
- `bgm`: low piano pulse, tense drone, no music, faint strings
- `silence`: held beat, sound drop, near-silence before impact
- `final cue`: elevator ding, door slam, phone vibration, breath release

For sound-heavy prompts, keep this order:

```text
音效：sound design: [ambient + close action sounds]; music: [BGM or no music]; voiceover: [only if requested and timed to the same window].
```

This order keeps audio as part of the prompt timeline instead of a detached post-production note.

## Sound As Timing

Use sound to lock rhythm:

```text
The elevator ding cuts exactly as she turns away.
```

```text
One held silence beat before the key drops onto the table.
```

```text
The rain bed continues across all shots, keeping the emotional pressure stable.
```

Sound should not be only "dramatic music."

For a 12-15s short-drama prompt, a one-second silence or hold around `[00:11-00:13]` can stabilize the emotional landing:

```text
[00:11-00:13] Shot 5:
duration: 2s
画面：Locked medium close-up; she does not answer, only lowers her eyes to the envelope.
音效：silence: 1s sound drop before the final door latch.
```

Use this only when the beat benefits from a visible pause.

## SFX-Only / No Dialogue

Use when:

- suspense works better without talking
- a repair shot needs continuity, not exposition
- the input contains no dialogue
- physical action and sound can carry the beat

SFX-only structure:

1. ambient pressure
2. small physical sound
3. silence beat
4. impact or final cue
5. near-silence or residue

Example:

```text
Shot 1:
duration: 7s
画面：Low-saturation hallway, locked-off medium shot; the woman slowly pulls a silver key from her coat pocket, her hand stopping halfway as a shadow crosses the frosted glass door. The camera holds still, letting her shoulders tense before she lowers the key out of sight.
音效：ambient: distant ventilation hum and rain tapping the window; fx: key ring barely clicks against her palm; silence: one held beat as the shadow passes; final cue: a soft door handle turn.
```

## No-Dialogue Tension Patterns

### Suspense

```text
ambient bed -> tiny body sound -> delayed movement -> silence -> reveal sound
```

### Disaster Aftermath

```text
low room tone -> dust fall -> breath cough -> far siren -> silence under the reaction
```

### Repair Bridge

```text
same ambient bed as previous shot -> cloth rustle continues -> hand contact sound -> final frame sound residue
```

## Action Overload

Action overload happens when one shot carries too many physical tasks.

Risk signs:

- run + turn + grab + speak + cry + unlock + explosion
- two emotional reversals in one shot
- long dialogue during complex movement
- new character, new prop, and new camera move at once

Fix:

- choose one payoff
- split into shots
- remove secondary action
- delay dialogue until the body action lands

## Empty Boosters

Avoid unless grounded by concrete instruction:

- cinematic
- epic
- stunning
- masterpiece
- ultra-realistic
- emotional
- beautiful
- dramatic
- premium
- 8K

If you use a quality word, attach it to actual craft:

```text
cinematic low-key lighting from the elevator spill, shallow depth of field, visible breath in cold air
```

## Effects Must Affect The World

If the prompt includes smoke, rain, fog, sparks, particles, blood, dust, magic residue, or glass fragments, write how it affects:

- light
- shadow
- lens texture
- air density
- sound bed
- character reaction
- where the effect starts
- how it travels
- what surface or body it touches
- how it dissipates or lands

Good:

```text
rain beads streak across the lens edge and the corridor light breaks into soft blue halos
```

Stronger:

```text
the sparks begin at the cut cable above frame left, scatter across the wet floor, flare against the elevator doors, then die into smoke as her shoulders recoil from the light
```

Bad:

```text
rainy cinematic atmosphere
```

## Performance Checklist

- Is emotion shown by body, breath, eyes, hands, or posture?
- Does dialogue stay original?
- Does delivery cue live in `Scene`?
- Does `SFX` contain concrete layers?
- Is silence used intentionally?
- Is there no action/dialogue overload?
- Are empty boosters replaced by specific craft?
