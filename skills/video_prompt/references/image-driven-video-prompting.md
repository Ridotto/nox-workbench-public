# Image-Driven Video Prompting

Image-driven Seedance prompting is not "animate the image." It is assigning images to prompt roles and describing the motion that should happen from or through those images.

## Prompt Only The Delta

If the image already provides:

- character identity
- key-object shape
- wardrobe
- background layout
- composition
- color palette

do not re-describe all of that at full length.

Add only:

- the motion that begins from the still state
- the camera move
- the light or atmosphere change
- the sound cue
- the continuity / preservation constraint

Delta-first pattern:

```text
@Image1 already fixes the woman's appearance, hallway layout, and first-frame pose. Keep all of that stable; only add a slow push-in, one breath catch, her right hand tightening on the torn contract, and the elevator light warming slightly as the door opens.
```

This keeps image-driven prompts shorter, more stable, and less likely to drift.

## Image Roles

Images can act as:

- first frame
- last frame
- character reference
- scene / background
- prop reference
- storyboard / main frame
- style / texture reference
- midpoint reference in a one-take path

Write the role explicitly.

Bad:

```text
Use these images as reference.
```

Good:

```text
@Image1 is the exact first frame, @Image2 locks the lead woman's appearance, @Image3 is the final hallway frame. Start from @Image1, keep her face and red dress from @Image2, and end at @Image3 without changing the corridor layout.
```

## Find The Active Motion

For a still image, ask what can move:

- body: turn, breathe, step, reach, recoil
- face: eyes shift, jaw tightens, breath stops, smile fails
- fabric: sleeve moves, dress hem flicks, coat drips
- prop: paper tears, phone vibrates, key drops
- environment: rain, light flicker, dust, elevator door, curtain
- camera: push-in, pull-back, pan to reveal, follow from first frame

Do not animate every possible detail. Choose the motion that creates the strongest prompt.

## Duration From Image Content

Do not default every image-driven prompt to 15 seconds.

Use:

- 4-6s for one reaction or one object motion
- 6-8s for a person moving through a small action
- 8-12s for one-take path through several image landmarks
- 13-15s only if the image sequence or action complexity supports it

## First Frame Prompt

When an image is the first frame:

```text
Start exactly from @Image1 as the first frame: [state]. The first 0.8s keeps the same composition while [small motion] begins, then [main action].
```

Use small motion first:

- breath
- blink
- cloth movement
- hand twitch
- light flicker
- camera slow push

This prevents abrupt jumps from a fixed image.

## Last Frame Prompt

When an image is the last frame:

```text
End exactly on @Image2 as the last frame: [pose, prop, gaze, light]. The final 1s slows into that state without camera shake or identity change.
```

Do not make the last frame only a style guide. It is the target state.

## Image Sequence / One-Take Prompt

When several images define a route:

```text
@Image1 is the starting hallway frame, @Image2 is the corner landmark, @Image3 is the final elevator frame. One continuous tracking shot starts from @Image1, follows the woman across the hallway, passes the corner layout from @Image2, and ends at @Image3. No scene cuts throughout, one continuous shot.
```

Rules:

- Name every image's role.
- Use the images as landmarks, not random mood boards.
- Add no-cut terminator if continuous.
- Keep character identity consistent across landmarks.

## Character Image Prompting

When an image locks character:

```text
keep the character appearance exactly consistent with @Image1, including face shape, hairstyle, outfit silhouette, age impression, posture, and emotional temperature
```

If multiple images show the same character:

```text
@Image1 and @Image2 are the same lead woman from different angles, not different characters.
```

If the image already locks the face and wardrobe, avoid rewriting a second full identity paragraph unless the shot changes angle or continuity risk rises.

## Scene Image Prompting

When an image locks scene:

```text
use @Image1 as the exact corridor layout and lighting reference; keep the elevator doors on frame right, glass wall on frame left, and cold blue overhead light stable
```

Scene image prompts should preserve layout. Do not merely say "same vibe."

## Prop Image Prompting

When an image locks prop:

```text
keep @Image3's torn contract prop consistent, including ragged edge, visible fold line, and white paper fragments
```

Prop state should update only when the shot action changes it.

## Key-Object I2V Prompting

For a key object or hero prop, preserve identity early:

- logo / label
- silhouette
- material
- color
- cap / nozzle / hardware details

Then animate around the object:

- light sweep
- condensation
- droplets
- turntable or slide
- surface reflection
- environment particles

Good:

```text
@Image1 locks the bottle shape, label typography, cap color, and glass tint. Keep the object identical; only add a slow lateral slide, cold condensation forming on the glass, a narrow highlight sweep across the shoulder of the bottle, and a low icy hum in the sound bed.
```

Bad:

```text
Use @Image1 as reference and make the bottle transform in a premium cinematic way.
```

## Image-Driven Camera

Camera should respect the image's composition:

- from a close-up image: use slow push-in or tiny drift, avoid large orbit
- from a wide scene image: use tracking, pan, or push into subject
- from a prop image: use object close-up, then reaction
- from first/last frames: use constrained bridge motion

Example:

```text
Start from @Image1's tight hand close-up; use only a slight push-in and shallow focus as her thumb presses the paper edge harder, avoiding any large camera rotation.
```

## Image-Driven SFX

Still images often need sound to feel alive:

- room tone
- fabric rustle
- object click
- distant crowd
- rain bed
- elevator hum
- breath catch

Example:

```text
音效：ambient: cold elevator hum; fx: contract paper creases under her thumb; silence: one beat before the door opens.
```

## Image-Driven Checklist

- Is every image role named?
- If the image already carries identity and composition, did the prompt describe only the delta?
- Is the motion chosen from visible image potential?
- Is duration proportional to image content?
- If first frame exists, does motion start gently?
- If last frame exists, does the final second settle into it?
- Are character, scene, and prop images separated?
- Is camera movement safe for the image composition?
