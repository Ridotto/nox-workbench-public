# Prompt Intent Routing

This file decides which Seedance prompt form to write. It does not decide the story concept. It only maps the current input into the prompt shape most likely to generate stable video.

## Rule 0: Name the Prompt Job

Before writing, classify the prompt job:

| Job | Use when | Output form |
|:---|:---|:---|
| Single beat | One storyboard, one emotional turn, one action payoff | One `Shot` or a compact 2-shot prompt |
| Multi-shot segment | Ordered storyboards or one segment with several beats | `Style` + timed `Shot` list |
| Image-driven video | One or more images control the frame, subject, or sequence | Reference-first prompt with image roles |
| Extension | Existing video must continue forward/backward | `Extend @VideoN by X seconds` style plus bridge |
| Repair | First/last frame or continuity pack must be bridged | Conservative bridge prompt |
| One-take | User asks continuous shot or refs imply no cuts | One continuous shot with no-cut terminator |
| SFX-only | Tension is sound-led and no dialogue is needed | `Dialogue` omitted, `SFX` expanded |

Do not write a general production plan unless the final prompt itself needs it.

## Single Beat Prompt

Use when:
- `storyboard_id` has one main action.
- The clip is 4-8 seconds.
- The payoff is a reveal, reaction, entrance, glance, door open, hand freeze, wrist grab, discovery, turn, or impact.

Write:
- One strong `Style` line.
- One `Shot 1` unless the input clearly needs a setup and payoff split.
- A concrete camera movement.
- One visible emotional or physical change.
- One sound layer if sound helps timing.

Prompt shape:

```text
风格：live-action overseas short drama, stable character identity, natural skin texture, realistic corridor light, no subtitles, no watermark.

Shot 1:
duration: 6s
画面：Medium close-up at eye level, the lead woman stands beside the half-open office door, fingers tightening on the torn contract; the camera slowly pushes in as she lifts her eyes from the paper to the man blocking the hallway, her breath stops for one beat before she steps past him.
对白：[original dialogue if any]
音效：ambient: distant office hum; fx: paper edge crinkle, a brief silence before her step.
```

## Multi-Shot Segment Prompt

Use when:
- `segment_id` contains ordered storyboards.
- The input carries several actions or reactions.
- The result should feel like a short scene rather than one beat.

Write:
- Optional `Duration`.
- Time windows when rhythm matters.
- Each shot gets one job.
- Segment ending includes a final visible state for possible continuation.

Useful time patterns:

| Total | Pattern | Use |
|:---|:---|:---|
| 8s | 0-2 / 2-5 / 5-8 | quick reveal or comedic turn |
| 10s | 0-3 / 3-7 / 7-10 | setup, pressure, payoff |
| 15s | 0-3 / 4-8 / 9-12 / 13-15 | short-drama arc, action, suspense |

Avoid:
- A single paragraph with all events.
- Adding a full story arc beyond the current segment.
- Using every storyboard detail if it overloads the shot.

## Image-Driven Prompt

Use when:
- One or more images are available.
- The frame, character, scene, key object, or final state is anchored by images.

Write:
- Reference role list first or early in `Style`.
- Identify the image's active role: first frame, last frame, character, scene, prop, storyboard frame, or visual texture.
- Describe what changes inside the image, not only that the image should animate.
- Choose the most dramatic motion in the image and amplify it.

Do not write:
- "make this image move" with no action.
- "use all images as reference" with no role mapping.
- A 15-second prompt if the image only supports a 4-6 second beat.

## Extension Prompt

Use when:
- Existing generated video must continue.
- Source says `将@视频1延长Xs` or `Extend @Video1 by X seconds`.
- The new generation duration should match the added duration.

Write:
- Extension command if the target platform supports it.
- Last visible state of the prior video.
- First 0.8-1.5 seconds as a bridge.
- New action after the bridge.
- New ending state for the next segment.

Prompt skeleton:

```text
Extend @Video1 by 8 seconds.
The extension starts from the last visible state: [who, where, posture, prop, light, sound].
[00:00-00:01.2] Bridge: [same pose / same motion inertia / same ambient sound].
[00:01.2-00:06] New action: [one clear progression].
[00:06-00:08] Ending state: [next continuation anchor].
```

## Repair Prompt

Use when:
- `custom_repair_shot_id` exists.
- There is a first frame and last frame mismatch.
- A missing middle motion must be generated.
- The user wants continuity fixed rather than story expanded.

Write:
- No new plot unless unavoidable.
- No new characters or props unless shown in references.
- Frame-to-frame continuity first.
- Scene, identity, clothing, prop, camera direction, light, and sound must all bridge.

Repair prompts should be shorter and more conservative than normal segment prompts.

## One-Take Prompt

Use when:
- The user asks one-take / oner / continuous tracking shot.
- Multiple image references define points along a path.
- A repair needs continuity with no cut.

Always include:

```text
No scene cuts throughout, one continuous shot.
```

Also describe:
- Start point.
- Movement path.
- Intermediate landmarks.
- End point.
- Camera speed change.
- What stays consistent.

## SFX-Only Prompt

Use when:
- The scene works better without dialogue.
- Tension is built by environment, breath, footstep, impact, silence, or hum.
- The user asks no dialogue or the input has no `dialogue`.

Write:
- Omit `Dialogue`.
- Expand `SFX` with ambient, fx, silence, final cue.
- Let sound define the emotional turn.

Do not invent dialogue to "make it dramatic."

## Routing Failures

Reject these internal mistakes:

- Treating `>15s` as a reason to write a single giant prompt.
- Treating image-driven prompt as a generic creative brief.
- Treating repair as a chance to write a better scene.
- Treating short drama as an excuse to add unrelated plot.
- Treating style labels as a substitute for subject, action, camera, and sound.
