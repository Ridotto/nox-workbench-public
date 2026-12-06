import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { and, eq } from 'drizzle-orm'

const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-structured-storyboard-'))
process.env.DB_PATH = path.join(tempDir, 'structured-storyboard.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  getStoryboardStructuredFailureDiagnostics,
  parseStoryboardStructuredOutput,
  runStoryboardStructured,
} = await import('../src/services/structured-storyboard.js')
const { ensureEpisodeStoryboardVersion, listStoryboardsForVersion, lockEpisodeStoryboardVersion } = await import('../src/services/storyboard-versions.js')
const { now } = await import('../src/utils/response.js')

after(() => {
  closeDb()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => {
  db.delete(schema.assetOccurrences).run()
  db.delete(schema.assetVersions).run()
  db.delete(schema.assetLegacyLinks).run()
  db.delete(schema.assetIdentities).run()
  db.delete(schema.storyboardProps).run()
  db.delete(schema.storyboardCharacters).run()
  db.delete(schema.storyboards).run()
  db.delete(schema.storyboardVersions).run()
  db.delete(schema.videoMerges).run()
  db.delete(schema.episodeProps).run()
  db.delete(schema.episodeScenes).run()
  db.delete(schema.episodeCharacters).run()
  db.delete(schema.props).run()
  db.delete(schema.scenes).run()
  db.delete(schema.characters).run()
  db.delete(schema.episodes).run()
  db.delete(schema.agentConfigs).run()
  db.delete(schema.aiServiceConfigs).run()
  db.delete(schema.dramas).run()
})

function seedEpisode(script = 'Wing enters the alley. Wing stares at the silver key in her palm.', scriptContent = '', duration = 0) {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: 'Structured Storyboard Test',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: 'Episode 1',
    content: script,
    scriptContent,
    duration,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Stub Text',
    baseUrl: 'https://text.example.com/v1',
    apiKey: 'test-key',
    model: JSON.stringify(['stub-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run()
  return { dramaId, episodeId, ts }
}

function seedAssets(dramaId: number, episodeId: number) {
  const ts = now()
  const characterId = Number(db.insert(schema.characters).values({
    dramaId,
    name: 'Wing',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const sceneId = Number(db.insert(schema.scenes).values({
    dramaId,
    episodeId,
    location: 'Alley',
    time: 'Night',
    prompt: 'Cold neon alley',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const propId = Number(db.insert(schema.props).values({
    dramaId,
    name: 'Silver Key',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  db.insert(schema.episodeCharacters).values({ episodeId, characterId, createdAt: ts }).run()
  db.insert(schema.episodeScenes).values({ episodeId, sceneId, createdAt: ts }).run()
  db.insert(schema.episodeProps).values({ episodeId, propId, createdAt: ts }).run()
  return { characterId, sceneId, propId }
}

function storyboardShot(shotNumber: number, overrides: Record<string, any> = {}) {
  return {
    shot_number: shotNumber,
    title: `镜头${shotNumber}`,
    action: `Wing reacts in beat ${shotNumber}.`,
    description: `Wing reaction beat ${shotNumber}.`,
    result: `Wing completes beat ${shotNumber}.`,
    atmosphere: 'Fast short-drama pressure.',
    image_prompt: `wing reaction ${shotNumber}`,
    duration: 15,
    character_ids: [],
    prop_ids: [],
    ...overrides,
  }
}

function seedStoryboardRows(episodeId: number, storyboardVersionId: number, durations: number[]) {
  const ts = now()
  for (let index = 0; index < durations.length; index += 1) {
    db.insert(schema.storyboards).values({
      episodeId,
      storyboardVersionId,
      storyboardNumber: index + 1,
      title: `seed ${index + 1}`,
      duration: durations[index],
      createdAt: ts,
      updatedAt: ts,
    }).run()
  }
}

test('storyboard parser accepts wrapped json arrays and strips trailing commas', () => {
  const parsed = parseStoryboardStructuredOutput(`
说明文字
\`\`\`json
[
  {
    "shot_number": 1,
    "title": "镜头一",
    "image_prompt": "frame prompt",
    "video_prompt": "video prompt",
    "duration": 5,
    "character_ids": [],
    "prop_ids": [],
  }
]
\`\`\`
`)

  assert.equal(parsed.storyboards.length, 1)
  assert.equal(parsed.storyboards[0].shot_number, 1)
  assert.equal(parsed.storyboards[0].video_prompt, 'video prompt')
})

test('storyboard parser keeps non-empty storyboards when model appends duplicate empty key', () => {
  const firstShot = JSON.stringify(storyboardShot(1, {
    title: '有效镜头',
    image_prompt: 'wing holds the key',
    duration: 60,
  }))

  const parsed = parseStoryboardStructuredOutput(`{"storyboards":[${firstShot}],"storyboards":[]}`)

  assert.equal(parsed.storyboards.length, 1)
  assert.equal(parsed.storyboards[0].title, '有效镜头')
})

test('storyboard parser backfills ordered shot numbers when model omits them', () => {
  const parsed = parseStoryboardStructuredOutput(JSON.stringify({
    storyboards: [
      {
        title: '镜头一',
        action: 'Wing reacts.',
        description: 'Wing reacts in close-up.',
        atmosphere: 'Tense.',
        image_prompt: 'wing close-up',
        duration: 2,
      },
      {
        shotNumber: 2,
        title: '镜头二',
        action: 'Wing turns.',
        description: 'Wing turns to the door.',
        atmosphere: 'Urgent.',
        image_prompt: 'wing turns',
        duration: 2,
      },
    ],
  }))

  assert.deepEqual(parsed.storyboards.map(item => item.shot_number), [1, 2])
})

test('storyboard parser treats null optional fields as omitted values', () => {
  const parsed = parseStoryboardStructuredOutput(JSON.stringify({
    storyboards: [{
      shot_number: 1,
      title: null,
      shot_type: null,
      angle: null,
      movement: null,
      location: null,
      time: null,
      action: 'Wing pauses.',
      dialogue: null,
      description: 'Wing pauses at the alley mouth.',
      result: null,
      atmosphere: null,
      image_prompt: 'wing pauses in alley',
      video_prompt: null,
      bgm_prompt: null,
      sound_effect: null,
      duration: 5,
      scene_id: null,
      character_ids: null,
      prop_ids: null,
    }],
  }))

  const shot = parsed.storyboards[0]
  assert.equal(shot.title, undefined)
  assert.equal(shot.video_prompt, undefined)
  assert.equal(shot.scene_id, undefined)
  assert.deepEqual(shot.character_ids, [])
  assert.deepEqual(shot.prop_ids, [])
})

test('runStoryboardStructured injects context ids and saves full storyboard bindings', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 6)
  const { characterId, sceneId, propId } = seedAssets(dramaId, episodeId)
  let promptSeen = ''

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    skillsDir: path.join(tempDir, 'empty-skills'),
    generateText: async ({ prompt }) => {
      promptSeen = prompt
      return JSON.stringify({
        storyboards: [
          storyboardShot(1, {
            title: '镜头一',
            shot_type: '近景',
            angle: '平视',
            movement: '固定',
            location: 'Alley',
            time: 'Night',
            action: 'Wing grips the key.',
            dialogue: 'Wing: Don’t move.',
            description: 'Wing freezes in the alley.',
            result: 'She raises the key.',
            atmosphere: 'Cold and tense.',
            image_prompt: 'cinematic alley close-up',
            video_prompt: '0-3秒：<location>Alley</location>，<role>Wing</role>握紧钥匙。',
            bgm_prompt: 'low synth pulse',
            sound_effect: 'metal key clink',
            scene_id: sceneId,
            character_ids: [characterId],
            prop_ids: [propId],
          }),
          storyboardShot(2),
          storyboardShot(3),
          storyboardShot(4),
        ],
      })
    },
  })

  assert.match(promptSeen, /"characters":/)
  assert.match(promptSeen, /后端会负责保存，你不要调用任何工具/)
  assert.doesNotMatch(promptSeen, /按需分镜理论参考/)
  assert.match(promptSeen, /"minimum_duration": 60/)
  assert.match(promptSeen, /"preferred_max_duration": 82/)
  assert.match(promptSeen, new RegExp(`"id": ${characterId}`))
  assert.match(promptSeen, new RegExp(`"id": ${sceneId}`))
  assert.match(promptSeen, new RegExp(`"id": ${propId}`))

  const version = ensureEpisodeStoryboardVersion(episodeId)
  const saved = listStoryboardsForVersion(episodeId, version.id)
  assert.equal(saved.length, 4)
  assert.equal(saved[0].sceneId, sceneId)
  const characterLinks = db.select().from(schema.storyboardCharacters)
    .where(eq(schema.storyboardCharacters.storyboardId, saved[0].id)).all()
  const propLinks = db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, saved[0].id)).all()
  assert.deepEqual(characterLinks.map(item => item.characterId), [characterId])
  assert.deepEqual(propLinks.map(item => item.propId), [propId])
  assert.equal(result.storyboardVerification.persisted_count, 4)
  assert.deepEqual(result.toolCalls.map((item: any) => item.toolName), [
    'read_storyboard_context',
    'structured_storyboard_breakdown',
    'save_storyboards',
  ])
  assert.deepEqual(result.storyboardVerification.binding_warnings, {
    dropped_scene_ids: [],
    dropped_character_ids: [],
    dropped_prop_ids: [],
    autofilled_scene_ids: [],
    autofilled_character_ids: [characterId],
    autofilled_prop_ids: [],
  })
})

test('runStoryboardStructured injects only targeted storyboard RAG references from script keywords', async () => {
  const { dramaId, episodeId } = seedEpisode(
    'Peter and Wendy lie close on the wet moonlight pirate ship deck, breathing quietly before a first kiss. Captain Hook appears above them; his hook shadow blocks the moonlight and turns the moment into danger.',
    '',
    60,
  )
  let promptSeen = ''

  await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async ({ prompt }) => {
      promptSeen = prompt
      return JSON.stringify({
        storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
          title: `RAG镜头${shotNumber}`,
          action: `Peter and Wendy react through beat ${shotNumber}.`,
          description: `Peter and Wendy remain in a continuous deck position through beat ${shotNumber}.`,
          result: `The danger lands on beat ${shotNumber}.`,
          atmosphere: 'Moonlit deck tension.',
          image_prompt: `wet moonlit deck reaction ${shotNumber}`,
          duration: 15,
        })),
      })
    },
  })

  assert.match(promptSeen, /按需分镜理论参考/)
  assert.match(promptSeen, /亲密情感戏/)
  assert.match(promptSeen, /全局光影基调|Master Lighting Tone/)
  assert.match(promptSeen, /悬疑惊悚/)
  assert.doesNotMatch(promptSeen, /理论上的工业表格包括/)
  assert.doesNotMatch(promptSeen, /禁止跨字段污染/)
})

test('runStoryboardStructured uses selected text config for model calls', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 6)
  const ts = now()
  const selectedTextConfigId = Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Selected Storyboard Text',
    baseUrl: 'https://selected-storyboard.example.com/v1',
    apiKey: 'selected-key',
    model: JSON.stringify(['selected-storyboard-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    textConfigId: selectedTextConfigId,
    generateText: async ({ model, textConfig }) => {
      assert.equal(model, 'selected-storyboard-text')
      assert.equal(textConfig?.id, selectedTextConfigId)
      return JSON.stringify({
        storyboards: [
          storyboardShot(1),
          storyboardShot(2),
          storyboardShot(3),
          storyboardShot(4),
        ],
      })
    },
  })

  assert.equal(result.storyboardVerification.current_run_succeeded, true)
  assert.equal(result.promptSourceEvidence.text_config_id, selectedTextConfigId)
})

