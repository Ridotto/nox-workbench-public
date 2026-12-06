import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after, beforeEach } from 'node:test'
import { eq } from 'drizzle-orm'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const tempDir = mkdtempSync(path.join(tmpdir(), 'huobao-structured-extractor-'))
process.env.DB_PATH = path.join(tempDir, 'structured-extractor.db')

const { db, schema, closeDb } = await import('../src/db/index.js')
const {
  parseExtractorStructuredOutput,
  runExtractorStructured,
} = await import('../src/services/structured-extractor.js')
const { listCanonicalEpisodeAssets } = await import('../src/services/asset-library-read-bridge.js')
const {
  createCanonicalCharacterAsset,
  createCanonicalPropAsset,
  createCanonicalSceneAsset,
} = await import('../src/services/canonical-asset-service.js')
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

function seedEpisode(script = 'Wing enters the alley. Wing wraps her old scarf around one hand.') {
  const ts = now()
  const dramaId = Number(db.insert(schema.dramas).values({
    title: 'Structured Extractor Test',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)
  const episodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 1,
    title: 'Episode 1',
    content: script,
    scriptContent: script,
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
  return { dramaId, episodeId }
}

test('extractor schema rejects missing category conclusions', () => {
  assert.throws(
    () => parseExtractorStructuredOutput(JSON.stringify({
      characters: [{
        name: 'Wing',
        source_quote: 'Wing enters the alley.',
        asset_type: 'character',
        classification_reason: 'Named actor in the scene.',
      }],
      scenes: [],
      props: [],
      absent_reasons: { props: 'No props appear.' },
    })),
    /scenes is empty but has no absent reason/,
  )
})

test('extractor schema accepts empty props only when an absent reason exists', () => {
  const parsed = parseExtractorStructuredOutput(JSON.stringify({
    characters: [{
      name: 'Wing',
      source_quote: 'Wing enters the alley.',
      asset_type: 'character',
      classification_reason: 'Named actor in the scene.',
    }],
    scenes: [{
      location: 'alley',
      source_quote: 'Wing enters the alley.',
      asset_type: 'scene',
      classification_reason: 'A concrete location appears.',
    }],
    props: [],
    absent_reasons: { props: 'No narratively relevant prop appears.' },
  }))

  assert.equal(parsed.props.length, 0)
  assert.equal(parsed.absent_reasons.props, 'No narratively relevant prop appears.')
})

test('extractor parser keeps non-empty asset arrays when model appends duplicate empty key', () => {
  const character = JSON.stringify({
    name: 'Wing',
    source_quote: 'Wing enters the alley.',
    asset_type: 'character',
    classification_reason: 'Named actor in the scene.',
  })

  const parsed = parseExtractorStructuredOutput(`{"characters":[${character}],"scenes":[],"props":[],"absent_reasons":{"scenes":"No scene is described.","props":"No prop is used."},"characters":[]}`)

  assert.equal(parsed.characters.length, 1)
  assert.equal(parsed.characters[0].name, 'Wing')
})

test('extractor parser treats null optional fields as omitted values', () => {
  const parsed = parseExtractorStructuredOutput(JSON.stringify({
    characters: [{
      name: 'Wing',
      role: null,
      description: null,
      appearance: null,
      personality: null,
      source_quote: 'Wing enters the alley.',
      asset_type: 'character',
      classification_reason: 'Named actor in the scene.',
      needs_review: null,
    }],
    scenes: [{
      location: 'alley',
      time: null,
      prompt: null,
      source_quote: 'Wing enters the alley.',
      asset_type: 'scene',
      classification_reason: 'Concrete location where action occurs.',
      needs_review: null,
    }],
    props: [{
      name: 'old scarf',
      type: null,
      description: null,
      prompt: null,
      source_quote: 'Wing wraps her old scarf around one hand.',
      asset_type: 'prop',
      classification_reason: 'Physical object manipulated by the character.',
      related_character_name: null,
      needs_review: null,
    }],
    absent_reasons: {
      characters: null,
      scenes: null,
      props: null,
    },
  }))

  assert.equal(parsed.characters[0].role, '')
  assert.equal(parsed.characters[0].needs_review, false)
  assert.equal(parsed.scenes[0].prompt, '')
  assert.equal(parsed.props[0].type, '')
  assert.equal(parsed.props[0].related_character_name, '')
  assert.deepEqual(parsed.absent_reasons, { characters: '', scenes: '', props: '' })
})

test('runExtractorStructured saves all three categories and keeps character-owned props', async () => {
  const { dramaId, episodeId } = seedEpisode()
  let promptSeen = ''

  const result = await runExtractorStructured({
    dramaId,
    episodeId,
    instructions: '用户要求：只提取当前集。',
    skillsDir: path.join(tempDir, 'empty-skills'),
    generateText: async ({ prompt }) => {
      promptSeen = prompt
      return JSON.stringify({
      characters: [{
        name: 'Wing',
        role: 'lead',
        description: 'A tense lead character.',
        appearance: 'Dark coat, guarded posture.',
        source_quote: 'Wing enters the alley.',
        asset_type: 'character',
        classification_reason: 'Named actor performing action.',
      }],
      scenes: [{
        location: 'alley',
        time: 'night',
        prompt: 'A narrow night alley with cold light.',
        source_quote: 'Wing enters the alley.',
        asset_type: 'scene',
        classification_reason: 'Concrete location where action occurs.',
      }],
      props: [{
        name: "Wing's old scarf",
        type: 'costume prop',
        description: 'Old scarf wrapped around Wing hand.',
        prompt: 'worn old scarf, textured fabric',
        source_quote: 'Wing wraps her old scarf around one hand.',
        asset_type: 'prop',
        classification_reason: 'Physical object manipulated by the character.',
        related_character_name: 'Wing',
      }],
      absent_reasons: {},
    })
    },
  })

  const characters = listCanonicalEpisodeAssets({ episodeId, kind: 'character' })
  const scenes = listCanonicalEpisodeAssets({ episodeId, kind: 'scene' })
  const props = listCanonicalEpisodeAssets({ episodeId, kind: 'prop' })

  assert.equal(characters.length, 1)
  assert.equal(scenes.length, 1)
  assert.equal(props.length, 1)
  assert.equal(props[0].name, "Wing's old scarf")
  assert.equal(result.extractorVerification.counts.props, 1)
  assert.equal(result.extractorVerification.category_conclusions.props, 'saved')
  assert.equal(result.promptSourceEvidence.agent_type, 'extractor')
  const sources = result.promptSourceEvidence.sources as any
  assert.equal(sources.system_prompt.source, 'default_system_prompt')
  assert.equal(sources.skill.included, false)
  assert.deepEqual(sources.skill.requested_skill_ids, ['extractor'])
  assert.equal(sources.user_instruction.included, true)
  assert.equal(result.promptSourceEvidence.final_prompt_length, promptSeen.length)
})

test('runExtractorStructured saves same-location scenes with different times without changing location', async () => {
  const { dramaId, episodeId } = seedEpisode('Hannah boards the private jet during the day.')
  const ts = now()
  createCanonicalSceneAsset({
    dramaId,
    episodeId,
    location: 'Private Jet',
    time: 'Day',
    prompt: 'Private jet cabin in daylight.',
    isCustom: false,
    source: 'test',
  })
  const nightEpisodeId = Number(db.insert(schema.episodes).values({
    dramaId,
    episodeNumber: 2,
    title: 'Episode 2',
    content: 'Hannah boards the private jet at night.',
    scriptContent: 'Hannah boards the private jet at night.',
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const result = await runExtractorStructured({
    dramaId,
    episodeId: nightEpisodeId,
    generateText: async () => JSON.stringify({
      characters: [{
        name: 'Hannah',
        source_quote: 'Hannah boards the private jet at night.',
        asset_type: 'character',
        classification_reason: 'Named actor in the scene.',
      }],
      scenes: [{
        location: 'Private Jet',
        time: 'Night',
        prompt: 'Private jet cabin at night.',
        source_quote: 'Hannah boards the private jet at night.',
        asset_type: 'scene',
        classification_reason: 'Concrete location and time of the scene.',
      }],
      props: [],
      absent_reasons: {
        props: 'No narratively relevant prop appears.',
      },
    }),
  })

  const scenes = listCanonicalEpisodeAssets({ episodeId: nightEpisodeId, kind: 'scene' })
  assert.equal(result.extractorVerification.counts.scenes, 1)
  assert.equal(scenes.length, 1)
  assert.equal(scenes[0].location, 'Private Jet')
  assert.equal(scenes[0].time, 'Night')
})

test('runExtractorStructured accepts an empty category with an explicit absent reason', async () => {
  const { dramaId, episodeId } = seedEpisode('Wing enters the alley alone.')

  const result = await runExtractorStructured({
    dramaId,
    episodeId,
    generateText: async () => JSON.stringify({
      characters: [{
        name: 'Wing',
        source_quote: 'Wing enters the alley alone.',
        asset_type: 'character',
        classification_reason: 'Named actor in the scene.',
      }],
      scenes: [{
        location: 'alley',
        source_quote: 'Wing enters the alley alone.',
        asset_type: 'scene',
        classification_reason: 'Concrete location where action occurs.',
      }],
      props: [],
      absent_reasons: { props: 'No physical prop is mentioned or used.' },
    }),
  })

  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'prop' }).length, 0)
  assert.equal(result.extractorVerification.category_conclusions.props, 'absent')
  assert.equal(result.extractorVerification.absent_reasons.props, 'No physical prop is mentioned or used.')
})

test('runExtractorStructured rejects empty output when existing assets should be reused into the current episode', async () => {
  const { dramaId, episodeId } = seedEpisode('Wing enters the alley. Wing holds the silver key.')
  createCanonicalCharacterAsset({
    dramaId,
    name: 'Wing',
    role: 'lead',
    description: 'Existing lead.',
    appearance: 'dark coat',
    personality: 'guarded',
    isGlobal: false,
    isCustom: false,
    source: 'test',
  })
  createCanonicalSceneAsset({
    dramaId,
    location: 'alley',
    time: '',
    prompt: 'Existing alley.',
    isCustom: false,
    source: 'test',
  })
  createCanonicalPropAsset({
    dramaId,
    name: 'silver key',
    type: 'key prop',
    description: 'Existing key.',
    prompt: 'silver key',
    isGlobal: false,
    isCustom: false,
    source: 'test',
  })

  await assert.rejects(
    () => runExtractorStructured({
      dramaId,
      episodeId,
      generateText: async () => JSON.stringify({
        characters: [],
        scenes: [],
        props: [],
        absent_reasons: {
          characters: 'Wing already exists in the project and should be reused.',
          scenes: 'The alley scene already exists and should be reused.',
          props: 'The silver key already exists and should be reused.',
        },
      }),
    }),
    /没有保存任何角色、场景或道具/,
  )

  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'character' }).length, 0)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'scene' }).length, 0)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'prop' }).length, 0)
})

