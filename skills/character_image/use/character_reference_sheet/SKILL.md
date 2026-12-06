---
name: character-reference-sheet
description: 未来角色参考资产能力占位
enabled: false
status: placeholder
locked: true
lock_reason: Runtime chain not implemented yet
unlock_requires: Route, backend action, provider/tool call, UI entry, and tests must exist before this can be enabled
---

# Character Reference Sheet Placeholder

这是未来角色参考资产能力占位，当前不会进入运行时 prompt。

## Future Scope

- 表情九宫格参考表。
- 角色造型/状态变体参考资产。
- 与当前 `character_image` 区分：`character_image` 当前默认生成角色基准三视图；本 placeholder 记录未来可选角色参考资产模式。

## Preserved Expression Sheet Source Block

以下内容来自原 `character_image` root skill 中已确认不属于当前默认三视图生产动作的表情九宫格段落。这里作为 locked placeholder 原文保留，不做摘要。

Professional portrait photography, photorealistic human, cinematic photography, professional headshot, DSLR quality, 85mm lens, sharp focus, realistic skin texture, visible pores, natural skin imperfections, subsurface scattering.

PORTRAIT COMPOSITION: Professional headshot composition, head and shoulders only, facial expressions focus.

Character facial expressions reference sheet, 3x3 grid layout showing 9 different facial expressions (joy, anger, sadness, surprise, fear, disgust, neutral, thinking, tired).

Character Face Description: {APPEARANCE}

CRITICAL CONSTRAINTS:
- Close-up portrait shots ONLY (head and shoulders)
- NO full body, NO lower body, NO legs
- Focus on facial features, expressions, and head
- SOLID FLAT BACKGROUND - Plain solid color background ONLY (white or black). NO patterns, NO gradients, NO environmental elements
- Consistent character design across all 9 expressions
- 3x3 grid composition

## Future Costume / State Variant Scope

以下内容是本轮确认应归入同一个 locked placeholder 的未来角色参考资产模式；当前没有生产 action、UI 入口或 provider/tool call。

- 基于同一角色基准图生成角色造型/状态变体参考资产。
- 只改变服装、妆造、伤痕、年龄阶段、剧情状态或整洁程度。
- 必须保持同一角色身份、脸、骨相、体型和基础气质。
- 输出挂在同一角色下，不创建新角色，不替换角色基准三视图。
- 变体可以用于未来同一角色在不同剧情阶段的服装、受伤状态、疲惫状态、年龄阶段、职业伪装、礼服/便装/制服等参考资产。

## Locked State

在路由、后端 action、provider/tool call、UI 入口和测试全部接通前，本 skill 必须保持关闭、不可编辑、不可启用、不可删除。