test('runStoryboardStructured sends user preferred max to the LLM but only hard-gates the 60s minimum', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 75)
  seedAssets(dramaId, episodeId)
  let attempts = 0
  let firstPrompt = ''
  let retryPrompt = ''

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async ({ prompt }) => {
      attempts += 1
      if (attempts === 1) {
        firstPrompt = prompt
        return JSON.stringify({
          storyboards: [storyboardShot(1, {
            title: '不足镜头',
            action: 'Wing freezes.',
            description: 'Wing freezes in the alley.',
            atmosphere: 'Tense.',
            image_prompt: 'wing freezes',
            duration: 5,
          })],
        })
      }
      retryPrompt = prompt
      return JSON.stringify({
        storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
          title: `补足镜头${shotNumber}`,
          action: `Wing reacts in beat ${shotNumber}.`,
          description: `Wing reaction beat ${shotNumber}.`,
          atmosphere: 'Fast drama tension.',
          image_prompt: `wing reaction ${shotNumber}`,
          duration: 15,
        })),
      })
    },
  })

  assert.equal(attempts, 2)
  assert.match(firstPrompt, /"minimum_duration": 60/)
  assert.match(firstPrompt, /"preferred_max_duration": 75/)
  assert.match(firstPrompt, /最长时长创作建议，不是后端硬校验/)
  assert.match(retryPrompt, /总时长 5s 低于短剧最低时长 60s/)
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const saved = listStoryboardsForVersion(episodeId, version.id)
  assert.equal(saved.length, 4)
  assert.equal(saved.reduce((sum, item) => sum + Number(item.duration || 0), 0), 60)
  assert.equal(result.storyboardVerification.persisted_count, 4)
})

