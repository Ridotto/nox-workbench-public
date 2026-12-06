# Selected Prompt Examples

本文件只放现有资料里的高价值 Seedance prompt 原文或高保真摘录，用来学习写法、密度、素材绑定、时间窗、对白、音效、延长和一致性。不要把这些例子当成要复用的剧情创意；最终输出必须匹配用户自己的输入和素材。

Huobao 运行时以 `SKILL.md` 的当前中文字段为准：`参考：`、`全局要求：`、`画面（可带时间窗）：`、`台词N：`、`旁白/画外音/内心独白N：`、`音效：`、必要时长。下面的 `Source excerpt` 保留来源写法；如需转成 Huobao prompt，只做字段级机械改写，不新增剧情、台词、角色或镜头内容。

## Source Map

| Source | What it contributes |
|:---|:---|
| `rich5000/seedance-prompt-guide` | 中文核心公式、`@` 素材职责、动作/镜头/音效结构 |
| `songguoxs/seedance-prompt-skill` | donor only：中文 raw tag phrasing 与时间窗写法参考，不作为 root primary example |
| `dexhunter/seedance2-skill` | 真人短剧 15 秒模板、对白和音效分层、避坑清单 |
| `MapleShaw/seedance2.0-prompt-skill` | 中文实战例、急诊室对白、便利店/海岸/一镜到底等非办公室语境 |
| `EvoLinkAI/awesome-seedance-2-guide` | 中文 use-case 原例：一致性、空间拼接、视频延长 |
| `Emily2040/seedance-2.0` | 中文案例库与结构 donor，不作为本轮真人出海短剧主例来源 |

## Example 1: 中文核心公式和素材职责

source_path: `snapshots/rich5000-seedance-prompt-guide/SKILL.md:38-69`

Teaches:

- 中文 prompt body
- `@` 引用必须写职责
- 素材角色 + 动作剧情 + 镜头语言 + 氛围音效

Source excerpt:

```text
素材角色指定 + 动作/剧情描述 + 镜头语言 + 氛围/音效指令

用 @ 符号明确每个素材在画面中的角色。关键原则：每个素材必须有明确的身份和用途。

参考@图1的男人形象，他在@图2的走廊中，完全参考@视频1的所有运镜效果
服装参考@图片1@图片2的样式，手中提着@图片3的包，视频节奏参考@视频
```

Teaching notes:

- 这条不是完整分镜，而是所有 prompt 的最小骨架。
- 最终写入 Huobao 时，把 `@图1/@图片1/@视频1` 原样保留，并明确每个素材控制什么。

## Example 2: raw tag 精确匹配上传标签

source_path: `snapshots/zhaihao118-seedance2-chrome-extensions/docs/skill-task-submit.md:30-55,152-152`

Teaches:

- `@图片N` raw tag 必须与上传标签完全一致
- 多图时引用顺序必须和上传标签顺序一致

Source excerpt:

```text
"prompt": "一个穿着红色连衣裙的女孩 (@图片1) 在舞台中央优雅地旋转跳舞"

| `prompt` | string | **是** | `""` | 视频生成提示词。支持 `(@图片N)` 语法引用参考图。**注意：`(@图片1)` 中的 `图片1` 必须与 `referenceFiles` 数组中对应图片的 `fileName` 完全一致。** |

上传多张参考图时，可按顺序使用 `(@图片1)` `(@图片2)` 等引用，前提是 `fileName` 分别为 `图片1`、`图片2`。
```

Teaching notes:

- 不要把 raw tag 改名，也不要自造别名。
- prompt 里写什么标签，上传引用就必须是同一个标签。

## Example 3: 短剧 15 秒对白 + 情绪 + 音效

source_path: `snapshots/dexhunter-seedance2-skill/zh/SKILL.md:366-378`

Teaches:

- 真实中文对白
- 情绪动作要可演
- 15 秒内三段推进
- 音效和对白同窗

Source excerpt:

```text
画面（0-5秒）：特写角色通红的眼眶，手指死死指着对方，眼泪砸
在衣襟上，情绪濒临崩溃。
台词1（角色A，哽咽怒吼）："你到底想骗我什么？"
画面（6-10秒）：对方双手紧握证据，浑身微颤，红着眼眶往前递，
镜头扫过背景细节（伏笔）。
台词2（角色B，急切哽咽）："我没有骗你！这是他生前托付我的！"
画面（11-15秒）：证据揭露，角色A瞬间僵住，眼神从愤怒转为
震惊，双手微微抬起。
音效：急促钢琴音+手机电流杂音，角色哽咽声，结尾混入模糊人声。
时长：精准15秒，每帧紧凑，无冗余。
```

Teaching notes:

- 转成 Huobao 格式时，`台词1/台词2` 应进入 `对白：`，原句必须逐字保留。
- 情绪不能只写“崩溃”，要写眼眶、手指、眼泪、微颤、僵住、双手抬起。

## Example 4: 真人出海短剧完整对白场景

source_path: `snapshots/mapleshaw-seedance2-0-prompt-skill/references/examples.md:213-226`

Teaches:

- 真人出海短剧语境
- 中文对白保留
- 双人 blocking
- 环境音和动作音效

Source excerpt:

```text
画面（0-5秒）：深夜急诊室走廊，Slow Dolly In，女医生靠墙坐在地上，手术服上
有血迹，摘下口罩深深呼了一口气，眼眶泛红但没有哭
台词1（女医生，疲惫但平静）：六个小时……我尽力了。
画面（6-10秒）：一双运动鞋出现在她面前，Subtle Tilt Up镜头上移，男人蹲下来
递过一杯热咖啡，Intimate Push In推进至女医生抬头的表情，愣了一下
台词2（男人，温柔）：我知道。所以我来了。
画面（11-15秒）：女医生接过咖啡，低头笑了一下，靠在他肩膀上，Gradual Pull Out
缓缓拉远，走廊尽头的窗户透进清晨第一缕光
音效：医院走廊的空旷回声、远处仪器的滴滴声、咖啡杯轻轻碰触的声音
时长：精准15秒
```

Teaching notes:

- 多角色不是只写“男人和女人对话”，要写谁先出现、谁蹲下、谁递道具、谁接道具。
- `Slow Dolly In`、`Subtle Tilt Up`、`Gradual Pull Out` 可保留为来源运镜词，但输出主体仍是中文。

## Example 5: 角色和场景一致性

source_path: `snapshots/_clones/EvoLinkAI_awesome-seedance-2-guide/use-cases/zh-CN/01-consistency.md:12-23`

Teaches:

- `@图片1` 锁角色
- 单人到家庭多人互动
- 角色情绪从负面到轻松

Source excerpt:

```text
男人@图片1下班后疲惫的走在走廊，脚步变缓，最后停在家门口，脸部特写镜头，
男人深呼吸，调整情绪，收起了负面情绪，变得轻松，然后特写翻找出钥匙，
插入门锁，进入家里后，他的小女儿和一只宠物狗，欢快的跑过来迎接拥抱，
室内非常的温馨，全程自然对话
```

Teaching notes:

- 这条可拆成两到三个 Huobao `镜头`，但不要新增剧情。
- `@图片1` 的职责是锁男人身份和形象，不是泛泛“参考图片”。

## Example 6: 微表情、耳语和呼吸同步

source_path: `snapshots/_clones/YouMind-OpenLab_awesome-seedance-2-prompts/README_zh.md:81-99`

Teaches:

- 微表情、耳语、呼吸同步
- 200-400ms 自然停顿
- 脸红、结巴、低能量对白的写法

Source excerpt:

```text
口型同步自然精准，情绪微颤和呼吸同步，对话是低能量的害羞耳语，自然停顿在 200-400 毫秒之间，
说话时嘴巴只轻微移动，没有夸张或机械感，完美的自然唇语和情感真实性。
整体音效：远处夏日蝉鸣声隐约可闻，笔尖触纸的轻柔沙沙声，几乎听不见的心跳低频脉动，
最后渐隐为非常轻盈的钢琴声。对话作为耳语完全自然地融入场景，女孩的声音轻柔害羞，
男孩从慌乱结巴过渡到温柔。
```

Teaching notes:

- 暧昧、犹豫、心动不能只写抽象情绪词，要写停顿、口型、耳语、呼吸和细小脸部变化。

## Example 7: 中文视频延长

source_path: `snapshots/_clones/EvoLinkAI_awesome-seedance-2-guide/use-cases/zh-CN/05-video-extension.md:54-65`

Teaches:

- 延长时长 = 新增生成时长
- 继续已有视频
- 时间段和结尾状态

Source excerpt:

```text
15s
将@视频1延长15秒。1-5秒：光影透过百叶窗在木桌杯身上缓缓滑过，树枝伴随着轻微呼吸
般的晃动。6-10秒：一粒咖啡豆从画面上方轻轻飘落，镜头向咖啡豆推进至画面黑屏。
11-15秒：英文渐显第一行"Lucky Coffee"，第二行"Breakfast"，第三行"AM 7:00-10:00"。
```

Teaching notes:

- extension prompt 必须写“延长多少秒”，并按新增时间写内容。
- 如果用户没有要求可读文字，不要主动新增广告语或字幕。

## Example 8: 向前延长 + 真实对白

source_path: `snapshots/_clones/EvoLinkAI_awesome-seedance-2-guide/use-cases/zh-CN/05-video-extension.md:73-86`

Teaches:

- 向前延长
- 场景前因
- 中文对白逐字保留
- 道具和动作连续

