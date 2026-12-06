# Camera Motion Codec

Seedance reacts better to concrete camera language than vague mood tags. The goal is not to memorize a fixed taxonomy. The goal is to give each shot a camera behavior the model can execute.

## Default Camera Rule

Most shots should include camera movement. Static shots are valid, but they need a reason:

- held tension
- repair continuity
- first/last frame bridge
- face stability
- prop reveal
- deadpan comedy hold

Default live-action short-drama baseline:

```text
medium close-up, eye level, 3/4 angle, 50mm lens, shallow depth of field, gentle slow push-in
```

Use this when the input gives no stronger camera instruction.

## Camera Movement Functions

| Movement | Best for | Prompt phrase |
|:---|:---|:---|
| slow push-in | pressure, secret, confession, realization | `camera slowly pushes in toward her face` |
| tracking / follow | continuity, walking, pursuit, hallway movement | `camera tracks beside him at shoulder height` |
| handheld follow | panic, intimacy, instability | `tight handheld follow, slight natural shake` |
| pull-back | release, aftermath, emotional distance | `camera slowly pulls back to reveal the empty room` |
| pan | reveal, attention shift, prop discovery | `camera pans right from her hand to the torn contract` |
| tilt | vertical reveal, power, object-to-face | `camera tilts up from the dropped ring to her frozen face` |
| orbit | spatial reveal, romance tension, power circling | `slow half-orbit around both characters` |
| crane / rise | scale, discovery, final expansion | `camera rises slightly as the crowd falls silent` |
| locked-off hold | deadpan, shock, repair stability | `locked-off medium shot, no camera drift` |
| whip pan | sudden reveal, comedy reversal, danger | `quick whip pan to the elevator doors` |
| crash zoom | shock, comic impact, discovery | `sharp crash zoom into the key in his hand` |

## Double-Axis Limit

Keep each shot to at most two major camera axes:

- distance change: push in / pull back
- horizontal angle change: pan / orbit / side move
- height change: tilt / crane / rise / descend

Good:

```text
slow push-in with a slight right pan
```

Good:

```text
handheld tracking follow with a small height drift
```

High risk:

```text
push-in + full orbit + crane rise
```

High risk:

```text
close-up + wraparound rotation + vertical dive
```

## Close-Up Face Stability

Close-ups are fragile. Extreme face close-ups should not combine with large camera rotation.

High-risk cases:

- extreme close-up on eyes
- tight face close-up
- very close two-person stare
- face fills most of the frame

Avoid:

- full orbit around face
- rear wraparound from close distance
- large crane move while face fills frame
- fast spin beside the face

Safer alternatives:

- slow push-in
- slight lateral drift
- held close-up
- medium close-up before orbit
- orbit from wider shot, then cut to close-up

## Reference Video Camera

If a reference video controls camera movement, make that explicit:

```text
Reference @Video1's camera movement only; keep the current characters, wardrobe, and scene from the storyboard.
```

When both action and camera reference exist:

```text
Reference @Video1's action choreography and @Video2's camera movement; do not copy either video's character identity.
```

If the reference video includes audio:

```text
Reference @Video1's camera rhythm and embedded sound texture, but keep dialogue from the current shot.
```

## One-Take Camera

For one-take shots, describe the path like a route:

```text
one continuous tracking shot starts at the hallway entrance, follows behind the lead woman as she crosses the office floor, passes the glass conference room, turns with her at the elevator corner, and ends in a held medium shot as the elevator doors close
```

Always add:

```text
No scene cuts throughout, one continuous shot.
```

Without this, Seedance may invent cuts even if the rest of the prompt says continuous.

If the user wants a locked one-shot, say it directly:

```text
one-shot locked medium frame, no cuts, no camera movement, hold the same composition for the full 8 seconds
```

Use this for repair stability, tabletop/key-object stillness, deadpan reaction, or when first/last frame control is more important than camera energy.

If a transition is needed, name it. Otherwise default to no transition:

```text
transition: slow pan right into the hallway, not a cut
```

Unspecified "dynamic transition" often creates unwanted scene changes.

## Time-Window Camera Reassertion

If the camera move continues across several time windows, reassert it:

```text
[00:00-00:03] the camera begins a slow push-in...
[00:03-00:07] the same slow push-in continues, not cutting away...
[00:07-00:10] the push-in finishes in a tight reaction close-up...
```

Do not mention the camera once and expect it to persist automatically.

## Camera and Emotion

Use camera movement to support emotion:

| Emotion / Beat | Useful camera |
|:---|:---|
| withheld confession | slow push-in, shared-frame close tension |
| humiliation | held medium shot, slow push toward face |
| panic | handheld follow, fast lateral tracking |
| suspicion | low-speed pan to object clue |
| quiet retaliation | stable medium close-up, minimal movement |
| comedy embarrassment | locked medium hold, reaction delay |
| suspense pressure | slow follow, narrow light, constrained motion |
| reveal | object close-up then tilt/pan to reaction |

## Lens and Framing Anchors

Use lens cues when they help:

- `50mm` for natural human perspective.
- `85mm portrait lens` for close emotional isolation.
- `wide lens` only when environment or movement matters.
- `shallow depth of field` for emotional isolation.
- `deep depth of field` for wide reveals and spatial clarity.
- `over-the-shoulder` for confrontation.
- `POV` only when the camera should feel like a character's eyes.

Do not stack many lens terms. Pick the one that explains the shot.

## Blocking-Aware Camera

Camera should respond to character blocking:

```text
The man blocks the doorway in the foreground; the camera holds behind his shoulder, then slides left just enough to reveal her hand tightening around the contract.
```

This is stronger than:

```text
dramatic camera movement in the office
```

## Camera Anti-Slop

Avoid:

- `dynamic camera` with no movement named
- `cinematic movement` with no direction
- `beautiful shot` with no subject/action/camera relation
- `fast cuts` inside a repair shot
- `orbit` in tight face close-up
- `360 rotation` as a default drama move

## Camera Checklist

- Does each shot name the movement or explicitly say static?
- Is static framing justified?
- Is each movement tied to action, reveal, pressure, or reaction?
- Are there no more than two major camera axes?
- Are close-up faces protected from unstable orbit?
- Does one-take include the no-cut terminator?
- Does reference video control only what it is meant to control?