test('runStoryboardStructured retries the whole storyboard stage when null required fields fail hard gate', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 60)
  seedAssets(dramaId, episodeId)
  let attempts = 0
  let retryPrompt = ''

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async ({ prompt }) => {
      attempts += 1
      if (attempts === 1) {
        return JSON.stringify({
          storyboards: [storyboardShot(1, {
            title: '空字段镜头',
            action: 'Wing waits.',
            description: 'Wing waits in the alley.',
            atmosphere: 'Tense.',
            image_prompt: null,
            duration: null,
          })],
        })
      }
      retryPrompt = prompt
      return JSON.stringify({
        storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
          title: `重试镜头${shotNumber}`,
          action: `Wing moves through beat ${shotNumber}.`,
          description: `Wing action beat ${shotNumber}.`,
          atmosphere: 'Short-drama urgency.',
          image_prompt: `wing action ${shotNumber}`,
          duration: 15,
        })),
      })
    },
  })

  assert.equal(attempts, 2)
  assert.match(retryPrompt, /缺少 image_prompt/)
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const saved = listStoryboardsForVersion(episodeId, version.id)
  assert.equal(saved.length, 4)
  assert.equal(saved.reduce((sum, item) => sum + Number(item.duration || 0), 0), 60)
  assert.equal(result.storyboardVerification.persisted_count, 4)
})