test('runExtractorStructured retries when an existing core evidence prop is swallowed by absent reasons', async () => {
  const { dramaId, episodeId } = seedEpisode('Wing：我要确认Black USB里的监控，不然证据会被删除。')
  createCanonicalPropAsset({
    dramaId,
    name: 'Black USB',
    type: 'evidence prop',
    description: 'Existing surveillance evidence drive.',
    prompt: 'black USB drive close-up',
    isGlobal: false,
    isCustom: false,
    source: 'test',
  })
  let attempts = 0
  let retryPrompt = ''

  const result = await runExtractorStructured({
    dramaId,
    episodeId,
    generateText: async ({ prompt }) => {
      attempts += 1
      if (attempts === 1) {
        return JSON.stringify({
          characters: [{
            name: 'Wing',
            source_quote: 'Wing：我要确认Black USB里的监控，不然证据会被删除。',
            asset_type: 'character',
            classification_reason: 'Named speaker in the scene.',
          }],
          scenes: [{
            location: 'control room',
            source_quote: 'Wing：我要确认Black USB里的监控，不然证据会被删除。',
            asset_type: 'scene',
            classification_reason: 'Concrete implied verification space.',
          }],
          props: [],
          absent_reasons: { props: 'Black USB is only mentioned in dialogue and is not directly shown.' },
        })
      }
      retryPrompt = prompt
      return JSON.stringify({
        characters: [{
          name: 'Wing',
          source_quote: 'Wing：我要确认Black USB里的监控，不然证据会被删除。',
          asset_type: 'character',
          classification_reason: 'Named speaker in the scene.',
        }],
        scenes: [{
          location: 'control room',
          source_quote: 'Wing：我要确认Black USB里的监控，不然证据会被删除。',
          asset_type: 'scene',
          classification_reason: 'Concrete implied verification space.',
        }],
        props: [{
          name: 'Black USB',
          type: 'evidence prop',
          description: 'Existing surveillance evidence drive.',
          prompt: 'black USB drive close-up',
          source_quote: '确认Black USB里的监控',
          asset_type: 'prop',
          classification_reason: 'Core evidence object being confirmed in dialogue.',
        }],
        absent_reasons: {},
      })
    },
  })

  assert.equal(attempts, 2)
  assert.match(retryPrompt, /已有核心道具/)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'prop' }).length, 1)
  assert.equal(result.extractorVerification.counts.props, 1)
})

