# Shot Structure

This file defines how to structure Seedance prompts so the model receives clear time, action, camera, sound, and payoff instructions.

## Base Formula

Strong Seedance prompts usually contain:

```text
reference roles + subject/character setup + scene/environment + action/motion + camera movement + timing breakdown + sound design + style/mood + negative constraints
```

For Huobao output, express that formula through `Style + Shot list`.

## Style Line

`风格：` should stabilize the whole clip. It should not become a pile of empty tags.

Good `风格：` line includes:

- production form: live-action overseas short drama
- visual realism: natural skin texture, stable face, stable hands
- lighting / palette: cold corridor fluorescent, warm kitchen practicals, low-saturation suspense
- camera texture: handheld intimacy, stabilized push-in, shallow DoF
- continuity: same actor, wardrobe, location, prop state
- negative constraints: no subtitles, no logo, no watermark, no extra limbs, no sudden face drift

Example:

```text
风格：live-action overseas short drama, 9:16 vertical frame, cold blue office light mixed with warm elevator spill, stable lead actress face and red dress, shallow depth of field, no subtitles, no logo, no watermark, no extra characters.
```

## Shot Fields

Each shot should answer:

- Who is visible?
- Where are they?
- What is the current physical state?
- What changes inside the shot?
- How does the camera move?
- What sound or silence locks the beat?
- What is the shot's ending state?

Template:

```text
Shot N:
duration: [Xs]
画面：[subject + state + action + blocking + camera + within-shot change + ending state]
对白：[original dialogue, if any]
音效：[ambient / fx / bgm / silence / final cue]
```

## Time Windows

Use time windows when:

- total duration is 10s or more
- several beats happen in one prompt
- dialogue timing matters
- emotion changes gradually
- extension or repair needs precise bridge timing

Patterns:

```text
[00:00-00:03] Shot 1:
[00:03-00:07] Shot 2:
[00:07-00:10] Shot 3:
```

15-second short-drama pattern:

```text
[00:00-00:03] establish relationship / pressure
[00:03-00:08] physical conflict, pause, or withheld line
[00:08-00:12] emotional turn, reveal, hesitation, evidence
[00:12-00:15] exit, reaction, impact, or held ending
```

Higher-control 15-second pattern:

```text
[00:00-00:02] establish state: subject, place, obstacle, sound bed
[00:02-00:05] advance action: body movement + first pressure cue
[00:05-00:08] conflict: touch, block, refusal, withheld line, or object reveal
[00:08-00:11] turn: emotional change or evidence lands
[00:11-00:13] hold: one-second silence / freeze / reaction hold
[00:13-00:15] close: final pose, prop state, camera angle, final cue
```

Use this when the source beat needs sharper rhythm than a four-shot arc. Each row should carry the action + dialogue + SFX relationship in the same time window; do not put all sound or all dialogue at the end.

State labels help when the clip has a visible transformation:

```text
[00:00-00:02] STATE: controlled tension, target state: pressure rises.
[00:08-00:11] STATE: evidence revealed, target state: she becomes still rather than louder.
```

State labels must remain prompt controls, not story analysis.

## Each Shot Needs One Primary Job

A shot may do more than one thing, but one job should dominate:

- establish space
- advance action
- reveal character
- raise pressure
- land reaction
- bridge continuity
- resolve the beat

Bad shot:

```text
She runs, cries, turns around, opens the drawer, finds the ring, argues with him, sees an explosion outside, and realizes the truth.
```

Better:

```text
She freezes with one hand on the drawer pull; the camera pushes in as she notices the ring inside, her breathing stops, and the hallway argument falls into muffled silence.
```

## Information Density

For a 4-6 second shot:

- one major action
- one emotional change
- one camera move
- one sound cue

For an 8-10 second shot:

- one setup beat
- one action beat
- one reaction beat

For a 15-second prompt:

- 3-4 time windows is usually enough
- do not exceed 5 major beats unless the user explicitly needs fast montage
- if using 5-6 short windows, make each one a clear action / reaction / sound step, not another decorative description

## Segment Construction

When converting linked storyboards into a segment:

1. Preserve storyboard order.
2. Convert each storyboard into one shot unless two adjacent storyboards are tiny reaction beats.
3. Keep dialogue in its original shot if possible.
4. Use a shared `风格：` line to stabilize identity and look.
5. End with a continuation anchor if the segment can continue.

Segment skeleton:

```text
风格：[global visual lock, identity lock, location, palette, continuity constraints]
Duration: 15s

[00:00-00:03] Shot 1:
duration: 3s
画面：[establishing beat]
音效：[ambient]

[00:03-00:08] Shot 2:
duration: 5s
画面：[pressure or confrontation]
对白：[original]
音效：[fx / bgm]

[00:08-00:12] Shot 3:
duration: 4s
画面：[turn or reveal]
音效：[silence or impact]

[00:12-00:15] Shot 4:
duration: 3s
画面：[ending state for continuation]
音效：[final cue]
```

## Anti-Mush Guard For Multi-Shot Sequences

When Seedance tends to smear several beats into one vague moving shot, add a compact guard block before the shot list:

```text
Important direction: this is a clearly edited multi-shot sequence with visible cuts between shots. Do not generate a single continuous take. Each shot must have its own framing and angle while preserving the same character identity, wardrobe, location, and tone.
```

Use it when:

- three or more beats must stay distinct
- a prior attempt collapsed into one take
- identity or camera drift happens across the sequence
- the clip mixes inserts, reactions, and wider action beats

Do not use this block for true one-take prompts.

## Dialogue Placement

Dialogue belongs in `Dialogue`, not in `Scene`.

If delivery matters, write delivery inside `Scene`:

```text
画面：She whispers without turning around, jaw tight and eyes fixed on the elevator display.
对白：Don't follow me.
```

Do not paraphrase or translate user-provided dialogue.

## SFX Placement

SFX should not be a generic mood note. It should lock timing.

Useful structures:

```text
音效：ambient: fluorescent hallway hum, distant elevator motor; fx: paper tearing, heel click; silence: one held beat before the door opens.
```

```text
音效：bgm: restrained low piano pulse; fx: rain tapping glass, breath catch; final cue: elevator ding cuts through the silence.
```

For 2-3 second windows, include at least one useful sound cue when sound matters:

```text
[00:05-00:08] 画面：Her hand stops on the envelope before she pulls it back.
音效：fx: paper scrape stops abruptly; silence: half-beat after the motion stops.
```

The sound cue should be bound to a visible verb, not floating as a generic mood layer.

## Camera in Shot Structure

Camera language should be near the action it controls:

Bad:

```text
cinematic office confrontation, dramatic camera
```

Good:

```text
The camera begins in a held medium shot behind the man's shoulder, then slowly pushes past him toward her face as she tears the contract.
```

## Ending State

For segments, extension, and repair, the ending state matters.

Write:

- final pose
- hand/prop position
- gaze direction
- camera angle
- sound residue
- light state

Example:

```text
Ending state: she stands half-turned at the elevator threshold, torn contract pieces falling beside her right heel, his hand still frozen midair, the elevator ding fading into a low room tone.
```

## Negative Constraints

Add only constraints that matter:

- no subtitles
- no logo
- no watermark
- no extra characters
- no sudden face changes
- no extra limbs
- no abrupt camera cut
- no cartoon style unless requested
- no over-stylized VFX

Do not turn negative constraints into a wall of generic prohibitions.

## Shot Structure Checklist

- Does the `Style` line stabilize the whole clip?
- Does each shot have one primary job?
- Are time windows used when timing matters?
- Is camera language tied to action?
- Is sound tied to beat timing?
- Is the ending state useful for continuity?
- Is every dialogue line original?
- Is the prompt dense enough to direct but not dense enough to overload?