test('runStoryboardStructured retries when director-facing result is missing', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 60)
  seedAssets(dramaId, episodeId)
  let attempts = 0
  let retryPrompt = ''

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async ({ prompt }) => {
      attempts += 1
      if (attempts === 1) {
        return JSON.stringify({
          storyboards: [storyboardShot(1, {
            title: '结果缺失镜头',
            action: 'Wing notices the shadow.',
            description: 'Wing turns her head toward the alley wall.',
            result: null,
            atmosphere: 'Tense and suspicious.',
            image_prompt: 'wing notices a shadow',
            duration: 60,
          })],
        })
      }
      retryPrompt = prompt
      return JSON.stringify({
        storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
          title: `结果完整镜头${shotNumber}`,
          action: `Wing advances through beat ${shotNumber}.`,
          description: `Wing moves through the alley with a clear visual beat ${shotNumber}.`,
          result: `The beat ends with Wing gaining new information ${shotNumber}.`,
          atmosphere: 'Fast short-drama tension.',
          image_prompt: `wing clear result ${shotNumber}`,
          duration: 15,
        })),
      })
    },
  })

  assert.equal(attempts, 2)
  assert.match(retryPrompt, /缺少 result/)
  const saved = listStoryboardsForVersion(episodeId, result.storyboardVersionId)
  assert.equal(saved.length, 4)
  assert.equal(result.storyboardVerification.persisted_count, 4)
})