test('runExtractorStructured uses selected text config for model calls', async () => {
  const { dramaId, episodeId } = seedEpisode('Wing enters the alley.')
  const ts = now()
  const selectedTextConfigId = Number(db.insert(schema.aiServiceConfigs).values({
    serviceType: 'text',
    provider: 'openai',
    name: 'Selected Text',
    baseUrl: 'https://selected-text.example.com/v1',
    apiKey: 'selected-key',
    model: JSON.stringify(['selected-text']),
    settings: JSON.stringify({ protocol: 'openai' }),
    isActive: true,
    createdAt: ts,
    updatedAt: ts,
  }).run().lastInsertRowid)

  const result = await runExtractorStructured({
    dramaId,
    episodeId,
    textConfigId: selectedTextConfigId,
    generateText: async ({ model, textConfig }) => {
      assert.equal(model, 'selected-text')
      assert.equal(textConfig?.id, selectedTextConfigId)
      return JSON.stringify({
        characters: [{
          name: 'Wing',
          source_quote: 'Wing enters the alley.',
          asset_type: 'character',
          classification_reason: 'Named actor in the scene.',
        }],
        scenes: [{
          location: 'alley',
          source_quote: 'Wing enters the alley.',
          asset_type: 'scene',
          classification_reason: 'Concrete location where action occurs.',
        }],
        props: [],
        absent_reasons: {
          props: 'No props appear.',
        },
      })
    },
  })

  assert.equal(result.extractorVerification.current_run_succeeded, true)
  assert.equal(result.promptSourceEvidence.text_config_id, selectedTextConfigId)
})

