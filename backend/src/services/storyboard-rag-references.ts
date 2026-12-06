import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const DEFAULT_SKILLS_DIR = path.resolve(__dirname, '../../../skills')
const STORYBOARD_RAG_REFERENCE = path.join('storyboard_breaker', 'references', 'industrial-storyboard-rag.md')

type MarkdownSection = {
  title: string
  content: string
}

type StoryboardRagTopic = {
  id: string
  titlePattern: RegExp
  keywords: string[]
  minScore?: number
}

export type StoryboardRagReference = {
  id: string
  title: string
  score: number
  matchedKeywords: string[]
  content: string
}

const TOPICS: StoryboardRagTopic[] = [
  {
    id: 'anime-action',
    titlePattern: /日系动作|Anime Action/i,
    keywords: ['anime', 'sakuga', '动作', '打斗', '战斗', '追逐', '追赶', '奔跑', '摔倒', '坠落', '飞行', '闪避', '爆炸', '炮', '剑', '刀', '钩', '海盗', '冲撞', 'fight', 'chase', 'run', 'fall', 'explosion', 'cannon', 'sword', 'knife', 'pirate', 'hook'],
  },
  {
    id: 'cinematic-realism',
    titlePattern: /电影写实|Cinematic Realism|Deakins/i,
    keywords: ['cinematic', 'realism', 'deakins', '电影写实', '电影感', '写实', '婚姻', '机舱', '飞机', '私人飞机', '疲惫', '压抑', '独白', '冷淡', '对话', '办公室', '窗光', '自然光', 'plane', 'cabin', 'marriage', 'tired', 'lonely', 'dialogue', 'office'],
  },
  {
    id: 'short-video',
    titlePattern: /短视频流|TikTok|Reels/i,
    keywords: ['tiktok', 'reels', '短视频', '手机', '短信', '信息', '视频短信', '屏幕', '出轨', '偷情', '抓奸', '反转', '爽点', 'phone', 'message', 'text', 'cheat', 'affair', 'reversal'],
  },
  {
    id: 'suspense-thriller',
    titlePattern: /悬疑惊悚/i,
    keywords: ['悬疑', '惊悚', '黑影', '阴影', '危险', '威胁', '秘密', '恐惧', '惊恐', '门缝', '镜子', '胡克', '钩', '血', 'suspense', 'thriller', 'shadow', 'danger', 'threat', 'secret', 'fear'],
  },
  {
    id: 'intimate-emotion',
    titlePattern: /亲密情感戏/i,
    keywords: ['亲密', '初吻', '嘴唇', '呼吸', '靠近', '心动', '爱情', '眼睛', '脸', '拥抱', '紧张又期待', 'kiss', 'lips', 'breath', 'close', 'intimate', 'romance', 'love', 'eyes'],
  },
  {
    id: 'timeline-rhythm',
    titlePattern: /时间线与剪辑节奏逻辑/i,
    keywords: ['时长', '节奏', '快剪', '慢推', '转场', '长镜头', '时间线', '秒', 'duration', 'rhythm', 'quick cut', 'long take', 'transition'],
    minScore: 2,
  },
  {
    id: 'master-lighting',
    titlePattern: /全局光影基调|Master Lighting Tone/i,
    keywords: ['灯光', '光线', '主光', '色温', '冷光', '暖光', '月光', '窗光', '霓虹', '火光', '手机屏光', '阴影', '湿', '夜', '甲板', '机舱', 'lighting', 'light', 'moonlight', 'window light', 'neon', 'firelight', 'shadow', 'night', 'wet'],
  },
  {
    id: 'lighting-color',
    titlePattern: /光源与色温规则/i,
    keywords: ['硬光', '软光', '三点布光', '低色温', '高色温', '双色温', '冷暖', '钨丝灯', '烛光', '荧光灯', 'hard light', 'soft light', 'color temperature', 'warm', 'cold'],
  },
  {
    id: 'dramatic-analysis',
    titlePattern: /剧本深度剖析与人物动态映射/i,
    keywords: ['权力', '潜台词', '情绪弧线', '节拍', '博弈', '目标', '策略', '关系', 'power', 'subtext', 'objective', 'tactic', 'beat'],
    minScore: 2,
  },
  {
    id: 'axis-blocking',
    titlePattern: /轴线原则|180 度规则/i,
    keywords: ['轴线', '越轴', '正反打', '越肩', '视线', '运动方向', '屏幕左右', '两人', '双人', '对话', '靠近', '身后', '上方', '躺', '站位', 'axis', '180', 'over shoulder', 'shot reverse', 'blocking'],
  },
  {
    id: 'shot-size',
    titlePattern: /景别系统物理参数与戏剧功能/i,
    keywords: ['景别', '特写', '大特写', '近景', '中近景', '全景', '远景', '眼睛', '嘴唇', '手指', '钥匙', '手机', 'shot size', 'close-up', 'extreme close-up'],
    minScore: 2,
  },
  {
    id: 'spatial-blocking',
    titlePattern: /空间调度与心理外化/i,
    keywords: ['空间', '走位', '阻隔', '压迫', '疏离', '亲密', '长焦', '广角', '门框', '栏杆', '前景', 'blocking', 'wide angle', 'telephoto', 'foreground'],
  },
]