test('runStoryboardStructured records diagnostics when structured JSON remains invalid after retry', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 60)
  seedAssets(dramaId, episodeId)
  let attempts = 0

  await assert.rejects(
    () => runStoryboardStructured({
      dramaId,
      episodeId,
      generateText: async () => {
        attempts += 1
        return '{"storyboards":[{"shot_number":1,"image_prompt":"wing", "duration":15} {"shot_number":2}]}'
      },
    }),
    (error: any) => {
      const diagnostics = getStoryboardStructuredFailureDiagnostics(error)
      assert.equal(attempts, 2)
      assert.equal(diagnostics.length, 2)
      assert.equal(diagnostics[0].attempt, 1)
      assert.equal(diagnostics[1].attempt, 2)
      assert.equal(diagnostics[0].response_format, 'json_object')
      assert.match(diagnostics[0].error_message, /JSON|Expected|array element/i)
      assert.match(diagnostics[0].raw_text_head, /"storyboards"/)
      assert.equal(diagnostics[0].raw_text_length > 0, true)
      return true
    },
  )
})

test('runStoryboardStructured falls back when json response format is rejected by an openai-compatible gateway', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 60)
  seedAssets(dramaId, episodeId)
  const responseFormatRequests: Array<boolean | undefined> = []

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async ({ responseFormatJson }) => {
      responseFormatRequests.push(responseFormatJson)
      if (responseFormatJson) throw new Error('unsupported parameter: response_format')
      return JSON.stringify({
        storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
          title: `fallback ${shotNumber}`,
          duration: 15,
        })),
      })
    },
  })

  assert.deepEqual(responseFormatRequests, [true, false])
  assert.equal(result.storyboardVerification.persisted_count, 4)
})

test('runStoryboardStructured applies backend short-drama default target during storyboard breakdown only', async () => {
  const { dramaId, episodeId } = seedEpisode()
  seedAssets(dramaId, episodeId)
  let attempts = 0
  let firstPrompt = ''
  let retryPrompt = ''

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async ({ prompt }) => {
      attempts += 1
      if (attempts === 1) {
        firstPrompt = prompt
        return JSON.stringify({
          storyboards: [storyboardShot(1, {
            title: '默认不足',
            action: 'Wing pauses.',
            description: 'Wing pauses in the alley.',
            atmosphere: 'Tense.',
            image_prompt: 'wing pause',
            duration: 30,
          })],
        })
      }
      retryPrompt = prompt
      return JSON.stringify({
        storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
          title: `默认补足${shotNumber}`,
          action: `Wing reacts with short-drama beat ${shotNumber}.`,
          description: `Wing reaction beat ${shotNumber}.`,
          atmosphere: 'Fast pressure.',
          image_prompt: `wing pressure ${shotNumber}`,
          duration: 15,
        })),
      })
    },
  })

  assert.equal(attempts, 2)
  assert.match(firstPrompt, /"minimum_duration": 60/)
  assert.match(firstPrompt, /"preferred_max_duration": 82/)
  assert.match(firstPrompt, /"preferred_max_duration_source": "default"/)
  assert.match(firstPrompt, /默认按短剧 60-90 秒设计/)
  assert.match(retryPrompt, /低于短剧最低时长 60s/)
  const version = ensureEpisodeStoryboardVersion(episodeId)
  const saved = listStoryboardsForVersion(episodeId, version.id)
  assert.equal(saved.reduce((sum, item) => sum + Number(item.duration || 0), 0), 60)
  assert.equal(result.storyboardVerification.persisted_count, 4)
})