Source excerpt:

```text
10s
向前延长10s，温暖的午后光线里，镜头先从街角那排被微风掀动的遮阳篷开始，慢慢下移到
墙根处几株探出头的小雏菊。紧接着，画面里出现主人公的红色板鞋，他正蹲在街边花摊前，
笑着把一大捧向日葵拢进怀里，花瓣蹭过他的白T恤。他转身踏上滑板时，花摊老板笑着喊了
句"小心花瓣飞啦！"，他冲老板挥了挥手，然后才开始滑行，几片金黄的花瓣已经先一步从
花束里挣脱出来，落在了滑板的板面。
```

Teaching notes:

- `向前延长` 不能写成普通续写；它是在已有视频前面补前因。
- 对白 `"小心花瓣飞啦！"` 必须原样进 `对白：` 或画面内同步说明。

## Example 9: 一镜到底多图路径

source_path: `snapshots/mapleshaw-seedance2-0-prompt-skill/references/examples.md:134-149`

Teaches:

- 多图作为空间路径节点
- 一镜到底 no-cut terminator
- 低角度跟拍和空间穿越

Source excerpt:

```text
@图片1为首帧，一镜到底，Low Angle Tracking低角度跟随一只黑猫从@图片2的
客厅沙发跳下，Gimbal Steadicam穿过走廊，经过@图片3的厨房灶台旁锅里在
冒蒸汽，最后跟随猫跳上@图片4的阳台窗台趴下，望着窗外的夕阳，全程不切镜。
```

Teaching notes:

- 一镜到底要写起点、路径节点、终点和“全程不切镜”。
- 如果改成多镜头，就必须删除“一镜到底/不切镜”的指令，避免冲突。

## Example 10: 静默 beat / 雨声和呼吸主导

source_path: `snapshots/_clones/HuyLe82US_awesome-seedance-prompts/prompts/06-drama-romance/three-micro-episodes-of-love-conflict.md:35-55`

Teaches:

- 对白间的静默 beat
- 环境音和呼吸主导的张力时刻
- 冻结反应后的声音承压

Source excerpt:

```text
0-3 seconds: Fixed shot. Heavy rain pours outside the classroom, raindrops patter against the
windowpanes.

4-8 seconds: The girl approaches the boy. He takes a few deep breaths, raises his hand as if to hand
her the letter, then pulls it back.

9-12 seconds: The girl glances at the time, "Class is about to start, let's talk about it next time,"
and turns to leave. The boy musters his courage, "Wait!" He grabs her wrist, and they both freeze.
Only the sound of rain and their breathing fills the corridor.
```

Teaching notes:

- 这类片段的重点不是加更多台词，而是在关键冻结点让雨声、呼吸声和身体停顿接管节奏。

## Runtime Pattern Bank

Use these source-derived patterns when composing real prompts:

- `@图片1 控制角色身份，@图片2 控制场景，@图片3 控制道具，@视频1 只控制运镜/动作/节奏，@音频1 控制 BGM/音色/音效。`
- `当 @图片1 已锁定主体和构图时，只写增量：动作、运镜、光线变化、音效和保持不变的约束。`
- `[00:00-00:02] 建立状态 -> [00:02-00:05] 推进行动 -> [00:05-00:08] 冲突 -> [00:08-00:11] 反转 -> [00:11-00:13] hold / silence / freeze reaction -> [00:13-00:15] 结束状态。`
- `@图片1 作为首帧，@图片2 作为尾帧，中间只桥接动作，不新增剧情。`
- `参考 @视频1 的运镜，不复制 @视频1 的人物身份或场景。`
- `Prompt labels must exactly match uploaded reference labels.`
- `这是明确切镜的多镜头序列，每个镜头都有独立景别和角度，不要生成成一条模糊长镜头。`
- `全程不切镜，一镜到底。`
- `one-shot locked medium frame, no cuts, no camera movement.`
- `将@视频1延长 X 秒。新增 X 秒内容按时间段写，不按总时长写。`
- `保持同一张脸、发型、服装、道具状态、场景布局、光线方向和声音底噪。`
- `音效：环境音：...；动作音效：...；BGM：...；静默：...；收尾音：...。`
- `where the effect starts, how it moves, what it touches, and how it ends.`
- `At [time], [body verb]; at [time], [blocking change]; end with [final state].`
- `镜头职责是：推进动作 / 揭示人物 / 建立空间 / 抬高压力 / 落反应 / 桥接连续性。`

## Example Selection Rule

When writing final output:

- Use these examples for structure and density, not for story invention.
- Preserve user dialogue exactly.
- Keep source pattern, not source plot, unless the user's input matches it.
- Do not force CEO/romance/suspense if the user gave another topic.
- Do not invent reference tags that do not exist in the input.
