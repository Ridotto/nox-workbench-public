# Repair Continuity

Repair prompts solve continuity breaks. They do not improve the story, invent new plot, or add visual spectacle.

## Repair Priority

Repair priority order:

1. first frame / last frame state
2. character identity
3. wardrobe and prop continuity
4. action direction and body inertia
5. camera direction and framing
6. light and scene layout
7. sound continuation
8. only then any new action

If two priorities conflict, preserve frame continuity first.

## `first_last`

Use when first and last frames are hard boundaries.

Prompt skeleton:

```text
风格：live-action overseas short drama, same actor identity, same wardrobe, same location, stable face and hands, no subtitles, no watermark.

Shot 1:
duration: [Xs]
画面：Start exactly from the first frame: [first state]. Bridge the motion toward the last frame: [one continuous action]. End exactly at the last frame: [last state]. Keep camera direction, light, prop position, and actor identity stable throughout.
音效：ambient: [same room tone]; fx: [small continuity sound]; silence/final cue: [if needed].
```

## `all_in_one`

Use when a pack of references defines continuity rather than a strict first/last pair.

Prompt skeleton:

```text
风格：treat all references as one continuity pack; keep the same actor face, wardrobe, prop, location, light direction, and camera texture.

Shot 1:
duration: [Xs]
画面：Use the provided reference pack to maintain the same character and space. The missing motion is [single bridge action], beginning from [state] and ending at [state], without introducing new plot elements.
音效：[carry over existing sound bed if supplied]
```

## Bridge Beat

Repair prompts usually need a bridge beat before new action.

Bridge beat includes:

- same pose
- same hand position
- same prop
- same gaze direction
- same movement direction
- same light
- same ambient sound

Example:

```text
The first 1s holds her previous half-turned posture, contract still in her right hand, the camera still tracking left-to-right beside her; only her breath and dress hem move.
```

## What Not To Add

Do not add:

- new characters
- new props
- new story reveal
- new location
- new VFX
- new major camera style
- extra dialogue
- subtitle text
- logo/watermark

Unless the repair input explicitly asks for them.

## Repair Camera

Repair camera should be conservative:

- same angle if first/last frames imply it
- slow push or locked hold
- small pan only if needed to connect positions
- no sudden cut unless the repair is explicitly a cutaway
- no large orbit on faces
- no multi-axis movement unless source frames require it

Good:

```text
locked medium close-up, no camera cut, slight forward drift only
```

Risky:

```text
dramatic 360 orbit and crane rise as she turns
```

## Repair Sound

Sound helps hide discontinuity:

- continue the previous ambient bed
- keep footstep rhythm consistent
- match door handle click or cloth rustle
- use silence to bridge a missing beat
- keep final cue aligned with last frame

Example:

```text
音效：ambient: same elevator hum from the previous shot; fx: coat sleeve rub and contract paper rustle continue through the bridge; final cue: elevator ding lands as the last frame is reached.
```

## Repair Dialogue

Avoid adding dialogue in repair shots unless source dialogue already exists.

If dialogue exists:

- preserve it exactly
- do not add new explanatory lines
- let micro-action and sound bridge around it

## Repair Examples

### Doorway Bridge

```text
Shot 1:
duration: 5s
画面：Start from the first frame with her right hand already touching the brass door handle, shoulders angled away from the man behind her. The camera remains in the same medium close-up and drifts forward only slightly as her fingers press down, the door opens a few inches, and her body turns into the exact side-facing posture shown in the last frame. Keep the same red dress, same wet hair strands, same hallway light, and same contract pieces in her left hand.
音效：ambient: low hallway hum and rain outside; fx: soft handle click, fabric rub; silence: half-second held breath before the door opens.
```

### Prop State Bridge

```text
Shot 1:
duration: 4s
画面：Start with the torn contract still intact enough to show the signature line; her thumb pushes harder until the paper tears along the fold, ending with two pieces held exactly like the last frame. Locked close-up on hands, no large camera movement, stable skin texture and paper edges.
音效：fx: paper fibers tearing slowly; ambient: muted office air; final cue: a small paper snap.
```

## Repair Checklist

- Did the prompt start from the known first state?
- Did it end at the known last state?
- Are identity, wardrobe, prop, light, scene, camera, and sound preserved?
- Is new action minimal?
- Is camera conservative?
- Is dialogue unchanged or omitted?
- Is the repair solving one break rather than rewriting the scene?