test('runStoryboardStructured uses explicit storyboard target duration before episode defaults', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 1)
  seedAssets(dramaId, episodeId)

  let promptSeen = ''
  await runStoryboardStructured({
    dramaId,
    episodeId,
    storyboardTargetDurationSeconds: 88,
    generateText: async ({ prompt }) => {
      promptSeen = prompt
      return JSON.stringify({
        storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
          duration: 15,
          image_prompt: `wing explicit target ${shotNumber}`,
        })),
      })
    },
  })

  assert.match(promptSeen, /"preferred_max_duration": 88/)
  assert.match(promptSeen, /"preferred_max_duration_source": "storyboard_target_duration"/)
})

test('runStoryboardStructured falls back to source storyboard total duration when episode duration is a legacy minute-like value', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 1)
  seedAssets(dramaId, episodeId)
  const sourceVersion = ensureEpisodeStoryboardVersion(episodeId)
  seedStoryboardRows(episodeId, sourceVersion.id, [20, 20, 20, 22])
  const targetVersionId = Number(db.insert(schema.storyboardVersions).values({
    episodeId,
    versionNumber: 2,
    label: 'V2',
    sourceVersionId: sourceVersion.id,
    createdAt: now(),
    updatedAt: now(),
  }).run().lastInsertRowid)

  let promptSeen = ''
  await runStoryboardStructured({
    dramaId,
    episodeId,
    storyboardVersionId: targetVersionId,
    sourceStoryboardVersionId: sourceVersion.id,
    generateText: async ({ prompt }) => {
      promptSeen = prompt
      return JSON.stringify({
        storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
          duration: 15,
          image_prompt: `wing source fallback ${shotNumber}`,
        })),
      })
    },
  })

  assert.match(promptSeen, /"preferred_max_duration": 82/)
  assert.match(promptSeen, /"preferred_max_duration_source": "source_storyboards"/)
})

test('runStoryboardStructured falls back to existing target-version total duration when episode duration is a legacy minute-like value', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 2)
  seedAssets(dramaId, episodeId)
  const targetVersion = ensureEpisodeStoryboardVersion(episodeId)
  seedStoryboardRows(episodeId, targetVersion.id, [20, 20, 20, 22])

  let promptSeen = ''
  await runStoryboardStructured({
    dramaId,
    episodeId,
    storyboardVersionId: targetVersion.id,
    generateText: async ({ prompt }) => {
      promptSeen = prompt
      return JSON.stringify({
        storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
          duration: 15,
          image_prompt: `wing existing fallback ${shotNumber}`,
        })),
      })
    },
  })

  assert.match(promptSeen, /"preferred_max_duration": 82/)
  assert.match(promptSeen, /"preferred_max_duration_source": "existing_storyboards"/)
})

test('runStoryboardStructured no longer overwrites episode duration from generated storyboard totals', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 75)
  seedAssets(dramaId, episodeId)

  await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async () => JSON.stringify({
      storyboards: [1, 2, 3, 4].map((shotNumber) => storyboardShot(shotNumber, {
        duration: 15,
        image_prompt: `wing preserve duration ${shotNumber}`,
      })),
    }),
  })

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.duration, 75)
})

test('runStoryboardStructured drops invalid bindings instead of failing the whole batch', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 5)
  const { characterId } = seedAssets(dramaId, episodeId)

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async () => JSON.stringify({
      storyboards: [
        storyboardShot(1, {
        title: '镜头一',
        action: 'Wing hides the key.',
        description: 'Wing turns toward the alley exit.',
        atmosphere: 'Suspicious silence.',
        image_prompt: 'wing in alley',
        video_prompt: 'Wing turns toward the alley exit.',
        scene_id: 99999,
        character_ids: [characterId, 99998],
        prop_ids: [99997],
      }),
        storyboardShot(2),
        storyboardShot(3),
        storyboardShot(4),
      ],
    }),
  })

  const version = ensureEpisodeStoryboardVersion(episodeId)
  const saved = listStoryboardsForVersion(episodeId, version.id)
  assert.equal(saved.length, 4)
  assert.equal(saved[0].sceneId, null)
  const characterLinks = db.select().from(schema.storyboardCharacters)
    .where(eq(schema.storyboardCharacters.storyboardId, saved[0].id)).all()
  const propLinks = db.select().from(schema.storyboardProps)
    .where(eq(schema.storyboardProps.storyboardId, saved[0].id)).all()
  assert.deepEqual(characterLinks.map(item => item.characterId), [characterId])
  assert.equal(propLinks.length, 0)
  assert.deepEqual(result.storyboardVerification.binding_warnings, {
    dropped_scene_ids: [99999],
    dropped_character_ids: [99998],
    dropped_prop_ids: [99997],
    autofilled_scene_ids: [],
    autofilled_character_ids: [characterId],
    autofilled_prop_ids: [],
  })
})