test('runExtractorStructured treats visible pending aliases as a successful saved asset path', async () => {
  const { dramaId, episodeId } = seedEpisode('Hanna runs through the alley.')
  createCanonicalCharacterAsset({
    dramaId,
    name: 'Hannah',
    role: 'lead',
    description: 'Existing lead.',
    appearance: 'blue coat',
    personality: 'calm',
    isGlobal: false,
    isCustom: false,
    source: 'test',
  })

  const result = await runExtractorStructured({
    dramaId,
    episodeId,
    generateText: async () => JSON.stringify({
      characters: [{
        name: 'Hanna',
        role: 'lead',
        description: 'Near-name lead in this episode.',
        appearance: 'red coat',
        personality: 'panicked',
        source_quote: 'Hanna runs through the alley.',
        asset_type: 'character',
        classification_reason: 'Named actor in the scene.',
      }],
      scenes: [],
      props: [],
      absent_reasons: {
        scenes: 'No concrete production scene asset is required in this minimal test.',
        props: 'No physical prop is mentioned or used.',
      },
    }),
  })

  const characters = listCanonicalEpisodeAssets({ episodeId, kind: 'character' }) as any[]
  assert.equal(characters.length, 1)
  assert.equal(characters[0].name, 'Hannah')
  assert.equal(characters[0].hasPendingConflict, true)
  assert.equal(characters[0].pendingConflicts[0].candidateName || characters[0].pendingConflicts[0].candidate_name, 'Hanna')
  assert.equal(result.extractorVerification.category_conclusions.characters, 'saved')
})

