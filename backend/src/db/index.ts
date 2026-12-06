import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from './schema.js'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DB_PATH = process.env.DB_PATH || path.resolve(__dirname, '../../../data/huobao_drama.db')

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true })

const sqlite = new Database(DB_PATH, { timeout: 30000 })
sqlite.pragma('journal_mode = WAL')
sqlite.pragma('busy_timeout = 30000')

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS dramas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    genre TEXT,
    style TEXT DEFAULT 'realistic',
    total_episodes INTEGER DEFAULT 1,
    total_duration INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft',
    thumbnail TEXT,
    tags TEXT,
    metadata TEXT,
    language TEXT DEFAULT 'zh',
    full_script_content TEXT,
    full_script_source_name TEXT,
    full_script_source_path TEXT,
    full_script_source_type TEXT,
    split_preview TEXT,
    split_status TEXT DEFAULT 'pending',
    split_error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS episodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    episode_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT,
    script_content TEXT,
    description TEXT,
    duration INTEGER DEFAULT 0,
    status TEXT DEFAULT 'draft',
    video_url TEXT,
    thumbnail TEXT,
    image_config_id INTEGER,
    video_config_id INTEGER,
    audio_config_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS episode_queue_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    episode_id INTEGER NOT NULL,
    task_type TEXT NOT NULL DEFAULT 'pipeline',
    status TEXT NOT NULL DEFAULT 'waiting',
    current_stage TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_episode_queue_tasks_drama_status
    ON episode_queue_tasks (drama_id, status, created_at);
  CREATE INDEX IF NOT EXISTS idx_episode_queue_tasks_episode_id
    ON episode_queue_tasks (episode_id);

  CREATE TABLE IF NOT EXISTS episode_stage_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    stage_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    input_snapshot TEXT,
    output_snapshot TEXT,
    retry_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    verification_status TEXT NOT NULL DEFAULT 'pending',
    verification_report TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_episode_stage_runs_episode_stage
    ON episode_stage_runs (episode_id, stage_type);
  CREATE INDEX IF NOT EXISTS idx_episode_stage_runs_episode_status
    ON episode_stage_runs (episode_id, status);

  CREATE TABLE IF NOT EXISTS bug_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    expected TEXT,
    actual TEXT,
    severity TEXT NOT NULL DEFAULT 'normal',
    page_url TEXT,
    route_path TEXT,
    reporter_email TEXT,
    user_agent TEXT,
    client_context TEXT,
    diagnostics TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_bug_reports_created_at
    ON bug_reports (created_at);
  CREATE INDEX IF NOT EXISTS idx_bug_reports_status
    ON bug_reports (status, created_at);

  CREATE TABLE IF NOT EXISTS characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    role TEXT,
    description TEXT,
    appearance TEXT,
    personality TEXT,
    image_prompt TEXT,
    voice_style TEXT,
    image_url TEXT,
    reference_images TEXT,
    seed_value TEXT,
    sort_order INTEGER,
	    local_path TEXT,
	    selected_image_gen_id INTEGER,
	    is_global INTEGER DEFAULT 0,
	    is_custom INTEGER DEFAULT 0,
	    voice_sample_url TEXT,
    voice_provider TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS scenes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    episode_id INTEGER,
    location TEXT NOT NULL,
    time TEXT NOT NULL,
    prompt TEXT NOT NULL,
    storyboard_count INTEGER DEFAULT 1,
    image_url TEXT,
    status TEXT DEFAULT 'pending',
	    local_path TEXT,
	    selected_image_gen_id INTEGER,
	    is_global INTEGER DEFAULT 0,
	    is_custom INTEGER DEFAULT 0,
	    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS storyboard_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    version_number INTEGER NOT NULL,
    label TEXT NOT NULL,
    source_version_id INTEGER,
    rebreak_instruction TEXT,
    locked_at TEXT,
    arrangement_status TEXT,
    arrangement_error TEXT,
    arrangement_started_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_storyboard_versions_episode_id
    ON storyboard_versions (episode_id, version_number);

  CREATE TABLE IF NOT EXISTS storyboards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    storyboard_version_id INTEGER,
    scene_id INTEGER,
    storyboard_number INTEGER NOT NULL,
    title TEXT,
    location TEXT,
    time TEXT,
    shot_type TEXT,
    angle TEXT,
    movement TEXT,
    action TEXT,
    result TEXT,
    atmosphere TEXT,
    image_prompt TEXT,
    video_prompt TEXT,
    bgm_prompt TEXT,
    sound_effect TEXT,
    dialogue TEXT,
    description TEXT,
    duration INTEGER DEFAULT 0,
    video_duration INTEGER,
    composed_image TEXT,
    first_frame_image TEXT,
    last_frame_image TEXT,
    reference_images TEXT,
    video_url TEXT,
	    selected_image_gen_id INTEGER,
	    selected_video_gen_id INTEGER,
	    marked_for_repair INTEGER DEFAULT 0,
	    repair_display_title TEXT,
	    repair_title_color TEXT,
	    repair_video_prompt TEXT,
	    repair_reference_mode TEXT,
	    repair_first_frame_url TEXT,
	    repair_last_frame_url TEXT,
	    tts_audio_url TEXT,
    subtitle_url TEXT,
    composed_video_url TEXT,
    status TEXT DEFAULT 'pending',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
	    deleted_at TEXT
	  );

	  CREATE TABLE IF NOT EXISTS segments (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    episode_id INTEGER NOT NULL,
	    storyboard_version_id INTEGER,
	    segment_number INTEGER NOT NULL,
	    title TEXT,
	    description TEXT,
	    story_context TEXT,
	    duration INTEGER DEFAULT 0,
	    video_prompt TEXT,
	    storyboard_prompt TEXT,
	    storyboard_layout TEXT,
	    storyboard_image_url TEXT,
	    selected_image_gen_id INTEGER,
	    video_url TEXT,
	    selected_video_gen_id INTEGER,
	    status TEXT DEFAULT 'pending',
	    created_at TEXT NOT NULL,
	    updated_at TEXT NOT NULL,
	    deleted_at TEXT
	  );
	  CREATE INDEX IF NOT EXISTS idx_segments_episode_version
	    ON segments (episode_id, storyboard_version_id, segment_number);

	  CREATE TABLE IF NOT EXISTS segment_storyboards (
	    segment_id INTEGER NOT NULL,
	    storyboard_id INTEGER NOT NULL,
	    position INTEGER NOT NULL,
	    created_at TEXT NOT NULL,
	    PRIMARY KEY (segment_id, storyboard_id)
	  );
	  CREATE INDEX IF NOT EXISTS idx_segment_storyboards_storyboard_id
	    ON segment_storyboards (storyboard_id);

	  CREATE TABLE IF NOT EXISTS video_prompt_compile_diagnostics (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    drama_id INTEGER NOT NULL,
	    episode_id INTEGER NOT NULL,
	    target_type TEXT NOT NULL,
	    target_id INTEGER NOT NULL,
	    storyboard_id INTEGER,
	    segment_id INTEGER,
	    custom_repair_shot_id INTEGER,
	    status TEXT NOT NULL DEFAULT 'failed',
	    error_code TEXT NOT NULL,
	    message TEXT,
	    reason TEXT,
	    stage TEXT,
	    output_length INTEGER,
	    output_hash TEXT,
	    output_head TEXT,
	    output_tail TEXT,
	    input_chars INTEGER,
	    model TEXT,
	    config_id INTEGER,
	    created_at TEXT NOT NULL
	  );
	  CREATE INDEX IF NOT EXISTS idx_video_prompt_compile_diag_target
	    ON video_prompt_compile_diagnostics (target_type, target_id, created_at);
	  CREATE INDEX IF NOT EXISTS idx_video_prompt_compile_diag_episode
	    ON video_prompt_compile_diagnostics (episode_id, created_at);

	  CREATE TABLE IF NOT EXISTS custom_repair_shots (
	    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    episode_id INTEGER NOT NULL,
	    storyboard_version_id INTEGER NOT NULL,
	    title TEXT NOT NULL,
	    description TEXT,
	    duration INTEGER DEFAULT 5,
	    video_prompt TEXT,
	    title_color TEXT,
	    reference_mode TEXT,
	    first_frame_url TEXT,
	    last_frame_url TEXT,
	    video_url TEXT,
	    selected_video_gen_id INTEGER,
	    status TEXT DEFAULT 'pending',
	    created_at TEXT NOT NULL,
	    updated_at TEXT NOT NULL,
	    deleted_at TEXT
	  );
	  CREATE INDEX IF NOT EXISTS idx_custom_repair_shots_episode_version
	    ON custom_repair_shots (episode_id, storyboard_version_id, id);

  CREATE TABLE IF NOT EXISTS episode_characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    character_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_episode_characters_episode_id
    ON episode_characters (episode_id);
  CREATE INDEX IF NOT EXISTS idx_episode_characters_character_id
    ON episode_characters (character_id);

  CREATE TABLE IF NOT EXISTS episode_scenes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    scene_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_episode_scenes_episode_id
    ON episode_scenes (episode_id);
  CREATE INDEX IF NOT EXISTS idx_episode_scenes_scene_id
    ON episode_scenes (scene_id);

  CREATE TABLE IF NOT EXISTS storyboard_characters (
    storyboard_id INTEGER NOT NULL,
    character_id INTEGER NOT NULL,
    PRIMARY KEY (storyboard_id, character_id)
  );
  CREATE INDEX IF NOT EXISTS idx_storyboard_characters_storyboard_id
    ON storyboard_characters (storyboard_id);
  CREATE INDEX IF NOT EXISTS idx_storyboard_characters_character_id
    ON storyboard_characters (character_id);

  CREATE TABLE IF NOT EXISTS episode_props (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    prop_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_episode_props_episode_prop
    ON episode_props (episode_id, prop_id);

  CREATE TABLE IF NOT EXISTS storyboard_props (
    storyboard_id INTEGER NOT NULL,
    prop_id INTEGER NOT NULL,
    PRIMARY KEY (storyboard_id, prop_id)
  );
  CREATE INDEX IF NOT EXISTS idx_storyboard_props_prop_id
    ON storyboard_props (prop_id);

  CREATE TABLE IF NOT EXISTS ai_service_configs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    service_type TEXT NOT NULL,
    provider TEXT,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL,
    encrypted_api_key TEXT,
    model TEXT,
    endpoint TEXT,
    query_endpoint TEXT,
    priority INTEGER DEFAULT 0,
    is_default INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    settings TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS ai_service_providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    display_name TEXT,
    service_type TEXT NOT NULL,
    provider TEXT NOT NULL,
    default_url TEXT,
    query_endpoint TEXT,
    api_key TEXT,
    encrypted_api_key TEXT,
    preset_models TEXT,
    description TEXT,
    is_custom INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ai_voices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    voice_id TEXT NOT NULL UNIQUE,
    voice_name TEXT NOT NULL,
    description TEXT,
    language TEXT,
    provider TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS agent_configs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_type TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    model TEXT,
    system_prompt TEXT,
    temperature REAL,
    max_tokens INTEGER,
    max_iterations INTEGER,
    is_active INTEGER DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS prompt_templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_type TEXT NOT NULL DEFAULT 'global',
    scope_id INTEGER,
    template_type TEXT NOT NULL,
    provider TEXT,
    content TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_prompt_templates_lookup
    ON prompt_templates (scope_type, scope_id, template_type, is_active);

  CREATE TABLE IF NOT EXISTS image_generations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    storyboard_id INTEGER,
    drama_id INTEGER,
    episode_id INTEGER,
	    scene_id INTEGER,
	    character_id INTEGER,
	    prop_id INTEGER,
	    target_type TEXT DEFAULT 'storyboard_legacy',
	    segment_id INTEGER,
	    image_type TEXT,
    frame_type TEXT,
    provider TEXT,
    prompt TEXT,
    negative_prompt TEXT,
    label TEXT,
    model TEXT,
    size TEXT,
    quality TEXT,
    style TEXT,
    steps INTEGER,
    cfg_scale REAL,
    seed INTEGER,
    image_url TEXT,
    minio_url TEXT,
    local_path TEXT,
    status TEXT DEFAULT 'pending',
    task_id TEXT,
    error_msg TEXT,
    width INTEGER,
    height INTEGER,
    reference_images TEXT,
    reference_snapshot TEXT,
    prompt_source_evidence TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  );

	  CREATE TABLE IF NOT EXISTS video_generations (
		    id INTEGER PRIMARY KEY AUTOINCREMENT,
		    storyboard_id INTEGER,
		    storyboard_version_id INTEGER,
		    drama_id INTEGER,
		    episode_id INTEGER,
		    pipeline_queue_task_id INTEGER,
		    target_type TEXT DEFAULT 'storyboard_legacy',
		    segment_id INTEGER,
		    custom_repair_shot_id INTEGER,
		    video_config_id INTEGER,
		    provider TEXT,
    prompt TEXT,
    model TEXT,
    image_gen_id INTEGER,
    reference_mode TEXT,
    image_url TEXT,
	    first_frame_url TEXT,
	    last_frame_url TEXT,
	    reference_image_urls TEXT,
	    reference_snapshot TEXT,
	    prompt_source_evidence TEXT,
	    duration INTEGER,
    fps REAL,
    resolution TEXT,
    aspect_ratio TEXT,
    style TEXT,
    motion_level INTEGER,
    camera_motion TEXT,
    seed INTEGER,
    video_url TEXT,
    minio_url TEXT,
    local_path TEXT,
    status TEXT DEFAULT 'pending',
    task_id TEXT,
    error_msg TEXT,
    width INTEGER,
    height INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
	    deleted_at TEXT
	  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_video_generations_processing_target
    ON video_generations (
      COALESCE(target_type, 'storyboard_legacy'),
      COALESCE(drama_id, -1),
      COALESCE(storyboard_id, -1),
      COALESCE(segment_id, -1),
      COALESCE(custom_repair_shot_id, -1)
    )
    WHERE status = 'processing';

	  CREATE TABLE IF NOT EXISTS video_merges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER,
    storyboard_version_id INTEGER,
    drama_id INTEGER,
    title TEXT,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    scenes TEXT,
    merged_url TEXT,
    duration INTEGER,
    task_id TEXT,
    error_msg TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS video_composes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    storyboard_id INTEGER NOT NULL,
    episode_id INTEGER,
    storyboard_version_id INTEGER,
    drama_id INTEGER,
    provider TEXT DEFAULT 'ffmpeg',
    model TEXT DEFAULT 'ffmpeg-compose-h264-aac',
    status TEXT DEFAULT 'pending',
    source_video_url TEXT,
    tts_audio_url TEXT,
    subtitle_url TEXT,
    composed_video_url TEXT,
    duration INTEGER,
    error_msg TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_video_composes_storyboard_id
    ON video_composes (storyboard_id, id);
  CREATE INDEX IF NOT EXISTS idx_video_composes_episode_version
    ON video_composes (episode_id, storyboard_version_id, id);

  CREATE TABLE IF NOT EXISTS props (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT,
    description TEXT,
    prompt TEXT,
    image_url TEXT,
    reference_images TEXT,
	    local_path TEXT,
	    selected_image_gen_id INTEGER,
	    is_global INTEGER DEFAULT 0,
	    is_custom INTEGER DEFAULT 0,
	    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
	    drama_id INTEGER,
	    episode_id INTEGER,
	    storyboard_id INTEGER,
	    segment_id INTEGER,
	    storyboard_num INTEGER,
    name TEXT,
    description TEXT,
    type TEXT,
    category TEXT,
    url TEXT,
    thumbnail_url TEXT,
    local_path TEXT,
    file_size INTEGER,
    mime_type TEXT,
    width INTEGER,
    height INTEGER,
    duration INTEGER,
    format TEXT,
    image_gen_id INTEGER,
    video_gen_id INTEGER,
    is_favorite INTEGER DEFAULT 0,
    view_count INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );

  CREATE TABLE IF NOT EXISTS prompt_references (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    episode_id INTEGER,
    storyboard_id INTEGER,
    segment_id INTEGER,
    custom_repair_shot_id INTEGER,
    name TEXT NOT NULL,
    description TEXT,
    type TEXT DEFAULT 'image',
    url TEXT,
    local_path TEXT,
    image_gen_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_prompt_references_drama_scope
    ON prompt_references (drama_id, episode_id, storyboard_id, segment_id, custom_repair_shot_id);

  CREATE TABLE IF NOT EXISTS asset_identities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('character', 'scene', 'prop', 'custom_reference')),
    canonical_name TEXT NOT NULL,
    reference_name TEXT,
    scope TEXT NOT NULL DEFAULT 'episode' CHECK (scope IN ('episode', 'global')),
    description TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    metadata_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_asset_identities_drama_kind
    ON asset_identities (drama_id, kind);
  CREATE INDEX IF NOT EXISTS idx_asset_identities_scope
    ON asset_identities (drama_id, scope);
  CREATE INDEX IF NOT EXISTS idx_asset_identities_reference_name_active
    ON asset_identities (drama_id, reference_name)
    WHERE deleted_at IS NULL AND reference_name IS NOT NULL AND reference_name <> '';

  CREATE TABLE IF NOT EXISTS asset_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_identity_id INTEGER NOT NULL,
    label TEXT,
    state_name TEXT,
    prompt TEXT,
    image_generation_id INTEGER,
    image_url TEXT,
    local_path TEXT,
    is_current INTEGER NOT NULL DEFAULT 0,
    metadata_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_asset_versions_identity
    ON asset_versions (asset_identity_id);
  CREATE INDEX IF NOT EXISTS idx_asset_versions_image_generation
    ON asset_versions (image_generation_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_versions_current_per_identity
    ON asset_versions (asset_identity_id)
    WHERE deleted_at IS NULL AND is_current = 1;

  CREATE TABLE IF NOT EXISTS asset_occurrences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_identity_id INTEGER NOT NULL,
    asset_version_id INTEGER,
    episode_id INTEGER,
    storyboard_id INTEGER,
    role_in_scene TEXT,
    notes TEXT,
    metadata_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_asset_occurrences_identity
    ON asset_occurrences (asset_identity_id);
  CREATE INDEX IF NOT EXISTS idx_asset_occurrences_episode
    ON asset_occurrences (episode_id);
  CREATE INDEX IF NOT EXISTS idx_asset_occurrences_storyboard
    ON asset_occurrences (storyboard_id);

  CREATE TABLE IF NOT EXISTS asset_legacy_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_identity_id INTEGER NOT NULL,
    legacy_kind TEXT NOT NULL CHECK (legacy_kind IN ('character', 'scene', 'prop', 'custom_reference')),
    legacy_id INTEGER NOT NULL,
    is_primary INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_legacy_links_legacy_row
    ON asset_legacy_links (legacy_kind, legacy_id);
  CREATE INDEX IF NOT EXISTS idx_asset_legacy_links_identity
    ON asset_legacy_links (asset_identity_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_legacy_links_primary_per_kind
    ON asset_legacy_links (asset_identity_id, legacy_kind)
    WHERE is_primary = 1;
`)

function ensureColumn(table: string, column: string, definition: string) {
  const tableExists = sqlite.prepare(
    `SELECT 1 as ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`,
  ).get(table) as { ok: number } | undefined
  if (!tableExists) return
  const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  if (!columns.some(col => col.name === column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }
}

ensureColumn('episodes', 'image_config_id', 'INTEGER')
ensureColumn('episodes', 'video_config_id', 'INTEGER')
ensureColumn('episodes', 'audio_config_id', 'INTEGER')
ensureColumn('episodes', 'video_aspect_ratio', 'TEXT')
ensureColumn('episodes', 'video_resolution', 'TEXT')
ensureColumn('episodes', 'video_fps', 'REAL')
ensureColumn('storyboards', 'storyboard_version_id', 'INTEGER')
ensureColumn('storyboards', 'video_duration', 'INTEGER')
ensureColumn('storyboards', 'selected_image_gen_id', 'INTEGER')
ensureColumn('storyboards', 'selected_video_gen_id', 'INTEGER')
ensureColumn('storyboards', 'marked_for_repair', 'INTEGER DEFAULT 0')
ensureColumn('storyboards', 'repair_display_title', 'TEXT')
ensureColumn('storyboards', 'repair_title_color', 'TEXT')
ensureColumn('storyboards', 'repair_video_prompt', 'TEXT')
ensureColumn('storyboards', 'repair_reference_mode', 'TEXT')
ensureColumn('storyboards', 'repair_first_frame_url', 'TEXT')
ensureColumn('storyboards', 'repair_last_frame_url', 'TEXT')
ensureColumn('custom_repair_shots', 'duration', 'INTEGER DEFAULT 5')
ensureColumn('storyboard_versions', 'locked_at', 'TEXT')
ensureColumn('storyboard_versions', 'arrangement_status', 'TEXT')
ensureColumn('storyboard_versions', 'arrangement_error', 'TEXT')
ensureColumn('storyboard_versions', 'arrangement_started_at', 'TEXT')
ensureColumn('video_merges', 'storyboard_version_id', 'INTEGER')
ensureColumn('segments', 'story_context', 'TEXT')
ensureColumn('dramas', 'language', "TEXT DEFAULT 'zh'")
ensureColumn('dramas', 'full_script_content', 'TEXT')
ensureColumn('dramas', 'full_script_source_name', 'TEXT')
ensureColumn('dramas', 'full_script_source_path', 'TEXT')
ensureColumn('dramas', 'full_script_source_type', 'TEXT')
ensureColumn('dramas', 'split_preview', 'TEXT')
ensureColumn('dramas', 'split_status', "TEXT DEFAULT 'pending'")
ensureColumn('dramas', 'split_error_message', 'TEXT')
ensureColumn('ai_service_providers', 'query_endpoint', 'TEXT')
ensureColumn('ai_service_providers', 'api_key', 'TEXT')
ensureColumn('ai_service_providers', 'is_custom', 'INTEGER DEFAULT 0')
ensureColumn('ai_service_configs', 'encrypted_api_key', 'TEXT')
ensureColumn('ai_service_configs', 'deleted_at', 'TEXT')
ensureColumn('ai_service_providers', 'encrypted_api_key', 'TEXT')
ensureColumn('image_generations', 'label', 'TEXT')
ensureColumn('image_generations', 'episode_id', 'INTEGER')
ensureColumn('image_generations', 'target_type', "TEXT DEFAULT 'storyboard_legacy'")
ensureColumn('image_generations', 'segment_id', 'INTEGER')
ensureColumn('image_generations', 'reference_snapshot', 'TEXT')
ensureColumn('image_generations', 'prompt_source_evidence', 'TEXT')
ensureColumn('characters', 'selected_image_gen_id', 'INTEGER')
ensureColumn('characters', 'is_global', 'INTEGER DEFAULT 0')
ensureColumn('characters', 'is_custom', 'INTEGER DEFAULT 0')
ensureColumn('characters', 'image_prompt', 'TEXT')
ensureColumn('scenes', 'selected_image_gen_id', 'INTEGER')
ensureColumn('scenes', 'is_global', 'INTEGER DEFAULT 0')
ensureColumn('scenes', 'is_custom', 'INTEGER DEFAULT 0')
ensureColumn('props', 'selected_image_gen_id', 'INTEGER')
ensureColumn('props', 'is_global', 'INTEGER DEFAULT 0')
ensureColumn('props', 'is_custom', 'INTEGER DEFAULT 0')
ensureColumn('video_generations', 'target_type', "TEXT DEFAULT 'storyboard_legacy'")
ensureColumn('video_generations', 'episode_id', 'INTEGER')
ensureColumn('video_generations', 'segment_id', 'INTEGER')
ensureColumn('video_generations', 'custom_repair_shot_id', 'INTEGER')
ensureColumn('video_generations', 'video_config_id', 'INTEGER')
ensureColumn('video_generations', 'storyboard_version_id', 'INTEGER')
ensureColumn('video_generations', 'pipeline_queue_task_id', 'INTEGER')
ensureColumn('video_generations', 'reference_snapshot', 'TEXT')
ensureColumn('video_generations', 'prompt_source_evidence', 'TEXT')
ensureColumn('assets', 'segment_id', 'INTEGER')

export const db = drizzle(sqlite, { schema })
export { schema }
export type DB = typeof db

export function closeDb() {
  sqlite.close()
}