test('runStoryboardStructured autofills deterministic storyboard bindings from shot text', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 5)
  const { characterId, sceneId, propId } = seedAssets(dramaId, episodeId)

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async () => JSON.stringify({
      storyboards: [
        storyboardShot(1, {
        title: '镜头一',
        action: 'Wing grips the Silver Key in the Alley.',
        dialogue: 'Wing: Stay quiet.',
        description: 'Wing stares into the Alley at Night.',
        atmosphere: 'Muted dread.',
        image_prompt: 'wing staring into alley',
        video_prompt: '0-3秒：<role>Wing</role>握住Silver Key。',
      }),
        storyboardShot(2, { action: 'A shadow moves.', description: 'A silent cutaway.' }),
        storyboardShot(3, { action: 'Rain hits the ground.', description: 'A tense insert.' }),
        storyboardShot(4, { action: 'A door closes.', description: 'A hard transition.' }),
      ],
    }),
  })

  const version = ensureEpisodeStoryboardVersion(episodeId)
  const saved = listStoryboardsForVersion(episodeId, version.id)
  assert.equal(saved[0].sceneId, sceneId)
  assert.deepEqual(
    db.select().from(schema.storyboardCharacters)
      .where(eq(schema.storyboardCharacters.storyboardId, saved[0].id)).all()
      .map(item => item.characterId),
    [characterId],
  )
  assert.deepEqual(
    db.select().from(schema.storyboardProps)
      .where(eq(schema.storyboardProps.storyboardId, saved[0].id)).all()
      .map(item => item.propId),
    [propId],
  )
  assert.deepEqual(result.storyboardVerification.binding_warnings.autofilled_scene_ids, [sceneId])
  assert.deepEqual(result.storyboardVerification.binding_warnings.autofilled_character_ids, [characterId])
  assert.deepEqual(result.storyboardVerification.binding_warnings.autofilled_prop_ids, [propId])
})

test('runStoryboardStructured allows ordinary shots without video_prompt', async () => {
  const { dramaId, episodeId } = seedEpisode(undefined, undefined, 5)
  seedAssets(dramaId, episodeId)

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async () => JSON.stringify({
      storyboards: [
        storyboardShot(1, {
        title: '镜头一',
        action: 'Wing屏住呼吸，缓慢后退。',
        description: 'Wing在巷口犹豫后撤。',
        atmosphere: '压抑不安。',
        image_prompt: 'wing stepping back in alley',
      }),
        storyboardShot(2),
        storyboardShot(3),
        storyboardShot(4),
      ],
    }),
  })

  const version = ensureEpisodeStoryboardVersion(episodeId)
  const saved = listStoryboardsForVersion(episodeId, version.id)
  assert.equal(saved.length, 4)
  assert.equal(saved[0].videoPrompt, null)
  assert.equal(result.storyboardVerification.persisted_count, 4)
})