test('runExtractorStructured prompt includes current extractor skill schema guidance', async () => {
  const { dramaId, episodeId } = seedEpisode('A silent empty hallway is shown.')
  let promptSeen = ''

  const result = await runExtractorStructured({
    dramaId,
    episodeId,
    skillsDir: path.resolve(testDir, '../../skills'),
    generateText: async ({ prompt }) => {
      promptSeen = prompt
      return JSON.stringify({
        characters: [],
        scenes: [{
          location: 'silent empty hallway',
          source_quote: 'A silent empty hallway is shown.',
          asset_type: 'scene',
          classification_reason: 'Concrete location shown in the current episode.',
        }],
        props: [],
        absent_reasons: {
          characters: 'No character appears or is explicitly mentioned.',
          props: 'No physical prop is mentioned or used.',
        },
      })
    },
  })

  assert.match(promptSeen, /必须只输出一个 JSON 对象/)
  assert.match(promptSeen, /"characters":\[/)
  assert.match(promptSeen, /source_quote/)
  assert.match(promptSeen, /asset_type/)
  assert.match(promptSeen, /classification_reason/)
  assert.match(promptSeen, /related_character_name/)
  assert.doesNotMatch(promptSeen, /JSON 字符串数组/)
  assert.doesNotMatch(promptSeen, /basicStats/)
  assert.doesNotMatch(promptSeen, /appearancePrompt/)
  assert.equal((result.promptSourceEvidence.sources as any).skill.included, true)
})

test('runExtractorStructured retries malformed JSON before saving assets', async () => {
  const { dramaId, episodeId } = seedEpisode()
  let attempts = 0
  let retryPrompt = ''

  const result = await runExtractorStructured({
    dramaId,
    episodeId,
    generateText: async ({ prompt }) => {
      attempts += 1
      if (attempts === 1) return '{"characters":[{"name":"Wing",],'
      retryPrompt = prompt
      return JSON.stringify({
        characters: [{
          name: 'Wing',
          source_quote: 'Wing enters the alley.',
          asset_type: 'character',
          classification_reason: 'Named actor in the scene.',
        }],
        scenes: [{
          location: 'alley',
          source_quote: 'Wing enters the alley.',
          asset_type: 'scene',
          classification_reason: 'Concrete location where action occurs.',
        }],
        props: [],
        absent_reasons: { props: 'No physical prop is mentioned or used.' },
      })
    },
  })

  assert.equal(attempts, 2)
  assert.match(retryPrompt, /只输出 JSON/)
  assert.match(retryPrompt, /上次失败原因/)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'character' }).length, 1)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'scene' }).length, 1)
  assert.equal(result.extractorVerification.counts.characters, 1)
})

