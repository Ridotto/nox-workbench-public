# Seedance Reference Syntax

Seedance prompt quality depends heavily on reference role clarity. The model should never have to infer what `@Image1`, `@Video1`, or `@Audio1` controls.

## Reference Assets Are Prompt Controls

Common source-backed roles:

| Asset | Controls |
|:---|:---|
| `@Image1` / `@图片1` | first frame, last frame, character appearance, scene, prop, style texture, key-object shape |
| `@Video1` / `@视频1` | camera movement, action choreography, rhythm, transition, effect, audio reference |
| `@Audio1` / `@音频1` | BGM, voice tone, sound texture, beat, silence rhythm |

Use the raw tag form already provided by the upstream chain. Do not convert `@图片1` into `@Image1` unless the input already uses English tags.

## Role List Pattern

When there are multiple references, write a compact role list before shot details or inside `Style`:

```text
References: @Image1 controls the office hallway scene and cold fluorescent light; @Image2 locks the lead woman's face, red dress, and hair; @Image3 locks the torn contract prop; @Video1 controls the slow push-in and pause rhythm; @Audio1 controls the low piano pulse.
```

Chinese raw tag version:

```text
References: @图片1 controls the scene background; @图片2 controls lead character appearance; @图片3 controls key prop state; @视频1 controls camera movement and action rhythm; @音频1 controls BGM texture.
```

## Good and Bad Reference Writing

Bad:

```text
Use @Image1 and @Image2 as references.
```

Good:

```text
@Image1 is the first frame and fixes the character's exact standing pose; @Image2 is the last frame and fixes the final hand position on the door handle; bridge the motion between them without changing wardrobe or hallway lighting.
```

Bad:

```text
Reference @Video1.
```

Good:

```text
Reference only @Video1's camera movement and walking rhythm; do not copy its character identity, clothing, or scene.
```

## Exact Label Matching

If the upstream chain uploads or names references explicitly, the prompt mention must match that label exactly.

Good:

```text
@图片1 controls the lead character appearance.
```

when the uploaded label is `图片1`.

Bad:

```text
@主角图 controls the lead character appearance.
```

when the uploaded label is actually `图片1`.

This matters most for:

- `@图片N`
- `@视频N`
- `@音频N`
- named uploaded references

Do not silently rename or normalize the label inside the final prompt.

## Role Vocabulary

Use these role labels when they match the input:

- first frame
- last frame
- character appearance
- face / hair / wardrobe anchor
- scene / background
- prop state
- action choreography
- camera movement
- shot rhythm
- transition / effect
- voice tone
- BGM
- ambient sound
- editing target

The label should be specific enough that another person can upload the materials in the same order and reproduce the prompt intent.

## Reference Priority

When no upstream mapping exists, use this order:

1. scene / background
2. lead character
3. secondary character
4. key prop
5. storyboard / main frame
6. action video
7. camera video
8. audio / BGM

LocalMiniDrama-style adjacent sources reinforce a common order: scene -> character -> prop -> storyboard. This is useful when the input has many images but no explicit map.

## Multi-Modal Fusion Patterns

### Character + Camera + Audio

```text
@Image1 locks the lead woman's appearance and red dress; @Video1 provides only the slow tracking camera movement and hesitation rhythm; @Audio1 provides a restrained piano pulse. In the shot, she pauses beside the elevator door, turns her face slightly toward the camera, and exhales before speaking.
```

### First Frame + Last Frame

```text
@Image1 is the exact first frame; @Image2 is the exact last frame. Start with her left hand already gripping the door handle, then bridge the motion as her shoulders relax and she steps into the doorway, ending with the same right-facing pose shown in @Image2.
```

### Scene + Character + Prop

```text
@Image1 controls the rain-soaked alley background; @Image2 locks the man's face, wet black coat, and tired posture; @Image3 locks the silver key prop. Keep all three consistent while the camera follows him from the alley mouth to the locked door.
```

### Action Video Without Character Copy

```text
Reference @Video1 for the wrist-grab motion timing only; keep the actors, wardrobe, location, lighting, and camera framing from the current storyboard.
```

## Images

Use images for:

- identity
- wardrobe
- scene
- prop state
- first/last frame
- visual texture

If an image is a character reference:

```text
keep the character appearance exactly consistent with @Image1, including face shape, hairstyle, outfit silhouette, and age impression
```

If an image is a scene reference:

```text
use @Image1 as the hallway layout and cold fluorescent lighting reference; keep the door positions and narrow corridor depth consistent
```

If an image is a prop reference:

```text
keep the torn contract prop consistent with @Image3, including the ragged paper edge and visible folded corner
```

## Videos

Use video references for:

- camera movement
- action timing
- physical choreography
- transition rhythm
- BGM or sound texture when audio is embedded

Never let a video reference accidentally overwrite character identity unless that is intended.

Useful phrases:

- `reference @Video1's camera movement only`
- `reference @Video1's action choreography only`
- `reference @Video1's shot rhythm, not its characters`
- `completely reference @Video1's camera movement and pause timing`
- `use the final frame of @Video1 as the extension start state`

## Audio

Use audio references for:

- BGM texture
- voice tone
- tempo
- impact timing
- silence pattern

Prompt phrase:

```text
@Audio1 controls the low piano pulse and silence before the impact; keep dialogue natural and do not turn the scene into a music video.
```

## First / Last Frame

When first and last frames exist, write the bridge directly:

```text
Start exactly from the first frame: [state]. End exactly at the last frame: [state]. The movement between them is [one clear transition]. Keep face, wardrobe, prop placement, light direction, and camera angle stable.
```

Do not treat first/last frames as decorative style references.

## Compliance and Neutral Naming

If a brand, celebrity, IP character, or blocked name is unnecessary for the actual video prompt, use neutral labels:

- `Figure 1`
- `Figure 2`
- `the lead woman`
- `the suited man`
- `the masked fighter`
- `the luxury handbag`

This is not a bypass tactic. It is a way to preserve visual function without making a name the point of the prompt.

## Reference Self-Check

Before output:

- Does every `@` tag have a job?
- Does every prompt mention exactly match the uploaded or upstream reference label?
- Does any reference accidentally control too much?
- Is action reference separated from camera reference when needed?
- Are first frame and last frame treated as hard states?
- Is character identity repeated when the prompt has multiple shots?
- Is scene identity repeated when the prompt crosses segments?
- Is audio reference mapped to BGM, voice, rhythm, or SFX?