test('runStoryboardStructured rejects severe scene binding gaps before replacing current storyboards', async () => {
  const { dramaId, episodeId, ts } = seedEpisode(undefined, undefined, 5)
  seedAssets(dramaId, episodeId)
  const version = ensureEpisodeStoryboardVersion(episodeId)
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '原镜头',
    description: '原分镜',
    duration: 8,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  await assert.rejects(
    () => runStoryboardStructured({
      dramaId,
      episodeId,
      generateText: async () => JSON.stringify({
        storyboards: Array.from({ length: 8 }, (_, index) => storyboardShot(index + 1, {
          action: `Wing reacts without a scene cue ${index + 1}.`,
          description: `Wing stays in tight close-up ${index + 1}.`,
        })),
      }),
    }),
    /场景绑定明显不足/,
  )

  const saved = listStoryboardsForVersion(episodeId, version.id)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].title, '原镜头')
})

test('runStoryboardStructured does not use drama-wide scene fallback for current episode verification', async () => {
  const { dramaId, episodeId, ts } = seedEpisode(undefined, undefined, 5)
  db.insert(schema.scenes).values({
    dramaId,
    episodeId: null,
    location: 'Drama Wide Hall',
    time: 'Night',
    prompt: 'A scene that belongs to the drama but not this episode.',
    createdAt: ts,
    updatedAt: ts,
  }).run()

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async () => JSON.stringify({
      storyboards: Array.from({ length: 8 }, (_, index) => storyboardShot(index + 1, {
        action: `Wing reacts without a scene cue ${index + 1}.`,
        description: `Wing stays in tight close-up ${index + 1}.`,
      })),
    }),
  })

  assert.equal(result.storyboardVerification.binding_summary.available_scene_count, 0)
  assert.equal(result.storyboardVerification.binding_summary.shots_with_scene_binding, 0)
  assert.equal(listStoryboardsForVersion(episodeId, result.storyboardVersionId).length, 8)
})

test('runStoryboardStructured rejects locked versions before calling the model', async () => {
  const { dramaId, episodeId } = seedEpisode()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  lockEpisodeStoryboardVersion(episodeId, version.id)
  let calls = 0

  await assert.rejects(
    () => runStoryboardStructured({
      dramaId,
      episodeId,
      storyboardVersionId: version.id,
      generateText: async () => {
        calls += 1
        return JSON.stringify({ storyboards: [storyboardShot(1)] })
      },
    }),
    /已锁定/,
  )
  assert.equal(calls, 0)
})

test('runStoryboardStructured fails before persistence when hard gate validation fails', async () => {
  const { dramaId, episodeId, ts } = seedEpisode()
  const version = ensureEpisodeStoryboardVersion(episodeId)
  db.insert(schema.storyboards).values({
    episodeId,
    storyboardVersionId: version.id,
    storyboardNumber: 1,
    title: '原镜头',
    description: '原分镜',
    duration: 8,
    createdAt: ts,
    updatedAt: ts,
  }).run()

  await assert.rejects(
    () => runStoryboardStructured({
      dramaId,
      episodeId,
      generateText: async () => JSON.stringify({
        storyboards: [{
          shot_number: 1,
          title: '镜头一',
          action: 'Wing runs.',
          description: 'Wing breaks into a run.',
          atmosphere: 'Urgent.',
          image_prompt: '',
          video_prompt: 'Wing runs through the alley.',
          duration: 5,
        }],
      }),
    }),
    /缺少 image_prompt/,
  )

  const saved = listStoryboardsForVersion(episodeId, version.id)
  assert.equal(saved.length, 1)
  assert.equal(saved[0].title, '原镜头')
})

test('runStoryboardStructured works with raw content only and leaves script content empty', async () => {
  const { dramaId, episodeId } = seedEpisode('Wing enters the alley.', '', 4)

  const result = await runStoryboardStructured({
    dramaId,
    episodeId,
    generateText: async () => JSON.stringify({
      storyboards: [
        storyboardShot(1, {
        title: '镜头一',
        action: 'Wing enters the alley.',
        description: 'Wing steps into the alley.',
        atmosphere: 'Quiet night air.',
        image_prompt: 'wing entering alley',
        video_prompt: 'Wing enters the alley.',
      }),
        storyboardShot(2),
        storyboardShot(3),
        storyboardShot(4),
      ],
    }),
  })

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.scriptContent || '', '')
  assert.equal(result.storyboardVerification.generated_count, 4)
})
