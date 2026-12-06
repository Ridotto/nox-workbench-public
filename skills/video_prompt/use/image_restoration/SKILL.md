---
name: image-restoration
description: 未来图像修复和 upscale 能力占位
enabled: false
status: placeholder
locked: true
lock_reason: Runtime chain not implemented yet
unlock_requires: Route, backend action, provider/tool call, UI entry, and tests must exist before this can be enabled
---

# Image Restoration Placeholder

这是未来图像修复和 upscale 能力占位，当前不会进入运行时 prompt。

## Future Scope

- 修复已有图片。
- upscale 或增强已有图片。
- 与当前 `video_prompt` 区分：`video_prompt` 只生成视频提示词，不输出修复后的图片。

## Preserved Source Block

以下内容来自原 `video_prompt` root skill 中已确认未接入当前运行链路的图像修复/upscale 段落。这里作为 locked placeholder 原文保留，不做摘要。

CRITICAL IMAGE RESTORATION TASK:
1. Input is a low-resolution crop. Your goal is to UPSCALE and RESTORE it to 4K quality.
2. STRICTLY PRESERVE the original composition, character pose, camera angle, and object placement.
3. DO NOT reframe, DO NOT zoom out, DO NOT change the perspective.
4. Fix blurriness and noise. Add skin texture and realistic details matching the description: "${prompt}".
5. Ensure the style matches: "${upstreamContextStyle || 'Cinematic, High Fidelity'}".
6. Output a single, high-quality image that looks exactly like the input but sharper.

NEGATIVE CONSTRAINTS:
- DO NOT add new people, characters, or subjects.
- The number of people MUST remain exactly the same as the input.
- DO NOT hallucinate extra limbs, faces, or background figures.

STRUCTURAL INTEGRITY:
- Treat the input image as the absolute ground truth for composition.
- Only enhance existing pixels, do not invent new geometry.

## Locked State

在路由、后端 action、provider/tool call、UI 入口和测试全部接通前，本 skill 必须保持关闭、不可编辑、不可启用、不可删除。
