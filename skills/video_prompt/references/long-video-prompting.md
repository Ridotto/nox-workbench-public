# Long-Video Prompting

This file covers only prompt writing for content that exceeds one Seedance generation window. It is not an editing manual or production pipeline.

## Core Rule

Do not write a 30-second or 60-second scene as one giant Seedance prompt.

For content beyond one generation window:

1. Split into prompt-sized segments.
2. Generate the first segment normally.
3. Use extension prompts for later segments when the previous generated video is available.
4. Carry a clear ending state / continuation anchor after every segment.

## Duration Rule

Single Seedance prompts usually work in the 4-15s range. If the requested content exceeds that:

- current prompt describes only the current segment
- each extension prompt describes only the newly generated seconds
- extension duration must match added duration

Example:

```text
Extend @Video1 by 5 seconds.
```

means the generation duration should be 5 seconds, not original total + 5.

## Segment Split Pattern

For 30 seconds:

```text
Segment 1: 0-15s, normal prompt, establishes identity, scene, style, conflict.
Segment 2: 15-30s, extend @Video1 by 15s, starts from Segment 1 ending state and advances only the next beat.
```

For 45 seconds:

```text
Segment 1: 0-15s
Segment 2: extend Segment 1 by 15s
Segment 3: extend Segment 2 by 15s
```

If a segment itself contains several beats, use time windows inside that segment.

Within a 15-second segment, use a five- or six-window rhythm when the scene needs precise pacing:

```text
[00:00-00:02] establish state
[00:02-00:05] action advances
[00:05-00:08] conflict blocks the action
[00:08-00:11] emotional turn or evidence reveal
[00:11-00:13] hold / silence / freeze reaction
[00:13-00:15] ending state and final sound cue
```

Each window should bind visible action, optional dialogue, and SFX together. Do not write a long visual paragraph followed by a separate audio paragraph.

## Segment Prompt Template

```text
风格：[global style + identity + location + negative constraints]
Duration: 15s

[00:00-00:03] Shot 1:
duration: 3s
画面：[establish state and pressure]
音效：[ambient]

[00:03-00:08] Shot 2:
duration: 5s
画面：[first action or confrontation]
对白：[original if any]
音效：[fx / bgm]

[00:08-00:12] Shot 3:
duration: 4s
画面：[turn / reveal / reaction]
音效：[silence or impact]

[00:12-00:15] Shot 4:
duration: 3s
画面：[ending state for next segment]
音效：[final cue]
```

## Extension Prompt Template

```text
风格：same live-action overseas short-drama style as @Video1; keep the same actor face, wardrobe, prop state, location layout, light direction, and sound bed.
Duration: 8s

[00:00-00:01.2] Shot 1:
duration: 1.2s
画面：Extend @Video1 by 8 seconds. Start from the last visible state: [who, where, posture, prop, gaze, camera angle]. Hold the same camera direction and ambient sound while the body motion continues naturally.
音效：ambient: [same bed]; fx: [carryover sound]

[00:01.2-00:06] Shot 2:
duration: 4.8s
画面：[new motion, one clear progression]
对白：[original if any]
音效：[new sound layer]

[00:06-00:08] Shot 3:
duration: 2s
画面：[new ending state for next continuation]
音效：final cue: [sound residue]
```

## The Bridge Beat

The first 0.8-1.5 seconds of an extension should often be a bridge. It should not immediately start a new scene.

Bridge describes:

- previous pose
- gaze direction
- body inertia
- camera direction
- prop position
- sound continuation
- light state

Example:

```text
[00:00-00:01.2] Bridge: she is still half-turned at the elevator threshold, right hand holding the torn contract, the same cold hallway hum continuing; the camera keeps tracking beside her without reversing direction.
```

## Continuation Anchor

Every segment should end with a continuation anchor:

- final frame composition
- character pose
- face direction
- hand / prop state
- camera angle
- scene state
- sound residue

Example:

```text
Ending state: she stands inside the elevator facing left, red dress unchanged, torn contract pieces still in her right hand, elevator doors half closed, his hand visible outside the doors, the elevator ding fading under low piano.
```

## Style / Character / Scene Lock Repetition

Long videos drift when locks are not repeated.

Repeat at the start of each segment:

```text
same actor face, same red dress, same silver necklace, same narrow office hallway, same cold fluorescent light, same low piano pulse
```

If a reference image is used:

```text
keep the lead woman's appearance exactly consistent with @Image1 across this extension
```

## What To Do With Role Cards / Storyboard Frames

Role cards, scene cards, and storyboard frames are upstream inputs. In this skill, convert them into prompt constraints:

- role card -> identity block
- scene card -> location / light / layout block
- prop card -> prop state block
- storyboard frame -> first frame / main frame / last frame role
- shot list -> timed `Shot` list

Do not write instructions to create those upstream assets.

## >15s Short Drama Pattern

For overseas short drama, a multi-segment scene should still keep each segment simple:

Segment 1:

- relationship and pressure
- first confrontation
- ending state that can continue

Segment 2:

- bridge from Segment 1
- reveal or emotional turn
- reaction hold

Segment 3 if needed:

- consequence
- exit / collapse / quiet domination
- final image

## Long Dialogue In Long Segments

Long dialogue is not solved by a long prompt.

Use:

- one key line per shot when possible
- reaction beat between lines
- body action during silence, not during every line
- SFX bed to carry tension

Do not:

- force a full monologue into one 5-second shot
- add new explanatory lines
- rewrite user dialogue

## When A Segment Should Stay Single-Shot

Keep one shot if:

- it is a repair bridge
- it needs a one-take reference
- the first/last frame must stay stable
- tension depends on no cut

In that case, still write internal time changes:

```text
No scene cuts throughout, one continuous shot. First 1s holds the last state, next 4s tracks her movement, final 2s lands on the new frame.
```

For locked continuity, the prompt can be stricter:

```text
one-shot locked medium frame, no cuts, no camera movement; 0-2s hold the first state, 2-6s perform one bridge action, 6-8s settle into the last state
```

## Long-Video Prompting Checklist

- Is the prompt only for the current segment?
- If extension, does duration equal added seconds?
- Does the first second bridge from prior state?
- Does it repeat identity, style, scene, prop, and sound locks?
- Does it include a new ending state?
- Did it avoid production advice and focus on prompt wording?
- Did it avoid after-the-fact editing instructions unless they change the prompt itself?
