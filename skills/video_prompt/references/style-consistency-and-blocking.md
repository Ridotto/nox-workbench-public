# Style, Consistency, And Blocking

This file covers the rules that keep generated video stable: character identity, wardrobe, props, scene, style, blocking, and shot jobs.

## Identity Block

For any shot with a recurring character, write enough identity to prevent drift:

- face shape / age impression
- hairstyle
- wardrobe silhouette and color
- key accessory
- posture or gesture
- emotional state
- voice or delivery cue if dialogue exists

Compact pattern:

```text
Keep the same lead woman from @Image1: oval face, dark shoulder-length hair, fitted red dress, silver necklace, controlled posture, no new hairstyle or outfit.
```

For multi-shot segments, repeat identity in `Style` and reinforce it in any shot where the character re-enters or changes angle.

## Continuity Block

Explicitly preserve:

- face
- hair
- wardrobe
- prop state
- location layout
- light direction
- palette
- emotional temperature
- camera direction when crossing shots
- sound bed if it bridges shots

Prompt pattern:

```text
Maintain continuity of the same actor face, red dress, torn contract pieces, elevator hallway layout, cold overhead light, and low piano pulse across every shot.
```

## Style Anchor

Style should be a production anchor, not a pile of labels.

Useful style anchor components:

- medium: live-action short drama
- format: 9:16 vertical frame
- texture: natural skin, stable hands, realistic fabric
- light: cold fluorescent, warm practical, low-saturation moonlight
- palette: muted blue-gray, warm amber contrast, low-saturation suspense
- camera texture: handheld intimacy, stabilized push-in, locked-off deadpan
- negative: no subtitles, no logo, no watermark, no cartoon, no sudden face drift

Avoid:

- three director names in one prompt
- stacking many unrelated genres
- `cinematic`, `epic`, `premium` with no visual implementation
- style labels that override the user's explicit style

Prefer parameterized visual anchors over subjective adjectives:

```text
low-saturation suspense palette, high ISO grain, warm white balance from practical lamps, controlled contrast, no sudden color tone change
```

This is stronger than:

```text
very cinematic and beautiful
```

When continuity matters, add material stability:

```text
same fabric texture, same wet hair strands, same skin tone, same metal reflection on the key, no sudden material or color shift
```

## Subject First, Style Later

Several sources agree the strongest prompt information should come early. Put subject and action before decorative style.

Bad:

```text
cinematic premium atmospheric emotional suspenseful scene with blue lighting, a woman...
```

Good:

```text
The lead woman in the red dress stands alone beside the elevator, torn contract in her right hand, breathing shallowly as the camera pushes in; cold blue office light and shallow depth of field create restrained suspense.
```

## Blocking Is Conflict Made Visible

Blocking is not just where people stand. It is what the character wants and what blocks them.

Ask:

- Who wants to move?
- Who or what blocks them?
- What do they touch?
- Where do they look?
- What part of the body reveals the decision?
- How does the position change by the end?

Prompt pattern:

```text
He blocks the doorway with one hand on the frame; she does not step back, instead shifts her weight forward and turns her shoulder past him, forcing him to drop his hand.
```

This is stronger than:

```text
They argue in the doorway.
```

For action-heavy beats, use a verb chain with time anchors:

```text
[00:02.0] she steps forward; [00:02.8] he raises one hand to block the doorway; [00:03.5] she turns her shoulder past his hand and pauses.
```

The time anchor should mark a visible body change, not every tiny movement.

For group or multi-character blocking, name spatial zones:

```text
she starts lower-left foreground, he remains center-right by the elevator, the assistant stays rear-left near the glass wall; no crowding or body overlap
```

Spatial zones prevent characters from swapping positions or collapsing into one another.

## Shot Jobs

Each shot should do at least one of these:

- change emotion
- advance action
- reveal character
- establish space
- raise pressure
- deliver reaction
- create continuity bridge

A shot that only looks pretty is usually weak.

Example:

```text
Shot job: reveal character. She keeps her voice calm while her fingers crush the paper edge, showing anger without shouting.
```

## Three Detail Anchors

Every strong shot should carry at least two or three detail anchors:

1. environmental pressure
2. micro-action
3. sound or visual motif

Example:

```text
environmental pressure: flickering hallway light
micro-action: thumb rubbing the torn paper corner
sound motif: elevator cable hum under the silence
```

Seedance prompts improve when these are embedded in the `Scene` and `SFX`, not listed as abstract analysis.

## Character Consistency

For character references:

```text
keep the character appearance exactly consistent with @Image1, including face shape, hairstyle, outfit silhouette, age impression, and posture
```

For multiple shots:

```text
the same woman remains in the same red dress and silver necklace across all shots; no extra characters, no wardrobe change, no face drift
```

For multi-angle material:

```text
use @Image1 and @Image2 as multi-angle identity references for the same character, not two separate characters
```

## Wardrobe and Prop State

Wardrobe is part of identity. Props are part of continuity.

Write:

- jacket open/closed
- sleeve rolled/unrolled
- necklace visible/hidden
- paper torn/folded/intact
- key in left hand/right hand
- phone screen lit/dark
- wet hair/dry hair

Bad:

```text
same character
```

Good:

```text
same lead woman, red dress still slightly wrinkled at the waist, silver necklace visible, torn contract pieces still in her right hand
```

## Scene Continuity

Scene consistency includes:

- layout
- door/window position
- furniture placement
- color temperature
- weather state
- background crowd density
- practical lights

Prompt pattern:

```text
keep the same narrow office hallway from @Image1, with the elevator doors on frame right, frosted glass wall on frame left, and cold fluorescent ceiling light unchanged
```

## Action Continuity

For continuing action, preserve:

- direction of movement
- speed
- body orientation
- gaze direction
- prop grip
- camera direction

Prompt pattern:

```text
continue her previous left-to-right movement; her right hand still grips the torn contract, her eyes stay fixed on the elevator button, and the camera tracks beside her without reversing direction
```

## Emotional Continuity

Emotion should not reset between shots.

Good:

```text
her anger remains controlled rather than explosive; the second shot keeps the same restrained tension, only her breathing becomes shallower
```

Bad:

```text
she is angry, then happy, then shocked
```

## Style Conflict Rules

Avoid style collisions:

- do not mix gritty handheld realism with glossy product ad unless requested
- do not mix live-action short drama with anime / game CG unless requested
- do not mix noir monochrome with warm comedy palette unless specified
- do not stack director names

If user supplies a style, follow it. If not, default to overseas live-action short drama.

## Blocking Checklist

- Does each character have a clear start position?
- Does each important character have a changed end position or changed state?
- Is the obstacle visible?
- Does body action show the decision?
- Does the camera move because the blocking changes?
- Are props and hands consistent?
- Is the final image useful for the next shot?