function compact(value: unknown) {
  return String(value ?? '').trim()
}

function normalizedText(value: unknown) {
  return compact(value).toLowerCase()
}

function candidateTextFromContext(contextPayload: Record<string, any>, userInstruction?: string | null) {
  const sceneText = Array.isArray(contextPayload.scenes)
    ? contextPayload.scenes.map((item: any) => [
        item?.location,
        item?.time,
        item?.prompt,
      ].map(compact).filter(Boolean).join(' ')).join('\n')
    : ''
  const characterText = Array.isArray(contextPayload.characters)
    ? contextPayload.characters.map((item: any) => [
        item?.name,
        item?.role,
        item?.description,
        item?.appearance,
        item?.personality,
      ].map(compact).filter(Boolean).join(' ')).join('\n')
    : ''
  const propText = Array.isArray(contextPayload.props)
    ? contextPayload.props.map((item: any) => [
        item?.name,
        item?.type,
        item?.description,
        item?.prompt,
      ].map(compact).filter(Boolean).join(' ')).join('\n')
    : ''
  return normalizedText([
    contextPayload?.episode?.title,
    contextPayload?.episode?.description,
    contextPayload?.script,
    userInstruction,
    sceneText,
    characterText,
    propText,
  ].map(compact).filter(Boolean).join('\n'))
}

function scoreKeyword(text: string, keyword: string) {
  const value = normalizedText(keyword)
  if (!value) return 0
  return text.includes(value) ? 1 : 0
}

function splitMarkdownSections(markdown: string): MarkdownSection[] {
  const sections: MarkdownSection[] = []
  let currentTitle = ''
  let currentLines: string[] = []

  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^(#{2,3})\s+(.+)$/)
    if (match) {
      if (currentTitle && currentLines.length) {
        sections.push({ title: currentTitle, content: currentLines.join('\n').trim() })
      }
      currentTitle = match[2].trim()
      currentLines = []
      continue
    }
    if (currentTitle) currentLines.push(line)
  }

  if (currentTitle && currentLines.length) {
    sections.push({ title: currentTitle, content: currentLines.join('\n').trim() })
  }

  return sections.filter(section => section.content)
}

function truncateSection(content: string, maxChars: number) {
  const clean = content.trim()
  if (clean.length <= maxChars) return clean
  const clipped = clean.slice(0, maxChars)
  const lastBreak = clipped.lastIndexOf('\n')
  return `${(lastBreak > 500 ? clipped.slice(0, lastBreak) : clipped).trim()}\n...`
}

function readStoryboardRagReference(skillsDir?: string) {
  const root = path.resolve(skillsDir || DEFAULT_SKILLS_DIR)
  const filePath = path.resolve(root, STORYBOARD_RAG_REFERENCE)
  const rootPrefix = `${root}${path.sep}`
  if (!filePath.startsWith(rootPrefix) || !fs.existsSync(filePath)) return ''
  return fs.readFileSync(filePath, 'utf-8')
}

export function selectStoryboardRagReferences(options: {
  contextPayload: Record<string, any>
  userInstruction?: string | null
  skillsDir?: string
  maxSections?: number
  maxCharsPerSection?: number
}): StoryboardRagReference[] {
  const referenceText = readStoryboardRagReference(options.skillsDir)
  if (!referenceText) return []

  const sections = splitMarkdownSections(referenceText)
  const searchText = candidateTextFromContext(options.contextPayload, options.userInstruction)
  const maxSections = Math.max(1, Math.min(5, Number(options.maxSections || 3)))
  const maxCharsPerSection = Math.max(500, Math.min(2400, Number(options.maxCharsPerSection || 1400)))

  const selected = TOPICS.flatMap((topic) => {
    const section = sections.find(item => topic.titlePattern.test(item.title))
    if (!section) return []
    const matchedKeywords = topic.keywords.filter(keyword => scoreKeyword(searchText, keyword) > 0)
    const score = matchedKeywords.length
    if (score < (topic.minScore || 1)) return []
    return [{
      id: topic.id,
      title: section.title,
      score,
      matchedKeywords,
      content: truncateSection(section.content, maxCharsPerSection),
    }]
  })

  return selected
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, maxSections)
}

export function buildStoryboardRagReferenceBlock(references: StoryboardRagReference[]) {
  if (!references.length) return ''
  return [
    '【按需分镜理论参考（自动选择，低优先级）】',
    '下面内容来自 storyboard_breaker/references/industrial-storyboard-rag.md，只用于加强镜头语言、光影、轴线和节奏判断；不得覆盖上方 JSON 字段合同、1-4 秒时长规则、真实 ID 绑定规则，也不要把理论解释输出给用户。',
    ...references.map((item, index) => [
      `参考${index + 1}：${item.title}（匹配：${item.matchedKeywords.slice(0, 8).join('、')}）`,
      item.content,
    ].join('\n')),
  ].join('\n\n')
}