test('runExtractorStructured retries schema errors before saving assets', async () => {
  const { dramaId, episodeId } = seedEpisode()
  let attempts = 0
  let retryPrompt = ''

  const result = await runExtractorStructured({
    dramaId,
    episodeId,
    generateText: async ({ prompt }) => {
      attempts += 1
      if (attempts === 1) {
        return JSON.stringify({
          characters: [{
            name: 'Wing',
            source_quote: 'Wing enters the alley.',
            asset_type: 'character',
            classification_reason: 'Named actor in the scene.',
          }],
          scenes: [],
          props: [],
          absent_reasons: { props: 'No props appear.' },
        })
      }
      retryPrompt = prompt
      return JSON.stringify({
        characters: [{
          name: 'Wing',
          source_quote: 'Wing enters the alley.',
          asset_type: 'character',
          classification_reason: 'Named actor in the scene.',
        }],
        scenes: [{
          location: 'alley',
          source_quote: 'Wing enters the alley.',
          asset_type: 'scene',
          classification_reason: 'Concrete location where action occurs.',
        }],
        props: [],
        absent_reasons: { props: 'No physical prop is mentioned or used.' },
      })
    },
  })

  assert.equal(attempts, 2)
  assert.match(retryPrompt, /scenes is empty but has no absent reason/)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'character' }).length, 1)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'scene' }).length, 1)
  assert.equal(result.extractorVerification.counts.scenes, 1)
})

test('runExtractorStructured rolls back all asset categories when a later category save fails', async () => {
  const { dramaId, episodeId } = seedEpisode('Wing enters the alley and holds the Royal Seal.')
  createCanonicalCharacterAsset({
    dramaId,
    name: 'Royal Seal',
    role: 'existing character occupying this reference name',
    description: 'Reference-name conflict fixture.',
    appearance: 'formal court official',
    personality: 'silent',
    isGlobal: false,
    isCustom: false,
    source: 'test',
  })

  await assert.rejects(
    () => runExtractorStructured({
      dramaId,
      episodeId,
      generateText: async () => JSON.stringify({
        characters: [{
          name: 'Wing',
          source_quote: 'Wing enters the alley and holds the Royal Seal.',
          asset_type: 'character',
          classification_reason: 'Named actor in the scene.',
        }],
        scenes: [{
          location: 'alley',
          source_quote: 'Wing enters the alley and holds the Royal Seal.',
          asset_type: 'scene',
          classification_reason: 'Concrete location where action occurs.',
        }],
        props: [{
          name: 'Royal Seal',
          type: 'seal',
          description: 'A seal held by Wing.',
          prompt: 'royal seal prop close-up',
          source_quote: 'holds the Royal Seal',
          asset_type: 'prop',
          classification_reason: 'Physical object manipulated in the scene.',
        }],
        absent_reasons: {},
      }),
    }),
    /引用名「Royal Seal」已被角色占用/,
  )

  assert.equal(
    db.select().from(schema.characters)
      .where(eq(schema.characters.dramaId, dramaId))
      .all()
      .filter(item => item.name === 'Wing').length,
    0,
  )
  assert.equal(
    db.select().from(schema.scenes)
      .where(eq(schema.scenes.dramaId, dramaId))
      .all()
      .filter(item => item.location === 'alley').length,
    0,
  )
  assert.equal(
    db.select().from(schema.props)
      .where(eq(schema.props.dramaId, dramaId))
      .all()
      .filter(item => item.name === 'Royal Seal').length,
    0,
  )
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'character' }).length, 0)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'scene' }).length, 0)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'prop' }).length, 0)
})

test('runExtractorStructured rejects partial output before marking success', async () => {
  const { dramaId, episodeId } = seedEpisode()

  await assert.rejects(
    () => runExtractorStructured({
      dramaId,
      episodeId,
      generateText: async () => JSON.stringify({
        characters: [{
          name: 'Wing',
          source_quote: 'Wing enters the alley.',
          asset_type: 'character',
          classification_reason: 'Named actor in the scene.',
        }],
        scenes: [],
        props: [],
        absent_reasons: { props: 'No props appear.' },
      }),
    }),
    /scenes is empty but has no absent reason/,
  )

  const [episode] = db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId)).all()
  assert.equal(episode.id, episodeId)
  assert.equal(listCanonicalEpisodeAssets({ episodeId, kind: 'character' }).length, 0)
})
