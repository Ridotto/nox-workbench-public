<template>
  <div class="studio" v-if="drama">
    <header class="studio-topbar">
      <div class="studio-topbar-main">
        <button class="back-btn topbar-back" @click="navigateTo(`/drama/${dramaId}`)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>
          </svg>
          返回项目
        </button>
        <div class="studio-identity">
          <h1 class="studio-title">{{ drama.title }}</h1>
          <span class="studio-episode-chip">第 {{ episodeNumber }} 集</span>
          <div class="studio-meta-row">
            <span class="studio-meta-pill">{{ currentSubStageLabel }}</span>
            <span class="studio-meta-pill is-progress">{{ pipelineProgress }}/{{ pipelineTotalStages }}</span>
            <span v-if="currentStoryboardVersionLabel" class="studio-meta-pill">{{ currentStoryboardVersionLabel }}</span>
            <span v-if="currentStoryboardVersionId" class="studio-meta-pill" :class="currentStoryboardVersionLocked ? 'is-success' : 'is-warning'">
              {{ currentStoryboardVersionLocked ? '镜头已锁定' : '镜头未锁定' }}
            </span>
            <span v-if="isHistoricalGovernanceView" class="studio-meta-pill is-warning">历史版本只读</span>
            <span class="studio-meta-inline">{{ chars.length }} 角色 · {{ sbs.length }} 镜头</span>
            <span v-if="governanceQueueLabel" class="studio-meta-pill" :class="queuePillClass">{{ governanceQueueLabel }}</span>
            <span v-if="governanceCurrentStageLabel" class="studio-meta-pill">{{ governanceCurrentStageLabel }}</span>
          </div>
        </div>
      </div>

      <div class="studio-topbar-side">
        <div class="studio-actions studio-actions-secondary">
          <div v-if="storyboardVersions.length" class="flex items-center gap-1">
            <select
              class="input"
              :value="currentStoryboardVersionNumber || ''"
              aria-label="分镜版本"
              title="分镜版本"
              style="min-width:174px"
              @change="switchStoryboardVersion(Number($event.target.value))"
            >
              <option v-for="version in storyboardVersions" :key="version.id" :value="version.version_number || version.versionNumber">
                {{ version.label }}{{ version.locked_at || version.lockedAt ? ' · 已锁定' : ' · 可编辑' }} · {{ version.storyboard_count || version.storyboardCount || 0 }} 镜头
              </option>
            </select>
          </div>
          <button
            v-if="currentStoryboardVersionId && !isHistoricalGovernanceView && !currentStoryboardVersionLocked"
            class="btn btn-sm"
            @click="lockCurrentStoryboardVersion"
          >
            锁定镜头
          </button>
          <BaseActionMenu v-if="hasAdvancedEpisodeActions" :min-width="168">
            <template #trigger>
              <button class="btn studio-action-trigger">高级操作</button>
            </template>
            <template #default="{ close }">
              <button v-if="canResumeEpisodePipeline" class="btn menu-btn" @click="close(); resumeEpisodePipeline()">恢复当前剧集</button>
              <button v-else-if="canRetryEpisodePipeline" class="btn menu-btn" @click="close(); retryEpisodePipeline()">重试当前阶段</button>
              <button v-if="canRollbackCurrentStage" class="btn menu-btn" @click="close(); rollbackCurrentStage()">回滚当前阶段</button>
              <button v-if="canReleaseEpisodeQueue" class="btn menu-btn" @click="close(); releaseEpisodeQueue()">释放队列</button>
            </template>
          </BaseActionMenu>
          <button class="btn" @click="refreshWorkbenchView">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
            刷新
          </button>
        </div>
        <div class="studio-actions studio-actions-primary">
          <button class="btn btn-primary" :title="primaryActionHint" @click="openContinueStage">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
            {{ primaryActionLabel }}
          </button>
        </div>
      </div>
    </header>

    <div class="studio-body">
    <!-- ========== LEFT SIDEBAR ========== -->
    <WorkbenchSidebar
      :sections="sidebarSections"
      :active-sub-step-key="activeSubStepKey"
      :pipeline-progress="pipelineProgress"
      :pipeline-total-stages="pipelineTotalStages"
      :sidebar-jump-steps="sidebarJumpSteps"
      @go-sub-step="goSubStep"
      @refresh="refreshWorkbenchView"
    />

    <!-- ========== MAIN CONTENT ========== -->
    <main class="main">
      <div v-if="activeSubSteps.length" class="stage-subnav">
        <button
          v-for="sub in activeSubSteps"
          :key="sub.key"
          :class="['stage-subnav-item', { active: activeSubStepKey === sub.key, done: sub.done }]"
          @click="goSubStep(sub.key)"
        >
          <span>{{ sub.label }}</span>
          <span v-if="sub.done" class="stage-subnav-dot"></span>
        </button>
      </div>
      <div v-if="workbenchStateNotice" :class="['workbench-state-notice', `is-${workbenchStateNotice.tone}`]">
        <div class="workbench-state-copy">
          <strong>{{ workbenchStateNotice.title }}</strong>
          <span>{{ workbenchStateNotice.detail }}</span>
        </div>
        <div v-if="canResumeEpisodePipeline || canRetryEpisodePipeline || canReleaseEpisodeQueue || canRollbackCurrentStage" class="workbench-state-actions">
          <button v-if="canResumeEpisodePipeline" class="btn btn-sm" @click="resumeEpisodePipeline">恢复当前剧集</button>
          <button v-else-if="canRetryEpisodePipeline" class="btn btn-sm" @click="retryEpisodePipeline">重试当前阶段</button>
          <button v-if="canRollbackCurrentStage" class="btn btn-sm" @click="rollbackCurrentStage">回滚阶段</button>
          <button v-if="canReleaseEpisodeQueue" class="btn btn-sm" @click="releaseEpisodeQueue">释放队列</button>
        </div>
      </div>

      <!-- ===== SCRIPT PANEL ===== -->
      <div v-if="panel === 'script'" class="content-panel">
        <!-- Step 0: Raw Content -->
        <div v-if="scriptStep === 0" class="step-editor">
          <div class="step-toolbar">
            <div class="toolbar-left">
              <div class="step-indicator">
                <span class="step-num">01</span>
                <span class="step-name">原始内容</span>
              </div>
            </div>
            <div class="toolbar-right">
              <span v-if="rawLen" class="char-count">{{ rawLen }} 字</span>
              <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="isSavingRaw" @click="saveRaw({ successMessage: '已保存', stayOnCurrentStep: true })">
                <Loader2 v-if="isSavingRaw" :size="11" class="animate-spin" />
                <svg v-else width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                {{ isSavingRaw ? '保存中...' : '保存' }}
              </button>
            </div>
          </div>
          <textarea
            class="fill-textarea"
            v-model="localRaw"
            :readonly="isHistoricalGovernanceView"
            placeholder="粘贴小说原文、故事大纲或分镜描述..."
          />
        </div>

        <!-- Step 1: Rewrite -->
        <div v-else-if="scriptStep === 1" class="step-editor">
          <div class="step-toolbar">
            <div class="toolbar-left">
              <div class="step-indicator">
                <span class="step-num">02</span>
                <span class="step-name">AI 改写</span>
              </div>
            </div>
            <div class="toolbar-right">
              <span v-if="scriptLen" class="char-count">{{ scriptLen }} 字</span>
              <button v-if="rawContent && !isHistoricalGovernanceView" class="btn btn-sm" :disabled="isSavingScript" @click="skipRewrite">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/><path d="M13 18l6-6-6-6"/></svg>
                跳过改写
              </button>
              <button v-if="scriptContent && !isHistoricalGovernanceView" class="btn btn-sm" @click="doRewrite" :disabled="rn || isSavingRaw">
                <Loader2 v-if="isSavingRaw || (rn && rt === 'script_rewriter')" :size="11" class="animate-spin" />
                <svg v-else width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>
                {{ isSavingRaw ? '保存中...' : '重新改写' }}
              </button>
            </div>
          </div>

          <div v-if="!scriptContent && !rn" class="step-empty">
            <div class="empty-visual">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round">
                <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>
              </svg>
            </div>
            <div class="empty-title">AI 改写为格式化剧本</div>
            <div class="empty-desc">你可以先用 AI 把原始内容整理成格式化剧本，也可以跳过这一步，直接使用原始内容继续提取角色/场景/道具。</div>
            <div class="step-empty-actions">
              <button v-if="!isHistoricalGovernanceView" class="btn btn-primary" :disabled="isSavingRaw" @click="doRewrite">
                <Loader2 v-if="isSavingRaw" :size="13" class="animate-spin" />
                <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                {{ isSavingRaw ? '保存中...' : '开始改写' }}
              </button>
              <button v-if="!isHistoricalGovernanceView" class="btn" :disabled="isSavingScript" @click="skipRewrite">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 12h14"/><path d="M13 18l6-6-6-6"/></svg>
                跳过改写
              </button>
            </div>
          </div>
          <div v-else-if="rn && rt === 'script_rewriter'" class="step-loading">
            <Loader2 :size="24" class="animate-spin" style="color:var(--accent)" />
            <div class="loading-text">正在改写剧本...</div>
          </div>
          <textarea v-else class="fill-textarea" v-model="localScript" :readonly="isHistoricalGovernanceView" placeholder="格式化剧本内容..." />
        </div>

        <!-- Step 2: Extract -->
        <div v-else-if="scriptStep === 2" class="step-editor">
          <div class="step-toolbar">
            <div class="toolbar-left">
              <div class="step-indicator">
                <span class="step-num">03</span>
                <span class="step-name">提取角色/场景/道具</span>
              </div>
            </div>
            <div class="toolbar-right">
              <BaseSelect
                v-model="activeExtractTextConfigId"
                :options="textConfigOptions"
                placeholder="文本模型"
                searchable
                style="width:240px"
                :disabled="isHistoricalGovernanceView || rn || isSavingScript"
              />
              <span v-if="chars.length || scenes.length || propsList.length" class="char-count">{{ chars.length }} 角色 · {{ scenes.length }} 场景 · {{ propsList.length }} 道具</span>
              <button v-if="(chars.length || scenes.length || propsList.length) && !isHistoricalGovernanceView" class="btn btn-sm" @click="doExtract" :disabled="rn || isSavingScript">
                <Loader2 v-if="isSavingScript || (rn && rt === 'extractor')" :size="11" class="animate-spin" />
                <svg v-else width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                {{ isSavingScript ? '保存中...' : '重新提取' }}
              </button>
            </div>
          </div>

          <div v-if="!(chars.length || scenes.length || propsList.length) && !rn" class="step-empty">
            <div class="empty-visual">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </div>
            <div class="empty-title">从剧本提取角色/场景/道具</div>
            <div class="empty-desc">AI 自动分析剧本，提取角色、场景和道具；同名/别名无冲突则复用，形象状态冲突进入待处理</div>
            <button v-if="!isHistoricalGovernanceView" class="btn btn-primary" :disabled="isSavingScript" @click="doExtract">
              <Loader2 v-if="isSavingScript" :size="13" class="animate-spin" />
              <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
              {{ isSavingScript ? '保存中...' : '开始提取' }}
            </button>
          </div>
          <div v-else-if="rn && rt === 'extractor'" class="step-loading">
            <Loader2 :size="24" class="animate-spin" style="color:var(--accent)" />
            <div class="loading-text">正在提取角色/场景/道具...</div>
          </div>
          <div v-else class="extract-stage">
            <aside class="card extract-summary">
              <div class="extract-summary-kicker">Extraction Board</div>
              <div class="extract-summary-title">角色/场景/道具结果</div>
              <div class="extract-summary-desc">从剧本里提取出的角色、场景和道具已经入库。这里先确认命名、定位和描述是否可直接进入后续制作。</div>
              <div class="extract-summary-stats">
                <div class="extract-summary-stat">
                  <span>角色</span>
                  <strong>{{ chars.length }}</strong>
                </div>
                <div class="extract-summary-stat">
                  <span>场景</span>
                  <strong>{{ scenes.length }}</strong>
                </div>
                <div class="extract-summary-stat">
                  <span>道具</span>
                  <strong>{{ propsList.length }}</strong>
                </div>
              </div>
              <div class="extract-summary-note">如果角色描述过于简短，后续分配音色和生成形象时建议先补充人物特征。</div>
            </aside>

            <div class="card extract-card">
              <div class="extract-card-head">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                <span>角色</span>
                <span class="tag tag-accent">{{ chars.length }}</span>
              </div>
              <div class="extract-list">
                <div v-for="c in chars" :key="c.id" class="extract-row">
                  <div class="char-avatar">{{ c.name?.[0] || '?' }}</div>
                  <div class="extract-info">
                    <div class="extract-name-row">
                      <div class="extract-name">{{ c.name }}</div>
                      <span class="tag">{{ c.role || '角色' }}</span>
                    </div>
                    <div class="extract-meta wrap">{{ c.description || c.appearance || c.personality || '暂无描述' }}</div>
                  </div>
                </div>
              </div>
            </div>

            <div class="card extract-card" v-if="scenes.length">
              <div class="extract-card-head">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                <span>场景</span>
                <span class="tag tag-accent">{{ scenes.length }}</span>
              </div>
              <div class="extract-list">
                <div v-for="s in scenes" :key="s.id" class="extract-row">
                  <div class="scene-icon">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                  </div>
                  <div class="extract-info">
                    <div class="extract-name-row">
                      <div class="extract-name">{{ s.location }}</div>
                      <span v-if="s.time" class="tag">{{ s.time }}</span>
                    </div>
                    <div class="extract-meta wrap">{{ s.description || s.time || '等待补充场景描述' }}</div>
                  </div>
                </div>
              </div>
            </div>

            <div class="card extract-card" v-if="propsList.length">
              <div class="extract-card-head">
                <Package :size="14" />
                <span>道具</span>
                <span class="tag tag-accent">{{ propsList.length }}</span>
              </div>
              <div class="extract-list">
                <div v-for="p in propsList" :key="p.id" class="extract-row">
                  <div class="scene-icon">
                    <Package :size="12" />
                  </div>
                  <div class="extract-info">
                    <div class="extract-name-row">
                      <div class="extract-name">{{ p.name }}</div>
                      <span v-if="p.type" class="tag">{{ p.type }}</span>
                    </div>
                    <div class="extract-meta wrap">{{ p.description || p.prompt || '等待补充道具描述' }}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Step 3: Voice Assignment -->
        <div v-else-if="scriptStep === 3" class="step-editor">
          <div class="step-toolbar">
            <div class="toolbar-left">
              <div class="step-indicator">
                <span class="step-num">04</span>
                <span class="step-name">分配音色</span>
              </div>
            </div>
            <div class="toolbar-right">
              <span v-if="charsVoiced" class="char-count">{{ charsVoiced }}/{{ chars.length }} 已分配</span>
              <span v-if="voiceSampleCount" class="char-count">{{ voiceSampleCount }}/{{ charsVoiced }} 试听文件</span>
              <button v-if="charsVoiced && !isHistoricalGovernanceView" class="btn btn-sm" @click="doVoice" :disabled="rn">
                <Loader2 v-if="rn && rt === 'voice_assigner'" :size="11" class="animate-spin" />
                <svg v-else width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>
                重新分配
              </button>
              <button
                v-if="charsVoiced && !isHistoricalGovernanceView"
                class="btn btn-sm"
                :disabled="audioGenerationBlocked"
                :title="audioGenerationDisabledReason"
                @click="batchGenSamples"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19 5v14"/></svg>
                生成试听文件
              </button>
              <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="skipVoiceStep">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/><path d="M13 18l6-6-6-6"/></svg>
                暂时跳过
              </button>
            </div>
          </div>

          <div v-if="!charsVoiced && !rn" class="step-empty">
            <div class="empty-visual">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>
            </div>
            <div class="empty-title">为角色分配合适的音色</div>
            <div class="empty-desc">这一步现在是可选项。如果你想直接进入分镜和视频制作，可以先跳过，后面再回来补音色与配音。</div>
            <div class="step-empty-actions">
              <button v-if="!isHistoricalGovernanceView" class="btn btn-primary" @click="doVoice">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                AI 自动分配
              </button>
              <button v-if="!isHistoricalGovernanceView" class="btn" @click="skipVoiceStep">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 12h14"/><path d="M13 18l6-6-6-6"/></svg>
                跳过，先做分镜
              </button>
            </div>
          </div>
          <div v-else-if="rn && rt === 'voice_assigner'" class="step-loading">
            <Loader2 :size="24" class="animate-spin" style="color:var(--accent)" />
            <div class="loading-text">正在分配音色...</div>
          </div>
          <div v-else class="voice-stage">
            <aside class="card voice-stage-panel">
              <div class="voice-stage-kicker">Voice Casting</div>
              <div class="voice-stage-title">角色声音分配台</div>
              <div class="voice-stage-desc">先为每个角色选择合适音色，再生成试听。音色标签会帮助你快速区分旁白、主角、反派和配角的表达方向。</div>
              <div class="voice-stage-stats">
                <div class="voice-stage-stat">
                  <span class="voice-stage-stat-label">已分配</span>
                  <strong>{{ charsVoiced }}/{{ chars.length }}</strong>
                </div>
                <div class="voice-stage-stat">
                  <span class="voice-stage-stat-label">试听文件</span>
                  <strong>{{ voiceSampleCount }}/{{ charsVoiced }}</strong>
                </div>
              </div>
              <div class="voice-library-meta">
                <span>音色库</span>
                <span>{{ voiceProfiles.length }} 条</span>
              </div>
              <div class="voice-library">
                <div v-for="voice in voiceProfiles" :key="voice.id" class="voice-library-item">
                  <div class="voice-library-head">
                    <span class="voice-library-name">{{ voice.label }}</span>
                    <span class="tag">{{ voice.gender }}</span>
                  </div>
                  <div class="voice-library-traits">{{ voice.traits }}</div>
                  <div class="voice-library-fit">{{ voice.suitable }}</div>
                </div>
              </div>
            </aside>

            <div class="voice-grid">
              <div v-for="c in chars" :key="c.id" class="card voice-card">
                <div class="voice-card-head">
                  <div class="voice-char">
                    <div class="char-avatar lg">{{ c.name?.[0] || '?' }}</div>
                    <div class="voice-name">
                      <div class="voice-name-row">
                        <div class="extract-name">{{ c.name }}</div>
                        <span class="tag" :class="(c.voice_style || c.voiceStyle) ? 'tag-success' : ''">{{ (c.voice_style || c.voiceStyle) ? '已分配' : '待分配' }}</span>
                      </div>
                      <div class="extract-meta">{{ c.role || '角色' }}</div>
                    </div>
                  </div>
                </div>

                <div class="voice-card-copy">
                  <div class="voice-card-text">{{ c.description || c.personality || c.appearance || '暂无角色描述，可根据人物定位手动挑选音色。' }}</div>
                </div>

                <div class="voice-select-block">
                  <span class="voice-block-label">选择音色</span>
                  <BaseSelect
                    :model-value="c.voice_style || c.voiceStyle || ''"
                    :options="voiceSelectOptions"
                    placeholder="选择音色"
                    searchable
                    style="width:100%"
                    :disabled="isHistoricalGovernanceView"
                    @update:model-value="updateCharVoice(c.id, $event)"
                  />
                </div>

                <div v-if="getVoiceProfile(c.voice_style || c.voiceStyle)" class="voice-profile-card">
                  <div class="voice-profile-head">
                    <span class="voice-profile-name">{{ getVoiceProfile(c.voice_style || c.voiceStyle)?.label }}</span>
                    <span class="tag">{{ getVoiceProfile(c.voice_style || c.voiceStyle)?.gender }}</span>
                  </div>
                  <div class="voice-profile-traits">{{ getVoiceProfile(c.voice_style || c.voiceStyle)?.traits }}</div>
                  <div class="voice-profile-fit">{{ getVoiceProfile(c.voice_style || c.voiceStyle)?.suitable }}</div>
                </div>

                <div class="voice-actions-row">
                  <button
                    v-if="!isHistoricalGovernanceView"
                    class="btn btn-sm"
                    :disabled="!(c.voice_style || c.voiceStyle) || audioGenerationBlocked"
                    :title="voiceSampleDisabledReason(c)"
                    @click="genSample(c.id)"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
                    {{ (c.voice_sample_url || c.voiceSampleUrl) ? '重新试听' : '生成试听' }}
                  </button>
                  <span class="dim" style="font-size:11px">{{ (c.voice_sample_url || c.voiceSampleUrl) ? '已生成声音样本，可直接播放' : '生成后可快速确认角色声音' }}</span>
                </div>

                <div v-if="c.voice_sample_url || c.voiceSampleUrl" class="voice-player">
                  <audio :src="'/' + (c.voice_sample_url || c.voiceSampleUrl)" controls preload="none" />
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Step 4: Storyboard -->
        <div v-else-if="scriptStep === 4" class="step-editor">
          <div class="step-toolbar">
            <div class="toolbar-left">
              <div class="step-indicator">
                <span class="step-num">05</span>
                <span class="step-name">分镜列表</span>
              </div>
              <div v-if="sbs.length" class="storyboard-view-toggle">
                <button
                  type="button"
                  :class="['storyboard-view-toggle-btn', storyboardViewMode === 'overview' && 'active']"
                  @click="storyboardViewMode = 'overview'"
                >总表</button>
                <button
                  type="button"
                  :class="['storyboard-view-toggle-btn', storyboardViewMode === 'detail' && 'active']"
                  @click="storyboardViewMode = 'detail'"
                >单镜头</button>
                <button
                  type="button"
                  :class="['storyboard-view-toggle-btn', storyboardViewMode === 'grouping' && 'active']"
                  @click="storyboardViewMode = 'grouping'"
                >片段分组</button>
              </div>
            </div>
            <div class="toolbar-right">
              <BaseSelect
                v-model="activeStoryboardTextConfigId"
                :options="textConfigOptions"
                placeholder="文本模型"
                searchable
                style="width:240px"
                :disabled="isHistoricalGovernanceView || rn || isStoryboardBreaking || currentStoryboardVersionLocked"
              />
              <span v-if="currentStoryboardVersionLabel" class="tag">{{ currentStoryboardVersionLabel }}</span>
              <span v-if="sbs.length" class="char-count">{{ sbs.length }} 镜头 · {{ totalDuration }}s</span>
              <button v-if="sbs.length && !isHistoricalGovernanceView" class="btn btn-sm" :disabled="currentStoryboardVersionLocked" @click="addShot">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                添加
              </button>
              <template v-if="!sbs.length">
                <span class="locked-config">视频模型 · {{ lockedVideoConfigLabel }}</span>
              </template>
              <button v-if="!sbs.length && !isHistoricalGovernanceView" class="btn btn-sm" :disabled="rn || isStoryboardBreaking || currentStoryboardVersionLocked" @click="ensureStoryboardUnlockedForEdit() && doBreakdown()">
                <Loader2 v-if="isStoryboardBreaking" :size="11" class="animate-spin" />
                <svg v-else width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                AI 拆解分镜
              </button>
              <BaseActionMenu v-else-if="sbs.length" :min-width="236">
                <template #trigger>
                  <button class="btn btn-sm" :disabled="rn || isStoryboardBreaking">
                    <Loader2 v-if="isStoryboardBreaking" :size="11" class="animate-spin" />
                    <svg v-else width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
                    新建版本
                  </button>
                </template>
                <template #default="{ close }">
                  <button class="btn btn-sm menu-btn version-menu-btn" @click="close(); duplicateCurrentStoryboardVersion()">
                    <span>复制这版手动改</span>
                    <small>不调用 AI，原版保留</small>
                  </button>
                  <button class="btn btn-sm menu-btn version-menu-btn" @click="close(); openRebreakDialog('optimize_from_version')">
                    <span>AI 优化这版</span>
                    <small>参考这版，按要求生成新版本</small>
                  </button>
                  <button class="btn btn-sm menu-btn version-menu-btn" @click="close(); openRebreakDialog('full_rebreak_from_script')">
                    <span>从剧本重新拆</span>
                    <small>不参考当前镜头结构</small>
                  </button>
                </template>
              </BaseActionMenu>
            </div>
          </div>

          <div v-if="sbs.length && storyboardViewMode === 'overview'" class="storyboard-overview">
            <div class="storyboard-overview-head">
              <div>
                <div class="storyboard-overview-title">分镜总表</div>
                <div class="storyboard-overview-sub">先扫完整集节奏、场景、人物和明显缺口，再点进单镜头细调。</div>
              </div>
              <div class="storyboard-overview-stats">
                <span class="tag mono">{{ sbs.length }} 镜头</span>
                <span class="tag mono">{{ totalDuration }}s</span>
              </div>
            </div>
            <div class="storyboard-table-shell">
              <table class="storyboard-table">
                <thead>
                  <tr>
                    <th class="col-shot-num">镜头号</th>
                    <th class="col-shot-duration">时长</th>
                    <th class="col-shot-type">景别</th>
                    <th>画面描述</th>
                    <th class="col-shot-context">场景 / 人物</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="row in storyboardOverviewRows"
                    :key="row.id"
                    :class="['storyboard-table-row', selectedSb?.id === row.id && 'active']"
                    @click="openStoryboardDetail(row.storyboard)"
                  >
                    <td class="col-shot-num">
                      <span class="storyboard-table-num">#{{ row.number }}</span>
                    </td>
                    <td class="col-shot-duration">
                      <span class="storyboard-table-chip">{{ row.duration }}s</span>
                    </td>
                    <td class="col-shot-type">
                      <span class="storyboard-table-chip is-muted">{{ row.shotType }}</span>
                    </td>
                    <td>
                      <div class="storyboard-table-main">
                        <strong>{{ row.title }}</strong>
                        <span class="storyboard-table-summary">{{ row.summary }}</span>
                      </div>
                    </td>
                    <td class="col-shot-context">
                      <div class="storyboard-context-cell">
                        <div class="storyboard-context-row">
                          <span class="storyboard-context-label">场景</span>
                          <span :class="['storyboard-table-text', row.sceneMissing && 'is-missing']">{{ row.scene }}</span>
                        </div>
                        <div class="storyboard-context-row">
                          <span class="storyboard-context-label">人物</span>
                          <span :class="['storyboard-table-text', !row.characters.length && 'is-missing']">{{ row.characters.length ? row.characters.join(' / ') : '未绑定角色' }}</span>
                        </div>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div v-else-if="sbs.length && storyboardViewMode === 'grouping'" class="storyboard-grouping">
            <div class="storyboard-grouping-head">
              <div>
                <div class="storyboard-overview-title">片段分组</div>
                <div class="storyboard-overview-sub">在分镜顺序里选择连续镜头成组；保存后会同步到片段生产页。</div>
              </div>
              <div class="storyboard-overview-stats">
                <span class="tag mono">{{ segmentGroupingGroups.length }} 片段</span>
                <span class="tag mono">{{ sbs.length }} 镜头</span>
                <span class="tag mono">{{ totalDuration }}s</span>
                <span v-if="segmentGroupingDirty" class="tag tag-warning">有未保存分组</span>
              </div>
            </div>
            <div v-if="segmentGroupingNotice" class="storyboard-grouping-notice" :class="{ 'is-error': segmentGroupingValidationMessage }">
              {{ segmentGroupingNotice }}
            </div>
            <div class="storyboard-grouping-body">
              <div class="storyboard-grouping-table-card">
                <div class="segment-grouping-table-head">
                  <div>
                    <strong>分组总表</strong>
                    <span>单选镜头可单独成片段；点击起点和终点可选择连续镜头组成一段。</span>
                  </div>
                  <div class="segment-grouping-toolbar">
                    <span>{{ segmentGroupingSelectionText }}</span>
                    <button class="btn btn-sm" :disabled="!canApplySegmentGroupingSelection" @click="setSegmentGroupingSelectionAsGroup">{{ segmentGroupingPrimaryActionLabel }}</button>
                    <button class="btn btn-sm" :disabled="!hasSegmentGroupingSelection" @click="clearSegmentGroupingSelection">清除选择</button>
                    <button class="btn btn-sm" :disabled="!canResetSegmentGroupingToDefault" title="按当前时长规则重新生成默认片段分组，不会自动保存" @click="resetSegmentGroupingToDefault">恢复默认分组</button>
                    <button class="btn btn-sm" :disabled="!canUndoSegmentGroupingChange" :title="segmentGroupingUndoTitle" @click="undoSegmentGroupingChange">撤销</button>
                    <button
                      v-if="!isHistoricalGovernanceView"
                      class="btn btn-sm btn-primary"
                      :disabled="segmentsLoading || segmentArrangementPending || !!segmentGroupingValidationMessage || !segmentGroupingDirty"
                      :title="segmentGroupingValidationMessage || segmentGroupingSaveDisabledReason"
                      @click="saveSegmentGroupingDraft"
                    >
                      {{ segmentsLoading || segmentArrangementPending ? '保存中...' : '保存片段分组' }}
                    </button>
                  </div>
                </div>
                <div v-if="segmentGroupingExistingOutputText" class="segment-grouping-output-warning">
                  {{ segmentGroupingExistingOutputText }}
                </div>
                <div class="storyboard-table-shell segment-grouping-table-shell">
                  <table class="storyboard-table segment-grouping-table">
                    <thead>
                      <tr>
                        <th class="col-group-select">选择</th>
                        <th class="col-group-segment">片段</th>
                        <th class="col-shot-num">镜头号</th>
                        <th class="col-shot-duration">时长</th>
                        <th class="col-shot-type">景别</th>
                        <th>画面描述</th>
                        <th class="col-shot-context">场景 / 人物</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr
                        v-for="(row, index) in segmentGroupingShotRows"
                        :key="row.id"
                        :class="[
                          'storyboard-table-row',
                          'segment-grouping-row',
                          `tone-${row.tone}`,
                          row.selected && 'is-selected',
                          row.anchor && 'is-anchor',
                          row.groupWarning && 'has-duration-warning',
                        ]"
                        @click="selectSegmentGroupingShot(row.storyboard)"
                      >
                        <td class="col-group-select">
                          <span :class="['segment-row-check', row.selected && 'checked']" />
                        </td>
                        <td class="col-group-segment">
                          <div class="segment-row-segment-cell">
                            <span :class="['segment-row-badge', `tone-${row.tone}`, row.groupWarning && 'is-warning']" :title="row.groupWarning || '当前片段'">{{ row.groupLabel }}</span>
                            <span v-if="row.groupWarning" class="segment-row-warning">{{ row.groupWarning }}</span>
                          </div>
                        </td>
                        <td class="col-shot-num">
                          <span class="storyboard-table-num">#{{ row.number }}</span>
                        </td>
                        <td class="col-shot-duration">
                          <span class="storyboard-table-chip">{{ row.duration }}s</span>
                        </td>
                        <td class="col-shot-type">
                          <span class="storyboard-table-chip is-muted">{{ row.shotType }}</span>
                        </td>
                        <td>
                          <div class="storyboard-table-main">
                            <strong>{{ row.title }}</strong>
                            <span class="storyboard-table-summary">{{ row.summary }}</span>
                          </div>
                        </td>
                        <td class="col-shot-context">
                          <div class="storyboard-context-cell">
                            <div class="storyboard-context-row">
                              <span class="storyboard-context-label">场景</span>
                              <span :class="['storyboard-table-text', row.sceneMissing && 'is-missing']">{{ row.scene }}</span>
                            </div>
                            <div class="storyboard-context-row">
                              <span class="storyboard-context-label">人物</span>
                              <span :class="['storyboard-table-text', !row.characters.length && 'is-missing']">{{ row.characters.length ? row.characters.join(' / ') : '未绑定角色' }}</span>
                            </div>
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>

          <div v-else-if="sbs.length" class="split-layout">
            <!-- Shot List -->
            <div class="shot-list">
              <div class="shot-list-head">
                <div>
                  <div class="shot-list-title">镜头序列</div>
                  <div class="shot-list-sub">按镜头顺序检查内容与素材状态</div>
                </div>
                <div class="shot-list-head-meta">
                  <span v-if="isSavingShotOrder" class="tag">保存顺序中...</span>
                  <span class="tag mono">{{ totalDuration }}s</span>
                </div>
              </div>
              <div class="shot-list-body">
                <div
                  v-for="(sb, i) in sbs"
                  :key="sb.id"
                  :class="[
                    'shot-item',
                    {
                      active: selectedSb?.id === sb.id,
                      'is-dragging': draggingShotId === sb.id,
                      'drop-before': shotDropHint.id === sb.id && shotDropHint.position === 'before',
                      'drop-after': shotDropHint.id === sb.id && shotDropHint.position === 'after',
                    },
                  ]"
                  :draggable="!isSavingShotOrder && !isHistoricalGovernanceView && !currentStoryboardVersionLocked"
                  @click="selectedSb = sb"
                  @dragstart="onShotDragStart(sb, $event)"
                  @dragover="onShotDragOver(sb, $event)"
                  @drop="onShotDrop(sb, $event)"
                  @dragend="resetShotDragState"
                >
                  <div class="shot-item-header">
                    <div class="shot-grab" title="拖动调整顺序">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
                        <circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/>
                        <circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/>
                        <circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>
                      </svg>
                    </div>
                    <div class="shot-num">#{{ String(i+1).padStart(2,'0') }}</div>
                    <span v-if="sb.title" class="shot-title-chip">{{ sb.title }}</span>
                    <span class="tag" style="font-size:10px">{{ sb.shot_type || sb.shotType || '—' }}</span>
                    <span v-if="getStoryboardCharacterIds(sb).length" class="tag" style="font-size:10px">{{ getStoryboardCharacterIds(sb).length }} 角色</span>
                    <div class="shot-status">
                      <div v-if="sb.imageUrl || sb.composedImage || sb.firstFrameImage" class="shot-dot has-img" title="已生成图片"></div>
                      <div v-if="sb.videoUrl || sb.composedVideoUrl" class="shot-dot has-video" title="已有视频或配音字幕合成视频"></div>
                      <div v-if="sb.dialogue" class="shot-dot has-dialogue" title="有对白"></div>
                    </div>
                  </div>
                  <div class="shot-body">
                    <div class="shot-desc">{{ sb.description || sb.title || '无描述' }}</div>
                  </div>
                  <div class="shot-meta">
                    <span class="mono dim" style="font-size:10px">{{ sb.duration || 10 }}s</span>
                    <span v-if="sb.location" class="shot-location">{{ sb.location }}</span>
                    <span v-if="getStoryboardCharacterNames(sb).length" class="shot-location">{{ getStoryboardCharacterNames(sb).join(' / ') }}</span>
                    <span v-if="sb.dialogue" class="shot-dialogue">{{ sb.dialogue }}</span>
                  </div>
                </div>
              </div>
            </div>

            <!-- Detail Panel -->
            <div class="detail-panel" v-if="selectedSb">
                <div class="detail-head">
                  <div class="detail-head-copy">
                    <span class="detail-head-title">镜头 #{{ sbs.indexOf(selectedSb) + 1 }}</span>
                  <span class="detail-head-sub">{{ selectedSb.title || `镜头 ${sbs.indexOf(selectedSb) + 1}` }}</span>
                  <div class="shot-anchor-inline">
                    <label>
                      <span>景别</span>
                      <input
                        list="shot-type-list"
                        :value="selectedSb.shot_type || selectedSb.shotType || ''"
                        placeholder="未设置"
                        :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                        @change="updateField(selectedSb, 'shot_type', $event.target.value)"
                      />
                    </label>
                    <label>
                      <span>角度</span>
                      <input
                        list="shot-angle-list"
                        :value="selectedSb.angle || ''"
                        placeholder="未设置"
                        :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                        @change="updateField(selectedSb, 'angle', $event.target.value)"
                      />
                    </label>
                    <label>
                      <span>运镜</span>
                      <input
                        list="shot-movement-list"
                        :value="selectedSb.movement || ''"
                        placeholder="未设置"
                        :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                        @change="updateField(selectedSb, 'movement', $event.target.value)"
                      />
                    </label>
                  </div>
                  <datalist id="shot-type-list">
                    <option v-for="t in shotTypes" :key="t" :value="t" />
                  </datalist>
                  <datalist id="shot-angle-list">
                    <option v-for="t in shotAngles" :key="t" :value="t" />
                  </datalist>
                  <datalist id="shot-movement-list">
                    <option v-for="t in shotMovements" :key="t" :value="t" />
                  </datalist>
                  </div>
                  <label class="shot-duration-inline" title="调整片段时长">
                    <input
                      :value="selectedSb.duration || 10"
                      type="number"
                      :min="shotDurationMin"
                      :max="shotDurationMax"
                      :disabled="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                      @blur="updateShotDuration(selectedSb, $event)"
                      @change="updateShotDuration(selectedSb, $event)"
                    />
                    <span>s</span>
                  </label>
                  <button
                    v-if="!isHistoricalGovernanceView && !currentStoryboardVersionLocked && shotFieldUndo && shotFieldUndo.storyboardId === selectedSb.id"
                    class="btn btn-sm ml-8"
                    @click="undoLastShotFieldEdit"
                  >撤销编辑</button>
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm ml-8" :disabled="currentStoryboardVersionLocked" @click="refineStoryboard(selectedSb)">AI 微调</button>
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-ghost btn-icon ml-auto" :disabled="currentStoryboardVersionLocked" style="color:var(--error)" @click="deleteShot(selectedSb)">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
                  </button>
              </div>
              <div class="detail-body">
                <div class="detail-hero">
                  <div class="detail-hero-copy">
                    <div class="detail-hero-label">画面描述</div>
                    <textarea
                      :value="selectedSb.description || ''"
                      class="textarea detail-hero-textarea"
                      rows="4"
                      :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                      @blur="updateField(selectedSb, 'description', $event.target.value)"
                      placeholder="描述画面内容..."
                    />
                    <div class="detail-status-row">
                      <span class="tag">{{ getSceneName(selectedSb) }}</span>
                      <span v-if="hasStoryboardImage(selectedSb)" class="tag tag-success">旧镜头图只读</span>
                      <span class="tag" :class="hasVid(selectedSb) ? 'tag-success' : ''">视频 {{ hasVid(selectedSb) ? '已生成' : '待生成' }}</span>
                    </div>
                  </div>
                  <div class="detail-preview-grid">
                    <div class="detail-preview-card">
                      <div class="detail-preview-head">
                        <div class="detail-preview-title">旧镜头图</div>
                        <span class="tag">只读历史</span>
                      </div>
                      <div class="detail-preview-media">
                        <img
                          v-if="getStoryboardImage(selectedSb)"
                          :src="assetImageSrc(getStoryboardImage(selectedSb))"
                          class="previewable-image"
                          @click.stop="openImageViewer(assetImageSrc(getStoryboardImage(selectedSb)), storyboardImageViewerTitle(selectedSb))"
                        />
                        <div v-else class="detail-preview-empty">新流程使用片段故事板</div>
                      </div>
                    </div>
                  </div>
                </div>
                <div class="detail-section">
                  <div class="detail-section-head">
                    <span class="detail-section-title">参考包</span>
                    <span class="detail-section-copy">当前镜头绑定的人物、场景、道具会进入后续片段的默认参考池。</span>
                  </div>
                  <div class="reference-type-grid">
                    <div class="reference-type-column">
                      <div class="reference-type-title">基础</div>
                      <label class="field">
                        <span class="field-label">标题</span>
                        <input :value="selectedSb.title || ''" class="input"
                          :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                          @blur="updateField(selectedSb, 'title', $event.target.value)" placeholder="如：雪地逼近" />
                      </label>
                    </div>
                    <div class="reference-type-column">
                      <div class="reference-type-title">场景</div>
                      <label class="field">
                        <span class="field-label">主场景</span>
                        <select class="input" :value="selectedSb.scene_id || selectedSb.sceneId || ''"
                          :disabled="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                          @change="updateField(selectedSb, 'scene_id', $event.target.value ? Number($event.target.value) : null)">
                          <option value="">未绑定场景</option>
                          <option v-for="scene in scenes" :key="scene.id" :value="scene.id">
                            {{ scene.location }} · {{ scene.time || '未设时间' }}
                          </option>
                        </select>
                      </label>
                      <label class="field">
                        <span class="field-label">默认地点</span>
                        <input :value="selectedSb.location || ''" class="input"
                          :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                          @blur="updateField(selectedSb, 'location', $event.target.value)" placeholder="可选默认地点" />
                      </label>
                      <label class="field">
                        <span class="field-label">默认时间</span>
                        <input :value="selectedSb.time || ''" class="input"
                          :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                          @blur="updateField(selectedSb, 'time', $event.target.value)" placeholder="可选默认时间" />
                      </label>
                    </div>
                    <div class="reference-type-column">
                      <div class="reference-type-title">人物 · 已绑 {{ getStoryboardCharacterIds(selectedSb).length }}</div>
                      <div class="role-pills">
                        <button
                          v-for="char in storyboardCharactersForBinding(selectedSb)"
                          :key="char.id"
                          type="button"
                          :disabled="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                          :class="['role-pill', { active: isStoryboardCharacterSelected(selectedSb, char.id) }]"
                          @click="toggleStoryboardCharacter(selectedSb, char.id)"
                        >
                          {{ char.name }}
                        </button>
                        <span v-if="!chars.length" class="dim" style="font-size:12px">当前集还没有角色</span>
                      </div>
                    </div>
                    <div class="reference-type-column">
                      <div class="reference-type-title">道具 · 已绑 {{ getStoryboardPropIds(selectedSb).length }}</div>
                      <div class="role-pills">
                        <button
                          v-for="prop in storyboardPropsForBinding(selectedSb)"
                          :key="prop.id"
                          type="button"
                          :disabled="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                          :class="['role-pill', { active: isStoryboardPropSelected(selectedSb, prop.id) }]"
                          @click="toggleStoryboardProp(selectedSb, prop.id)"
                        >
                          {{ prop.name }}
                        </button>
                        <span v-if="!propsList.length" class="dim" style="font-size:12px">当前集还没有道具</span>
                      </div>
                    </div>
                  </div>
                  <div class="prompt-ref-chips">
                    <span v-for="asset in buildStoryboardReferencePool(selectedSb)" :key="`${asset.kind}:${asset.id}`" class="tag mono">
                      @{{ asset.refName }}
                    </span>
                    <span v-if="!buildStoryboardReferencePool(selectedSb).length" class="dim" style="font-size:12px">当前镜头还没有可引用资产</span>
                  </div>
                </div>
                <div class="detail-section">
                  <div class="detail-section-head">
                    <span class="detail-section-title">镜头内容</span>
                    <span class="detail-section-copy">这里描述当前镜头真正发生什么，锁定后会进入片段分组和片段视频生产。</span>
                  </div>
                  <div class="field-grid field-grid-2">
                    <label class="field">
                      <span class="field-label">动作</span>
                      <textarea :value="selectedSb.action || ''" class="textarea" rows="3"
                        :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                        @blur="updateField(selectedSb, 'action', $event.target.value)" placeholder="谁在做什么，表情和动作细节是什么" />
                    </label>
                    <label class="field">
                      <span class="field-label">结果</span>
                      <textarea :value="selectedSb.result || ''" class="textarea" rows="3"
                        :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                        @blur="updateField(selectedSb, 'result', $event.target.value)" placeholder="镜头结束时的状态变化或画面结果" />
                    </label>
                  </div>
                  <label class="field">
                    <span class="field-label">氛围</span>
                    <textarea :value="selectedSb.atmosphere || ''" class="textarea" rows="4"
                      :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                      @blur="updateField(selectedSb, 'atmosphere', $event.target.value)" placeholder="光线、色调、空气感、环境氛围" />
                  </label>
                  <label class="field">
                    <span class="field-label">对白 / 旁白</span>
                    <textarea :value="selectedSb.dialogue || ''" class="textarea" rows="3"
                      :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                      @blur="updateField(selectedSb, 'dialogue', $event.target.value)" placeholder="角色名：台词内容 或 旁白：内容" />
                  </label>
                </div>
                <div class="detail-section">
                  <div class="detail-section-head">
                    <span class="detail-section-title">生成提示</span>
                    <span class="detail-section-copy">这些是镜头拆解阶段的基础提示；锁定后片段视频会使用片段 Prompt。</span>
                  </div>
                  <label class="field">
                    <span class="field-label">故事板图提示词</span>
                    <textarea :value="selectedSb.image_prompt || selectedSb.imagePrompt || ''" class="textarea" rows="4"
                      :readonly="isHistoricalGovernanceView || currentStoryboardVersionLocked"
                      @blur="updateField(selectedSb, 'image_prompt', $event.target.value)" placeholder="用于生成单张故事板图的提示词" />
                  </label>
                  <div class="field-grid field-grid-2">
                    <label class="field">
                      <span class="field-label">配乐提示词</span>
                      <textarea :value="selectedSb.bgm_prompt || selectedSb.bgmPrompt || ''" class="textarea" rows="3"
                        :readonly="isHistoricalGovernanceView"
                        @blur="updateField(selectedSb, 'bgm_prompt', $event.target.value)" placeholder="如：压抑低频弦乐，缓慢推进" />
                    </label>
                    <label class="field">
                      <span class="field-label">音效提示词</span>
                      <textarea :value="selectedSb.sound_effect || selectedSb.soundEffect || ''" class="textarea" rows="3"
                        :readonly="isHistoricalGovernanceView"
                        @blur="updateField(selectedSb, 'sound_effect', $event.target.value)" placeholder="如：风雪声、脚踩积雪、衣料摩擦声" />
                    </label>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div v-else-if="isStoryboardBreaking" class="step-loading">
            <Loader2 :size="24" class="animate-spin" style="color:var(--accent)" />
            <div class="loading-text">分镜拆解已在后台执行，可离开页面，结果会自动刷新…</div>
          </div>

          <div v-else class="step-empty">
            <div class="empty-visual">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round">
                <rect x="2" y="2" width="20" height="20" rx="2.5"/><line x1="7" y1="8" x2="7" y2="16"/><line x1="10" y1="8" x2="10" y2="16"/><line x1="13" y1="8" x2="13" y2="16"/>
              </svg>
            </div>
            <div class="empty-title">{{ currentStoryboardVersionLabel ? `${currentStoryboardVersionLabel} 还没有分镜` : '将剧本拆解为分镜序列' }}</div>
            <div class="empty-desc">{{ shouldUseStoryboardRebreakFlow ? '保留旧版本的前提下，重新创建一版完整分镜。' : 'AI 自动分析剧本，生成导演可审阅的分镜列表' }}</div>
            <div v-if="currentStoryboardFailureMessage" class="empty-error">{{ currentStoryboardFailureMessage }}</div>
            <div class="locked-config-banner">当前集视频模型：{{ lockedVideoConfigLabel }}</div>
            <button v-if="!isHistoricalGovernanceView" class="btn btn-primary" :disabled="isStoryboardBreaking || currentStoryboardVersionLocked" @click="ensureStoryboardUnlockedForEdit() && doBreakdown()">
              <Loader2 v-if="isStoryboardBreaking" :size="13" class="animate-spin" />
              <svg v-else width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
              {{ shouldUseStoryboardRebreakFlow ? '新建一版分镜' : 'AI 拆解分镜' }}
            </button>
          </div>
        </div>

      </div>

      <!-- ===== PRODUCTION PANEL ===== -->
      <div v-else-if="panel === 'production'" class="content-panel">
        <!-- Guard: assets only need script, video tabs need storyboard -->
        <div v-if="!hasUsableScriptSource || (requiresStoryboardForProdTab && !sbs.length)" class="step-empty" style="flex:1">
          <div class="empty-visual">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
          </div>
          <div class="empty-title">尚未准备就绪</div>
          <div class="empty-desc">{{ productionGuardReason }}</div>
          <button class="btn btn-primary" :title="productionGuardReason" @click="panel = 'script'">前往剧本</button>
        </div>

        <template v-else>
          <div class="step-toolbar prod-toolbar">
            <div class="toolbar-left">
              <div class="step-indicator">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
                <span class="step-name">制作工作台</span>
              </div>
            </div>
            <div class="prod-tabs">
	              <button
	                v-for="t in prodTabDefs"
	                :key="t.id"
	                :class="['prod-tab', { active: prodTab === t.id }]"
	                :disabled="segmentContextBulkRefreshing"
	                @click="switchProdTab(t.id)"
	              >
                <component :is="t.icon" :size="11" />
                {{ t.label }}
                <span v-if="t.badge" class="prod-tab-badge">{{ t.badge }}</span>
              </button>
            </div>
          </div>

          <div v-if="isAssetProductionTab" class="asset-stage-overview">
            <div class="asset-stage-overview-head">
              <div>
                <strong>当前集资产检查</strong>
                <span>先确认本集角色、场景、道具和参考图；后续分镜、故事板和视频会自动使用当前资产图。</span>
              </div>
              <span class="tag">{{ assetStageReadyText }}</span>
            </div>
            <div class="asset-stage-summary-grid">
              <button
                v-for="item in assetStageSummaryCards"
                :key="item.key"
                type="button"
                :class="['asset-stage-summary-card', prodTab === item.tab && 'active', item.warning && 'is-warning']"
                @click="prodTab = item.tab"
              >
                <span>{{ item.label }}</span>
                <strong>{{ item.value }}</strong>
                <small>{{ item.detail }}</small>
              </button>
            </div>
          </div>

          <div v-if="shouldShowAssetScopeSuggestions" class="asset-scope-suggestions">
            <div class="asset-scope-suggestion-head">
              <span class="tag tag-accent">复用建议</span>
              <span v-if="assetScopeCandidatesLoading" class="dim">检测中</span>
              <span v-else-if="assetScopeCandidatesError" class="asset-scope-suggestion-error">{{ assetScopeCandidatesError }}</span>
              <span v-else class="dim">发现 {{ activeAssetScopeCandidates.length }} 个跨集出现的{{ activeAssetScopeKindLabel }}，确认后后续集会沿用当前资产</span>
            </div>
            <div v-if="activeAssetScopeCandidates.length" class="asset-scope-suggestion-list">
              <div
                v-for="candidate in activeAssetScopeCandidates"
                :key="`${candidate.kind}-${candidate.id}`"
                class="asset-scope-suggestion-item"
              >
                <div class="asset-scope-suggestion-copy">
                  <strong>{{ candidate.name || activeAssetScopeKindLabel }}</strong>
                  <span>{{ assetScopeCandidateReasonText(candidate) }}</span>
                  <span v-if="assetScopeCandidateEpisodeText(candidate)">{{ assetScopeCandidateEpisodeText(candidate) }}</span>
                </div>
                <div v-if="!isHistoricalGovernanceView" class="asset-scope-suggestion-actions">
                  <button
                    v-if="canMergeScopeCandidate(candidate)"
                    type="button"
                    class="btn btn-sm"
                    :disabled="assetScopeCandidateMerging === assetScopeCandidateKey(candidate)"
                    @click="mergeScopeCandidate(candidate)"
                  >{{ assetScopeCandidateMerging === assetScopeCandidateKey(candidate) ? '合并中' : '合并并沿用' }}</button>
                  <button
                    type="button"
                    class="btn btn-sm"
                    :disabled="isCandidateAssetGlobal(candidate)"
                    @click="promoteScopeCandidate(candidate)"
                  >全剧沿用</button>
                </div>
              </div>
            </div>
          </div>

          <!-- Sub: Characters -->
          <div
            v-if="prodTab === 'chars'"
            :class="['prod-content', 'asset-create-drop-zone', assetCreateDropActiveKind === 'character' && 'is-drag-over', assetCreateDropBusy && 'is-drop-busy']"
            @dragenter.prevent.stop="onAssetCreateDragEnter('character', $event)"
            @dragover.prevent.stop="onAssetCreateDragOver('character', $event)"
            @dragleave.prevent.stop="onAssetCreateDragLeave('character')"
            @drop.prevent.stop="onAssetCreateDrop('character', $event)"
          >
            <div v-if="assetCreateDropActiveKind === 'character' || assetCreateDropBusy" class="asset-create-drop-overlay">
              <Upload :size="22" />
              <span>{{ assetCreateDropBusy ? '正在添加角色' : '松手添加自定义角色' }}</span>
            </div>
            <div class="prod-section-bar">
              <span class="dim" style="font-size:12px">{{ scopedVisualChars.length }}/{{ visualChars.length }} 个需生成形象角色</span>
              <BaseSelect v-model="activeImageConfigId" :options="imageConfigOptions" placeholder="图片模型" searchable style="width:240px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-model="imageAspectRatio" :options="imageAspectRatioOptions" placeholder="画幅比例" style="width:120px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-model="imageResolution" :options="imageResolutionOptions" placeholder="分辨率" style="width:120px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-if="imageQualityOptions.length" v-model="imageQuality" :options="imageQualityOptions" placeholder="精细度" style="width:100px" :disabled="isHistoricalGovernanceView" />
              <div class="asset-scope-tabs">
                <button
                  v-for="option in assetScopeOptions"
                  :key="option.value"
                  type="button"
                  :class="['asset-scope-tab', assetScopeFilter === option.value && 'active']"
                  @click="assetScopeFilter = option.value"
                >{{ option.label }}</button>
              </div>
	              <span v-if="chars.length > visualChars.length" class="tag">旁白仅保留声音</span>
	              <div class="ml-auto flex gap-1">
	                <button class="btn btn-sm" :disabled="mediaProductionBlocked || isExportingStage('characters')" :title="mediaProductionBlocked ? mediaProductionBlockedReason : ''" @click="downloadStageAssets('characters')">
	                  <Download :size="11" />
	                  {{ isExportingStage('characters') ? '导出中...' : '导出角色素材' }}
	                </button>
	                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="createCustomCharacter">+ 添加角色</button>
	                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="batchCharImages">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                  批量生成
                </button>
              </div>
            </div>
            <div class="asset-grid">
              <div
                v-for="c in scopedVisualChars"
                :key="c.id"
                :class="assetOrderCardClass('character', c)"
                @dragover="onAssetOrderDragOver('character', c, $event)"
                @dragleave="onAssetOrderDragLeave('character', c, $event)"
                @drop="onAssetOrderDrop('character', c, $event)"
              >
                <div
                  class="asset-cover"
                  :draggable="canReorderAsset('character')"
                  title="拖动调整顺序"
                  @dragstart.stop="onAssetOrderDragStart('character', c, $event)"
                  @dragend.stop="resetAssetOrderDragState"
                >
                  <img
                    v-if="getAssetImage('character', c)"
                    :src="assetImageSrc(getAssetImage('character', c))"
                    class="previewable-image"
                    draggable="false"
                    @click.stop="openImageViewer(assetImageSrc(getAssetImage('character', c)), `${c.name} 角色形象`)"
                  />
                  <div v-else-if="isPendingCharImage(c.id)" class="asset-cover-empty asset-cover-generating">
                    <span class="asset-cover-loading-dot"></span>
                    <span>生成中</span>
                  </div>
                  <div v-else class="asset-cover-empty">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                  </div>
                  <div v-if="getAssetImage('character', c) && isPendingCharImage(c.id)" class="asset-cover-status-strip">
                    <span class="asset-cover-status-pill">
                    <span class="asset-cover-status-pulse"></span>
                    <span>生成新版本中</span>
                    </span>
                  </div>
                </div>
                <div class="asset-body">
                  <input class="input asset-name-input" :value="c.name || ''" :readonly="isHistoricalGovernanceView" @blur="updateCharacterReferenceName(c, $event.target.value)" />
                  <div class="asset-meta-row">
                    <div class="asset-meta dim">{{ c.role || '角色' }}</div>
                    <button
                      v-if="!isHistoricalGovernanceView"
                      type="button"
                      :class="['asset-scope-chip', isGlobalAsset(c) && 'is-global']"
                      @click="updateAssetScope('character', c, !isGlobalAsset(c))"
	                    >{{ isGlobalAsset(c) ? '通用' : '本集' }}</button>
	                    <span v-else :class="['asset-scope-chip', isGlobalAsset(c) && 'is-global']">{{ isGlobalAsset(c) ? '通用' : '本集' }}</span>
	                    <span v-if="isCustomAsset(c)" class="asset-scope-chip is-custom">自定义</span>
	                    <span v-if="hasPendingAssetConflict(c)" class="asset-scope-chip is-pending" :title="pendingAssetLabel(c)">待定</span>
	                  </div>
	                </div>
	                <div v-if="hasPendingAssetConflict(c) && !isHistoricalGovernanceView" class="asset-pending-actions">
	                  <button class="btn btn-sm btn-ghost" :disabled="isPendingAssetAction('character', c)" @click="resolvePendingAssetConflict('character', c, 'keep_existing')">仍然用已有资产</button>
	                  <button class="btn btn-sm btn-ghost" :disabled="isPendingAssetAction('character', c)" @click="resolvePendingAssetConflict('character', c, 'split_new')">拆成新资产</button>
	                </div>
	                <div class="asset-foot asset-card-actions-foot">
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="openAssetEditor('character', c)">编辑</button>
                  <button
                    v-if="!isHistoricalGovernanceView"
                    class="btn btn-sm"
                    :disabled="isCancelingAssetImage('character', c.id)"
                    @click="isPendingCharImage(c.id) ? cancelAssetImage('character', c.id) : genCharImg(c.id)"
                  >{{ assetGenerateButtonLabel('character', c.id, isPendingCharImage(c.id), getAssetImage('character', c), isCancelingAssetImage('character', c.id)) }}</button>
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm btn-ghost btn-icon asset-delete-btn" style="color:var(--error)" title="移除角色" @click="removeStageAsset('character', c)">
                    <Trash2 :size="12" />
                  </button>
                </div>
                <div v-if="visibleImageTaskHistory('character', c.id).length" class="asset-history-strip">
                  <button
                    v-for="task in visibleImageTaskHistory('character', c.id)"
                    :key="task.id"
                    :class="['asset-history-thumb', getImageTaskId(task) === getSelectedImageGenId(c) && 'is-selected']"
                    :title="imageHistoryActionTitle(task, c)"
                    @click.stop="previewAndSelectImageHistory(task, c, `${c.name || '角色'} 图片版本`)"
                  >
                    <img :src="assetImageSrc(getImageTaskUrl(task))" />
                  </button>
                </div>
                <div v-if="characterImageFailureVisible(c)" :class="['prod-error', 'asset-prod-error', getAssetImage('character', c) && 'is-retained']">{{ getAssetImage('character', c) ? '最新失败' : assetImageFailureDisplay('character', c.id) }}</div>
              </div>
            </div>
          </div>

          <!-- Sub: Scenes -->
          <div
            v-else-if="prodTab === 'scenes'"
            :class="['prod-content', 'asset-create-drop-zone', assetCreateDropActiveKind === 'scene' && 'is-drag-over', assetCreateDropBusy && 'is-drop-busy']"
            @dragenter.prevent.stop="onAssetCreateDragEnter('scene', $event)"
            @dragover.prevent.stop="onAssetCreateDragOver('scene', $event)"
            @dragleave.prevent.stop="onAssetCreateDragLeave('scene')"
            @drop.prevent.stop="onAssetCreateDrop('scene', $event)"
          >
            <div v-if="assetCreateDropActiveKind === 'scene' || assetCreateDropBusy" class="asset-create-drop-overlay">
              <Upload :size="22" />
              <span>{{ assetCreateDropBusy ? '正在添加场景' : '松手添加自定义场景' }}</span>
            </div>
            <div class="prod-section-bar">
              <span class="dim" style="font-size:12px">{{ scopedScenes.length }}/{{ scenes.length }} 个场景</span>
              <BaseSelect v-model="activeImageConfigId" :options="imageConfigOptions" placeholder="图片模型" searchable style="width:240px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-model="imageAspectRatio" :options="imageAspectRatioOptions" placeholder="画幅比例" style="width:120px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-model="imageResolution" :options="imageResolutionOptions" placeholder="分辨率" style="width:120px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-if="imageQualityOptions.length" v-model="imageQuality" :options="imageQualityOptions" placeholder="精细度" style="width:100px" :disabled="isHistoricalGovernanceView" />
              <div class="asset-scope-tabs">
                <button
                  v-for="option in assetScopeOptions"
                  :key="option.value"
                  type="button"
                  :class="['asset-scope-tab', assetScopeFilter === option.value && 'active']"
                  @click="assetScopeFilter = option.value"
                >{{ option.label }}</button>
	              </div>
	              <div class="ml-auto flex gap-1">
	                <button class="btn btn-sm" :disabled="mediaProductionBlocked || isExportingStage('scenes')" :title="mediaProductionBlocked ? mediaProductionBlockedReason : ''" @click="downloadStageAssets('scenes')">
	                  <Download :size="11" />
	                  {{ isExportingStage('scenes') ? '导出中...' : '导出场景素材' }}
	                </button>
	                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="createCustomScene">+ 添加场景</button>
	                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="batchSceneImages">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                  批量生成
                </button>
              </div>
            </div>
            <div class="asset-grid">
              <div
                v-for="s in scopedScenes"
                :key="s.id"
                :class="assetOrderCardClass('scene', s)"
                @dragover="onAssetOrderDragOver('scene', s, $event)"
                @dragleave="onAssetOrderDragLeave('scene', s, $event)"
                @drop="onAssetOrderDrop('scene', s, $event)"
              >
                <div
                  class="asset-cover wide"
                  :draggable="canReorderAsset('scene')"
                  title="拖动调整顺序"
                  @dragstart.stop="onAssetOrderDragStart('scene', s, $event)"
                  @dragend.stop="resetAssetOrderDragState"
                >
                  <img
                    v-if="getAssetImage('scene', s)"
                    :src="assetImageSrc(getAssetImage('scene', s))"
                    class="previewable-image"
                    draggable="false"
                    @click.stop="openImageViewer(assetImageSrc(getAssetImage('scene', s)), `${s.location} 场景图`)"
                  />
                  <div v-else-if="isPendingSceneImage(s.id)" class="asset-cover-empty asset-cover-generating">
                    <span class="asset-cover-loading-dot"></span>
                    <span>生成中</span>
                  </div>
                  <div v-else class="asset-cover-empty">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                  </div>
                  <div v-if="getAssetImage('scene', s) && isPendingSceneImage(s.id)" class="asset-cover-status-strip">
                    <span class="asset-cover-status-pill">
                      <span class="asset-cover-status-pulse"></span>
                      <span>生成新版本中</span>
                    </span>
                  </div>
                </div>
                <div class="asset-body">
                  <input class="input asset-name-input" :value="s.location || ''" :readonly="isHistoricalGovernanceView" @blur="updateSceneReferenceName(s, $event.target.value)" />
                  <div class="asset-meta-row">
                    <div class="asset-meta dim">{{ s.time || '—' }}</div>
                    <button
                      v-if="!isHistoricalGovernanceView"
                      type="button"
                      :class="['asset-scope-chip', isGlobalAsset(s) && 'is-global']"
                      @click="updateAssetScope('scene', s, !isGlobalAsset(s))"
	                    >{{ isGlobalAsset(s) ? '通用' : '本集' }}</button>
	                    <span v-else :class="['asset-scope-chip', isGlobalAsset(s) && 'is-global']">{{ isGlobalAsset(s) ? '通用' : '本集' }}</span>
	                    <span v-if="isCustomAsset(s)" class="asset-scope-chip is-custom">自定义</span>
	                    <span v-if="hasPendingAssetConflict(s)" class="asset-scope-chip is-pending" :title="pendingAssetLabel(s)">待定</span>
	                  </div>
	                </div>
	                <div v-if="hasPendingAssetConflict(s) && !isHistoricalGovernanceView" class="asset-pending-actions">
	                  <button class="btn btn-sm btn-ghost" :disabled="isPendingAssetAction('scene', s)" @click="resolvePendingAssetConflict('scene', s, 'keep_existing')">仍然用已有资产</button>
	                  <button class="btn btn-sm btn-ghost" :disabled="isPendingAssetAction('scene', s)" @click="resolvePendingAssetConflict('scene', s, 'split_new')">拆成新资产</button>
	                </div>
	                <div class="asset-foot asset-card-actions-foot">
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="openAssetEditor('scene', s)">编辑</button>
                  <button
                    v-if="!isHistoricalGovernanceView"
                    class="btn btn-sm"
                    :disabled="isCancelingAssetImage('scene', s.id)"
                    @click="isPendingSceneImage(s.id) ? cancelAssetImage('scene', s.id) : genSceneImg(s.id)"
                  >{{ assetGenerateButtonLabel('scene', s.id, isPendingSceneImage(s.id), getAssetImage('scene', s), isCancelingAssetImage('scene', s.id)) }}</button>
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm btn-ghost btn-icon asset-delete-btn" style="color:var(--error)" title="移除场景" @click="removeStageAsset('scene', s)">
                    <Trash2 :size="12" />
                  </button>
                </div>
                <div v-if="visibleImageTaskHistory('scene', s.id).length" class="asset-history-strip">
                  <button
                    v-for="task in visibleImageTaskHistory('scene', s.id)"
                    :key="task.id"
                    :class="['asset-history-thumb', 'is-wide', getImageTaskId(task) === getSelectedImageGenId(s) && 'is-selected']"
                    :title="imageHistoryActionTitle(task, s)"
                    @click.stop="previewAndSelectImageHistory(task, s, `${s.location || '场景'} 图片版本`)"
                  >
                    <img :src="assetImageSrc(getImageTaskUrl(task))" />
                  </button>
                </div>
                <div v-if="sceneImageFailureVisible(s)" :class="['prod-error', 'asset-prod-error', getAssetImage('scene', s) && 'is-retained']">{{ getAssetImage('scene', s) ? '最新失败' : assetImageFailureDisplay('scene', s.id) }}</div>
              </div>
            </div>
          </div>

          <div
            v-else-if="prodTab === 'props'"
            :class="['prod-content', 'asset-create-drop-zone', assetCreateDropActiveKind === 'prop' && 'is-drag-over', assetCreateDropBusy && 'is-drop-busy']"
            @dragenter.prevent.stop="onAssetCreateDragEnter('prop', $event)"
            @dragover.prevent.stop="onAssetCreateDragOver('prop', $event)"
            @dragleave.prevent.stop="onAssetCreateDragLeave('prop')"
            @drop.prevent.stop="onAssetCreateDrop('prop', $event)"
          >
            <div v-if="assetCreateDropActiveKind === 'prop' || assetCreateDropBusy" class="asset-create-drop-overlay">
              <Upload :size="22" />
              <span>{{ assetCreateDropBusy ? '正在添加道具' : '松手添加自定义道具' }}</span>
            </div>
            <div class="prod-section-bar">
              <span class="dim" style="font-size:12px">{{ scopedProps.length }}/{{ propsList.length }} 个道具</span>
              <BaseSelect v-model="activeImageConfigId" :options="imageConfigOptions" placeholder="图片模型" searchable style="width:240px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-model="imageAspectRatio" :options="imageAspectRatioOptions" placeholder="画幅比例" style="width:120px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-model="imageResolution" :options="imageResolutionOptions" placeholder="分辨率" style="width:120px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-if="imageQualityOptions.length" v-model="imageQuality" :options="imageQualityOptions" placeholder="精细度" style="width:100px" :disabled="isHistoricalGovernanceView" />
              <div class="asset-scope-tabs">
                <button
                  v-for="option in assetScopeOptions"
                  :key="option.value"
                  type="button"
                  :class="['asset-scope-tab', assetScopeFilter === option.value && 'active']"
                  @click="assetScopeFilter = option.value"
                >{{ option.label }}</button>
	              </div>
	              <div class="ml-auto flex gap-1">
	                <button class="btn btn-sm" :disabled="mediaProductionBlocked || isExportingStage('props')" :title="mediaProductionBlocked ? mediaProductionBlockedReason : ''" @click="downloadStageAssets('props')">
	                  <Download :size="11" />
	                  {{ isExportingStage('props') ? '导出中...' : '导出道具素材' }}
	                </button>
	                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="createCustomProp">+ 添加道具</button>
	                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="batchPropImages">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                  批量生成
                </button>
              </div>
            </div>
            <div class="asset-grid">
              <div
                v-for="p in scopedProps"
                :key="p.id"
                :class="assetOrderCardClass('prop', p)"
                @dragover="onAssetOrderDragOver('prop', p, $event)"
                @dragleave="onAssetOrderDragLeave('prop', p, $event)"
                @drop="onAssetOrderDrop('prop', p, $event)"
              >
                <div
                  class="asset-cover"
                  :draggable="canReorderAsset('prop')"
                  title="拖动调整顺序"
                  @dragstart.stop="onAssetOrderDragStart('prop', p, $event)"
                  @dragend.stop="resetAssetOrderDragState"
                >
                  <img
                    v-if="getAssetImage('prop', p)"
                    :src="assetImageSrc(getAssetImage('prop', p))"
                    class="previewable-image"
                    draggable="false"
                    @click.stop="openImageViewer(assetImageSrc(getAssetImage('prop', p)), `${p.name} 道具图`)"
                  />
                  <div v-else-if="isPendingPropImage(p.id)" class="asset-cover-empty asset-cover-generating">
                    <span class="asset-cover-loading-dot"></span>
                    <span>生成中</span>
                  </div>
                  <div v-else class="asset-cover-empty">
                    <Package :size="20" />
                  </div>
                  <div v-if="getAssetImage('prop', p) && isPendingPropImage(p.id)" class="asset-cover-status-strip">
                    <span class="asset-cover-status-pill">
                      <span class="asset-cover-status-pulse"></span>
                      <span>生成新版本中</span>
                    </span>
                  </div>
                </div>
                <div class="asset-body">
                  <input class="input asset-name-input" :value="p.name || ''" :readonly="isHistoricalGovernanceView" @blur="updatePropReferenceName(p, $event.target.value)" />
                  <div class="asset-meta-row">
                    <div class="asset-meta dim">{{ p.type || '道具' }}</div>
                    <button
                      v-if="!isHistoricalGovernanceView"
                      type="button"
                      :class="['asset-scope-chip', isGlobalAsset(p) && 'is-global']"
                      @click="updateAssetScope('prop', p, !isGlobalAsset(p))"
	                    >{{ isGlobalAsset(p) ? '通用' : '本集' }}</button>
	                    <span v-else :class="['asset-scope-chip', isGlobalAsset(p) && 'is-global']">{{ isGlobalAsset(p) ? '通用' : '本集' }}</span>
	                    <span v-if="isCustomAsset(p)" class="asset-scope-chip is-custom">自定义</span>
	                    <span v-if="hasPendingAssetConflict(p)" class="asset-scope-chip is-pending" :title="pendingAssetLabel(p)">待定</span>
	                  </div>
	                </div>
	                <div v-if="hasPendingAssetConflict(p) && !isHistoricalGovernanceView" class="asset-pending-actions">
	                  <button class="btn btn-sm btn-ghost" :disabled="isPendingAssetAction('prop', p)" @click="resolvePendingAssetConflict('prop', p, 'keep_existing')">仍然用已有资产</button>
	                  <button class="btn btn-sm btn-ghost" :disabled="isPendingAssetAction('prop', p)" @click="resolvePendingAssetConflict('prop', p, 'split_new')">拆成新资产</button>
	                </div>
	                <div class="asset-foot asset-card-actions-foot">
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="openAssetEditor('prop', p)">编辑</button>
                  <button
                    v-if="!isHistoricalGovernanceView"
                    class="btn btn-sm"
                    :disabled="isCancelingAssetImage('prop', p.id)"
                    @click="isPendingPropImage(p.id) ? cancelAssetImage('prop', p.id) : genPropImg(p.id)"
                  >{{ assetGenerateButtonLabel('prop', p.id, isPendingPropImage(p.id), getAssetImage('prop', p), isCancelingAssetImage('prop', p.id)) }}</button>
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm btn-ghost btn-icon asset-delete-btn" style="color:var(--error)" title="移除道具" @click="removeStageAsset('prop', p)">
                    <Trash2 :size="12" />
                  </button>
                </div>
                <div v-if="visibleImageTaskHistory('prop', p.id).length" class="asset-history-strip">
                  <button
                    v-for="task in visibleImageTaskHistory('prop', p.id)"
                    :key="task.id"
                    :class="['asset-history-thumb', getImageTaskId(task) === getSelectedImageGenId(p) && 'is-selected']"
                    :title="imageHistoryActionTitle(task, p)"
                    @click.stop="previewAndSelectImageHistory(task, p, `${p.name || '道具'} 图片版本`)"
                  >
                    <img :src="assetImageSrc(getImageTaskUrl(task))" />
                  </button>
                </div>
                <div v-if="propImageFailureVisible(p)" :class="['prod-error', 'asset-prod-error', getAssetImage('prop', p) && 'is-retained']">{{ getAssetImage('prop', p) ? '最新失败' : assetImageFailureDisplay('prop', p.id) }}</div>
              </div>
            </div>
          </div>

          <!-- Sub: Custom References -->
          <div v-else-if="prodTab === 'refs'" class="prod-content">
            <div class="prod-section-bar">
              <span class="dim" style="font-size:12px">{{ customRefs.length }} 个自定义参考</span>
              <BaseSelect v-model="activeImageConfigId" :options="imageConfigOptions" placeholder="图片模型" searchable style="width:240px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-model="imageAspectRatio" :options="imageAspectRatioOptions" placeholder="画幅比例" style="width:120px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-model="imageResolution" :options="imageResolutionOptions" placeholder="分辨率" style="width:120px" :disabled="isHistoricalGovernanceView" />
              <BaseSelect v-if="imageQualityOptions.length" v-model="imageQuality" :options="imageQualityOptions" placeholder="精细度" style="width:100px" :disabled="isHistoricalGovernanceView" />
              <div class="ml-auto flex gap-1">
                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="customRefUploading" @click="triggerCustomRefUpload">
                  <Upload :size="11" />
                  {{ customRefUploading ? '上传中' : '上传参考' }}
                </button>
              </div>
              <input ref="customRefFileInput" class="sr-only-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="uploadCustomReference" />
            </div>

            <div class="custom-ref-composer card">
              <div class="custom-ref-fields">
                <label class="field">
                  <span class="field-label">名称</span>
                  <input v-model="customRefDraft.name" class="input" :readonly="isHistoricalGovernanceView" placeholder="例如：雨夜玻璃反光" />
                </label>
                <label class="field">
                  <span class="field-label">生成 Prompt</span>
                  <textarea v-model="customRefDraft.prompt" class="textarea" rows="3" :readonly="isHistoricalGovernanceView" placeholder="描述要生成的参考图，可先在下方选择已有资产作为参考。" />
                </label>
              </div>
              <div class="custom-ref-source-panel">
                <div class="custom-ref-source-head">
                  <span class="field-label">参考来源</span>
                  <span class="dim">{{ selectedCustomRefSources.length }}/6</span>
                </div>
                <div class="custom-ref-source-strip">
                  <button
                    v-for="source in customReferenceSources"
                    :key="source.key"
                    type="button"
                    :class="['custom-ref-source-thumb', selectedCustomRefSources.includes(source.url) && 'is-selected']"
                    :disabled="isHistoricalGovernanceView"
                    :title="source.label"
                    @click="toggleCustomRefSource(source.url)"
                  >
                    <img :src="assetImageSrc(source.url)" />
                    <span>{{ source.label }}</span>
                  </button>
                </div>
              </div>
              <div class="custom-ref-compose-actions">
                <button class="btn btn-sm" :disabled="isHistoricalGovernanceView || !selectedCustomRefSources.length" @click="clearCustomRefSources">清空参考</button>
                <button class="btn btn-primary btn-sm" :disabled="isHistoricalGovernanceView || customRefGenerating || !customRefDraft.prompt.trim()" @click="generateCustomReference">
                  {{ customRefGenerating ? '生成中' : 'AI 生成参考' }}
                </button>
              </div>
            </div>

            <div v-if="!customRefs.length" class="step-empty" style="min-height:260px">
              <div class="empty-visual">
                <ImageIcon :size="30" />
              </div>
              <div class="empty-title">还没有自定义参考</div>
              <div class="empty-desc">可上传一张图，或用已有角色、场景、道具图片作为参考再生成一张专用参考。</div>
            </div>

            <div v-else class="asset-grid">
              <div v-for="refAsset in customRefs" :key="refAsset.id" class="card asset-card">
                <div class="asset-cover wide">
                  <img
                    v-if="getCustomRefImage(refAsset)"
                    :src="assetImageSrc(getCustomRefImage(refAsset))"
                    class="previewable-image"
                    @click.stop="openImageViewer(assetImageSrc(getCustomRefImage(refAsset)), `${refAsset.name || '自定义参考'} 图片`)"
                  />
                  <div v-else class="asset-cover-empty">
                    <Loader2 v-if="isCustomRefPending(refAsset)" :size="18" class="animate-spin" />
                    <ImageIcon v-else :size="20" />
                  </div>
                  <span class="asset-cover-badge" :class="customRefBadgeClass(refAsset)">{{ customRefStatusText(refAsset) }}</span>
                </div>
                <div class="asset-body">
                  <input class="input asset-name-input" :value="refAsset.name || ''" :readonly="isHistoricalGovernanceView" @blur="updateCustomReference(refAsset, { name: $event.target.value })" />
                  <div class="asset-meta-row">
                    <div class="asset-meta dim truncate">{{ refAsset.description || '自定义参考' }}</div>
                    <span class="asset-scope-chip is-global">参考</span>
                  </div>
                </div>
                <div class="asset-foot">
                  <span :class="['dot', getCustomRefImage(refAsset) && 'ok', isCustomRefPending(refAsset) && 'pending']" />
                  <span class="dim" style="font-size:10px">{{ customRefStatusText(refAsset) }}</span>
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" @click="openAssetEditor('custom_reference', refAsset)">编辑</button>
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm btn-ghost btn-icon" style="color:var(--error)" title="移除自定义参考" @click="removeCustomReference(refAsset)">
                    <Trash2 :size="12" />
                  </button>
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm ml-auto" :disabled="customRefGenerating || !customRefDraft.prompt.trim()" @click="regenerateCustomReference(refAsset)">按上方 Prompt 重生成</button>
                </div>
                <div v-if="visibleImageTaskHistory(promptReferenceKind(refAsset), refAsset.id).length" class="asset-history-strip">
                  <button
                    v-for="task in visibleImageTaskHistory(promptReferenceKind(refAsset), refAsset.id)"
                    :key="task.id"
                    :class="['asset-history-thumb', 'is-wide', getImageTaskId(task) === getCustomRefImageGenId(refAsset) && 'is-selected']"
                    :title="customRefHistoryActionTitle(task, refAsset)"
                    @click.stop="previewAndSelectCustomRefHistory(refAsset, task)"
                  >
                    <img :src="assetImageSrc(getImageTaskUrl(task))" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- Sub: Dubbing -->
          <div v-else-if="prodTab === 'dubbing'" class="prod-content">
            <div class="prod-section-bar">
              <span class="dim" style="font-size:12px">{{ ttsEligibleCount }} 条可生成配音</span>
              <span class="tag mono">{{ ttsGeneratedCount }}/{{ ttsEligibleCount }} 已生成</span>
              <span class="tag">{{ lockedAudioConfigLabel }}</span>
              <div class="ml-auto flex gap-1">
                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="mediaProductionBlocked || audioGenerationBlocked" :title="audioGenerationDisabledReason" @click="batchShotTTS">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/></svg>
                  批量生成
                </button>
              </div>
            </div>

            <div v-if="!ttsEligibleCount" class="step-empty" style="min-height:260px">
              <div class="empty-visual">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/></svg>
              </div>
              <div class="empty-title">当前没有可生成的配音</div>
              <div class="empty-desc">先在分镜里填写“角色名：台词”或“旁白：文案”，这里就会出现待生成的语音镜头。</div>
            </div>

            <div v-else class="dub-grid">
                <div v-for="(sb, i) in sbs.filter(hasDialogue)" :key="sb.id" class="card dub-card">
                  <div class="dub-head">
                    <div class="dub-copy">
                    <div class="dub-title">
                      <span class="frame-num">#{{ String(sb.storyboard_number || sb.storyboardNumber || i + 1).padStart(2, '0') }}</span>
                      <span class="frame-badge">{{ getDialogueSpeaker(sb) }}</span>
                    </div>
                    <div class="dub-desc">{{ getDialogueText(sb) || '未填写文本' }}</div>
                    </div>
                    <span class="tag" :class="hasTTS(sb) ? 'tag-success' : ''">{{ hasTTS(sb) ? '已生成' : '待生成' }}</span>
                  </div>
                <div class="dub-meta">
                  <span class="dim">{{ sb.shot_type || sb.shotType || '未设景别' }}</span>
                  <span class="dim">{{ sb.duration || 10 }}s</span>
                  <span class="dim">{{ sb.location || '未设地点' }}</span>
                </div>
                <div class="dub-foot">
                  <audio v-if="hasTTS(sb)" :src="'/' + getTTSUrl(sb)" controls preload="none" class="dub-audio" />
                  <div v-else class="dim" style="font-size:12px">尚未生成语音文件</div>
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm ml-auto" :disabled="mediaProductionBlocked || audioGenerationBlocked" :title="audioGenerationDisabledReason" @click="genShotTTS(sb)">生成配音</button>
                </div>
              </div>
            </div>
          </div>

          <!-- Sub: Sound Design -->
          <div v-else-if="prodTab === 'sound'" class="prod-content">
            <div class="prod-section-bar">
              <span class="dim" style="font-size:12px">{{ sbs.length }} 个镜头</span>
              <span class="tag mono">{{ soundDesignedCount }}/{{ sbs.length }} 声音规划已填写</span>
              <span class="tag">规划字段 · 暂不生成音频</span>
            </div>

            <div class="sound-design-note">
              <div class="sound-design-note-title">声音规划表</div>
              <div class="sound-design-note-copy">
                这里先区分 BGM、环境音和关键音效，作为后续生成 / 混音的制作说明。当前不会调用音乐或音效模型，也不会改动配音字幕合成结果。
              </div>
            </div>

            <div v-if="!sbs.length" class="step-empty" style="min-height:260px">
              <div class="empty-title">还没有可设计声音的镜头</div>
              <div class="empty-desc">先完成分镜拆解后，这里会按镜头列出配乐、环境音和关键音效。</div>
            </div>

            <div v-else class="sound-design-grid">
              <div v-for="(sb, i) in sbs" :key="sb.id" class="card sound-design-card">
                <div class="sound-design-head">
                  <div class="sound-design-title">
                    <span class="frame-num">#{{ String(i + 1).padStart(2, '0') }}</span>
                    <span>{{ sb.title || sb.description || '未命名镜头' }}</span>
                  </div>
                  <span class="tag" :class="hasSoundDesign(sb) ? 'tag-success' : ''">{{ hasSoundDesign(sb) ? '已规划' : '待填写' }}</span>
                </div>
                <div class="sound-design-context">
                  <span>{{ sb.location || '未设地点' }}</span>
                  <span>{{ sb.atmosphere || '未设氛围' }}</span>
                  <span>{{ sb.duration || 10 }}s</span>
                </div>
                <div class="sound-design-fields">
                  <label class="field">
                    <span class="field-label">BGM / 配乐</span>
                    <textarea
                      :value="getBgmPrompt(sb)"
                      class="textarea"
                      rows="3"
                      :readonly="isHistoricalGovernanceView"
                      @blur="updateField(sb, 'bgm_prompt', $event.target.value)"
                      placeholder="如：冷色低频脉冲，悬疑感，随角色逼近逐渐增强"
                    />
                  </label>
                  <label class="field">
                    <span class="field-label">环境音 / 音效</span>
                    <textarea
                      :value="getSoundEffectPrompt(sb)"
                      class="textarea"
                      rows="3"
                      :readonly="isHistoricalGovernanceView"
                      @blur="updateField(sb, 'sound_effect', $event.target.value)"
                      placeholder="建议写成：环境音：废弃工厂风声；音效：怀表咔哒声、脚步回响"
                    />
                  </label>
                </div>
              </div>
            </div>
          </div>

          <!-- Sub: Shots -->
	          <div v-else-if="prodTab === 'shots'" class="prod-content">
	            <div class="prod-section-bar">
		              <span class="dim" style="font-size:12px">{{ segments.length }} 个片段 / {{ sbs.length }} 个镜头</span>
		              <span class="tag mono">目标 10-15s</span>
		              <span v-if="segmentArrangementReady" class="tag tag-accent">分组已保存</span>
		              <span v-if="!currentStoryboardVersionLocked" class="tag tag-warning">预览，不会保存</span>
		              <div v-if="hasMissingSegmentStoryContexts" class="stage-model-control stage-model-control-text">
		                <span class="stage-model-label">补说明文本</span>
		                <BaseSelect v-model="activeSegmentTextConfigId" :options="textConfigOptions" placeholder="文本模型" searchable style="width:210px" :disabled="isHistoricalGovernanceView || segmentContextBulkRefreshing" />
		              </div>
		              <div class="ml-auto flex gap-1">
		                <button class="btn btn-sm" :disabled="mediaProductionBlocked || isExportingStage('segments')" :title="mediaProductionBlocked ? mediaProductionBlockedReason : ''" @click="downloadStageAssets('segments')">
		                  <Download :size="11" />
		                  {{ isExportingStage('segments') ? '导出中...' : '导出片段素材' }}
	                </button>
	                <button class="btn btn-sm" :disabled="!sbs.length" title="正式分组在镜头拆解里完成" @click="goToSegmentGrouping">
	                  去片段分组
	                </button>
	              </div>
	            </div>

	            <div class="segment-arrange-panel">
	              <div v-if="segmentArrangementNotice" class="segment-arrangement-notice" :class="segmentArrangementNoticeClass">
	                {{ segmentArrangementNotice }}
	              </div>
	              <div v-if="!segments.length" class="step-empty segment-empty">
	                <div class="empty-title">还没有片段分组</div>
	                <div class="empty-desc">{{ segmentEmptyDescription }}</div>
	                <button v-if="sbs.length" class="btn btn-sm btn-primary" @click="goToSegmentGrouping">去镜头拆解分组</button>
	              </div>
		              <div v-else class="segment-list">
		                <div
		                  v-for="(segment, segmentIndex) in segments"
		                  :key="segment.id"
		                  class="card segment-card"
		                  :class="{
		                    'is-draft-segment': isSegmentDraft(segment),
		                    'is-segment-drop-target': isSegmentBoundaryDropTarget(segmentIndex),
		                  }"
		                  @dragover="onSegmentBoundaryDragOver(segmentIndex, $event)"
		                  @dragleave="onSegmentBoundaryDragLeave(segmentIndex)"
		                  @drop="onSegmentBoundaryDrop(segmentIndex, $event)"
		                >
	                  <div class="segment-card-head">
	                    <input
	                      class="input segment-title-input"
	                      :value="segment.title || `片段 #${String(segment.segment_number || segment.segmentNumber || 0).padStart(2, '0')}`"
	                      :readonly="isSegmentDraft(segment) || isHistoricalGovernanceView || !currentStoryboardVersionLocked"
	                      @blur="updateSegmentMeta(segment, { title: $event.target.value })"
	                    />
                    <span class="tag mono">{{ segmentDurationValue(segment) }}s</span>
	                  </div>
	                  <div class="duration-control">
	                    <div class="duration-control-head">
	                      <span>片段目标时长</span>
	                      <span>{{ segmentDurationValue(segment) }}s</span>
	                    </div>
	                    <div class="duration-control-row">
	                      <input
	                        class="duration-range"
	                        type="range"
	                        :min="segmentVideoDurationMin"
	                        :max="segmentVideoDurationMax"
	                        :value="segmentDurationValue(segment)"
	                        :disabled="isSegmentDurationDisabled(segment)"
	                        @input="setSegmentDurationDraft(segment, $event.target.value)"
	                        @change="updateSegmentDuration(segment, $event.target.value)"
	                      />
	                      <input
	                        class="input duration-number"
	                        type="number"
	                        step="1"
	                        :min="segmentVideoDurationMin"
	                        :max="segmentVideoDurationMax"
	                        :value="segmentDurationValue(segment)"
	                        :readonly="isSegmentDurationDisabled(segment)"
	                        @input="setSegmentDurationDraft(segment, $event.target.value)"
	                        @change="updateSegmentDuration(segment, $event.target.value)"
	                        @blur="updateSegmentDuration(segment, $event.target.value)"
	                      />
	                      <span class="duration-unit">秒</span>
	                    </div>
	                    <div class="duration-control-foot">
	                      <span>会保存到片段，并用于生成片段视频。</span>
	                      <span v-if="isDurationSaving(durationKey('segment', segment.id))">保存中...</span>
	                    </div>
	                  </div>
	                  <textarea
	                    class="textarea segment-desc-input"
	                    rows="2"
	                    :value="segment.description || ''"
	                    :readonly="isSegmentDraft(segment) || isHistoricalGovernanceView || !currentStoryboardVersionLocked"
	                    placeholder="补充这个片段的剧情目的、节奏或镜头重点"
	                    @blur="updateSegmentMeta(segment, { description: $event.target.value })"
	                  />
	                  <textarea
	                    class="textarea segment-desc-input"
	                    rows="4"
	                    :value="segmentStoryContext(segment)"
	                    :readonly="isSegmentDraft(segment) || isHistoricalGovernanceView || !currentStoryboardVersionLocked"
	                    :placeholder="segmentStoryContextPlaceholder(segment)"
	                    @blur="updateSegmentMeta(segment, { story_context: $event.target.value })"
	                  />
		                  <div class="segment-shot-row">
		                    <span
		                      v-for="(shot, shotIndex) in segment.storyboards || []"
		                      :key="shot.id"
		                      class="segment-shot-chip"
		                      :class="{
		                        'is-boundary-draggable': canDragSegmentBoundaryShot(segment, shotIndex, segmentIndex),
		                        'is-boundary-dragging': segmentBoundaryDrag.storyboardId === Number(shot.id),
		                      }"
		                      :draggable="canDragSegmentBoundaryShot(segment, shotIndex, segmentIndex)"
		                      :title="canDragSegmentBoundaryShot(segment, shotIndex, segmentIndex) ? '拖到相邻片段调整边界' : ''"
		                      @dragstart="onSegmentBoundaryDragStart(segment, shot, shotIndex, segmentIndex, $event)"
		                      @dragend="onSegmentBoundaryDragEnd"
		                    >
		                      #{{ String(shot.storyboard_number || shot.storyboardNumber || 0).padStart(2, '0') }}
	                      <button
	                        v-if="shotIndex > 0 && !isHistoricalGovernanceView"
	                        class="segment-shot-split"
	                        type="button"
	                        :disabled="isSegmentDraft(segment) || !currentStoryboardVersionLocked || segmentsLoading"
	                        title="从这个镜头开始拆成新片段"
	                        @click.stop="splitSegmentAt(segment, shot)"
	                      >拆</button>
	                    </span>
	                  </div>
	                  <div v-if="!isHistoricalGovernanceView" class="segment-boundary-actions">
	                    <button class="btn btn-sm" :disabled="isSegmentDraft(segment) || !currentStoryboardVersionLocked || segmentsLoading" @click="mergeSegment(segment, 'previous')">并入上一片段</button>
	                    <button class="btn btn-sm" :disabled="isSegmentDraft(segment) || !currentStoryboardVersionLocked || segmentsLoading" @click="mergeSegment(segment, 'next')">并入下一片段</button>
	                  </div>
	                  <div class="segment-storyboard-block">
	                    <div class="segment-storyboard-preview" @click.stop="hasSegmentStoryboardImage(segment) && openImageViewer(assetImageSrc(getSegmentStoryboardImageUrl(segment)), `${segmentDisplayTitle(segment)} 片段故事板`)">
	                      <img v-if="hasSegmentStoryboardImage(segment)" :src="assetImageSrc(getSegmentStoryboardImageUrl(segment))" />
	                      <div v-else class="segment-storyboard-empty">{{ getSegmentStoryboardLayout(segment) }}</div>
	                    </div>
	                    <div class="segment-storyboard-main">
	                      <div class="segment-storyboard-head">
	                        <span>片段故事板 · {{ getSegmentStoryboardLayout(segment) }} · {{ getSegmentStoryboardCellCount(segment) }} 格</span>
	                        <span v-if="isSegmentDraft(segment)" class="tag tag-warning">预览</span>
	                        <span v-if="isPendingSegmentStoryboard(segment.id)" class="tag">生成中</span>
	                        <span v-else-if="hasSegmentStoryboardImage(segment)" class="tag tag-accent">已生成</span>
	                      </div>
	                      <div class="segment-storyboard-actions">
	                        <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="isSegmentDraft(segment) || !currentStoryboardVersionLocked" @click="openSegmentStoryboardPromptEditor(segment)">编辑 Prompt</button>
	                        <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="isSegmentDraft(segment) || !currentStoryboardVersionLocked || isPendingSegmentStoryboard(segment.id)" @click="genSegmentStoryboard(segment)">
	                          {{ isPendingSegmentStoryboard(segment.id) ? '生成中' : (hasSegmentStoryboardImage(segment) ? '重生成故事板' : '生成故事板') }}
	                        </button>
	                      </div>
	                      <div v-if="segmentStoryboardHistory(segment.id).length" class="asset-history-strip is-compact">
	                        <button
	                          v-for="task in segmentStoryboardHistory(segment.id).filter(item => getImageTaskUrl(item))"
	                          :key="getImageTaskId(task)"
	                          type="button"
	                          :class="['asset-history-thumb', 'is-wide', isCurrentSegmentStoryboardTask(task, segment) && 'is-selected']"
	                          :title="segmentStoryboardHistoryActionTitle(task, segment)"
	                          @click.stop="previewAndSelectSegmentStoryboardHistory(task, segment)"
	                        >
	                          <img :src="assetImageSrc(getImageTaskUrl(task))" />
	                        </button>
	                      </div>
	                    </div>
	                  </div>
	                </div>
	              </div>
	            </div>

	            <div v-if="false" class="frame-scroll">
              <div class="frame-grid">
                <div v-for="(sb, i) in sbs" :key="sb.id"
                  :class="['frame-row', 'card', { active: selectedSb?.id === sb.id }]"
                  @click="selectedSb = sb">
                  <!-- Info: number + type + desc -->
                  <div class="frame-info">
                    <div class="frame-top">
                      <span class="frame-num">#{{ String(i+1).padStart(2,'0') }}</span>
                      <span class="frame-badge">{{ sb.shot_type || sb.shotType || '—' }}</span>
                    </div>
                    <div class="frame-desc">{{ sb.description || sb.title || '—' }}</div>
                    <div class="frame-meta">
                      <span :class="['dot', hasStoryboardImage(sb) && 'ok', isPendingShotFrame(sb.id, 'storyboard') && 'pending']" />
                      <span class="dim" style="font-size:11px">故事板图</span>
                    </div>
                    <div v-if="shotFrameFailMessage(sb.id)" class="prod-error">{{ shotFrameFailMessage(sb.id) }}</div>
                  </div>
                  <!-- Thumbnails -->
                  <div class="frame-thumbs">
                    <div class="frame-thumb-wrap">
                      <div
                        class="frame-thumb"
                        :class="{ 'is-disabled': !currentStoryboardVersionLocked || mediaProductionBlocked || isHistoricalGovernanceView }"
                        :title="!currentStoryboardVersionLocked ? storyboardLockDisabledReason : (mediaProductionBlocked ? mediaProductionBlockedReason : '')"
                        @click.stop="currentStoryboardVersionLocked && !mediaProductionBlocked && !isHistoricalGovernanceView && !isPendingShotFrame(sb.id, 'storyboard') && (hasStoryboardImage(sb) ? editStoryboardImage(sb) : genStoryboardImage(sb))"
                      >
	                        <img
	                          v-if="getStoryboardImage(sb)"
	                          :src="assetImageSrc(getStoryboardImage(sb))"
	                          class="previewable-image"
	                          @click.stop="openImageViewer(assetImageSrc(getStoryboardImage(sb)), storyboardImageViewerTitle(sb, i))"
	                        />
                        <div v-else class="frame-thumb-empty">
                          <Loader2 v-if="isPendingShotFrame(sb.id, 'storyboard')" :size="14" class="animate-spin" />
                          <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                        </div>
                        <span v-if="getStoryboardImage(sb) && !isHistoricalGovernanceView" class="frame-re">
                          <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
                        </span>
                      </div>
                      <span class="frame-thumb-label">{{ isPendingShotFrame(sb.id, 'storyboard') ? '故事板图生成中' : (hasStoryboardImage(sb) ? '故事板图' : (isHistoricalGovernanceView ? '未生成故事板图' : (!currentStoryboardVersionLocked ? '需锁定后生成' : '生成故事板图'))) }}</span>
	                      <div v-if="visibleImageTaskHistory('storyboard', sb.id).length" class="asset-history-strip frame-history-strip">
	                        <button
	                          v-for="task in visibleImageTaskHistory('storyboard', sb.id)"
	                          :key="task.id"
	                          :class="['asset-history-thumb', 'is-wide', getImageTaskId(task) === getSelectedImageGenId(sb) && 'is-selected']"
                          :title="imageHistoryActionTitle(task, sb)"
	                          @click.stop="previewAndSelectImageHistory(task, sb, storyboardImageViewerTitle(sb, i))"
	                        >
	                          <img :src="assetImageSrc(getImageTaskUrl(task))" />
	                        </button>
	                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Grid Tool Dialog -->
            <GridToolDialog
              v-if="false"
              :open="gridDialog"
              :step="gridStep"
              :mode="gridMode"
              :modes="gridModes"
              :layout="gridLayout"
              :layout-options="gridLayoutOptions"
              :selected="gridSelected"
              :single-target="gridSingleTarget"
              :shots="sbs"
              :can-start="gridCanStart"
              :prompt-loading="gridPromptLoading"
              :prompt-status="gridPromptStatus"
              :summary="gridSummary"
              :auto-layout="gridAutoLayout"
              :prompt-text="gridPromptText"
              :prompt-source="gridPromptSource"
              :cell-prompts="gridCellPrompts"
              :status-text="gridStatusText"
              :image-path="gridImagePath"
              :blank-style="gridBlankStyle"
              :overlay-style="gridOverlayStyle"
              :assignments="gridAssignments"
              :active-cell="activeGridCell"
              :assigned-count="gridAssignedCount"
              :actual-layout="gridActualLayout"
              :assignment-total-pages="gridAssignmentTotalPages"
              :assignment-page="gridAssignmentPage"
              :assignment-page-start="gridAssignmentPageStart"
              :assignment-page-end="gridAssignmentPageEnd"
              :paged-assignments="pagedGridAssignments"
              :assignment-shot-options="gridAssignmentShotOptions"
              :frame-type-options="gridFrameTypeOptions"
              :cell-label="gridCellLabel"
              :cell-title="gridCellTitle"
              :cell-edit-prompt="gridCellEditPrompt"
              :cell-edit-loading="gridCellEditLoading"
              :cell-edit-status="gridCellEditStatus"
              :cell-history="gridCellHistory"
              :cell-history-loading="gridCellHistoryLoading"
              :cell-apply-loading-id="gridCellApplyLoadingId"
              @close="closeGridTool"
              @mode-change="(value) => { gridMode = value; gridSelected = []; gridSingleTarget = null }"
              @layout-change="(value) => { gridLayout = value }"
              @selected-change="(value) => { gridSelected = value }"
              @single-target-change="(value) => { gridSingleTarget = value }"
              @select-all="gridSelectAll"
              @generate-prompt="guardLiveStoryboardAction(() => generateGridPrompt())"
              @start-generate="guardLiveStoryboardAction(() => startGridGen())"
              @step-back="gridStep = Math.max(0, gridStep - 1)"
              @preview-image="openImageViewer('/' + gridImagePath, '故事板图预览')"
              @focus-cell="focusGridCell"
              @cell-edit-prompt-change="(value) => { gridCellEditPrompt = value }"
              @edit-cell="guardLiveStoryboardAction(() => editActiveGridCell())"
              @apply-cell-history="(item) => guardLiveStoryboardAction(() => applyGridCellHistory(item))"
              @assignment-page-change="(value) => { gridAssignmentPage = value }"
              @assignment-change="({ index, field, value }) => guardLiveStoryboardAction(() => updateGridAssignment(index, field, value))"
              @split="guardLiveStoryboardAction(() => doGridSplit())"
              @done-close="handleDoneClose"
            />
          </div>

          <!-- Sub: Videos -->
		          <div v-else-if="prodTab === 'videos'" class="prod-content">
		            <div class="prod-section-bar prod-section-bar-split">
		              <div class="prod-section-summary">
		                <span class="dim" style="font-size:12px">{{ segments.length }} 个片段</span>
		                <span class="tag mono">{{ segmentVideoCount }}/{{ segments.length }} 片段已生成</span>
		                <span v-if="segmentArrangementReady" class="tag tag-accent">分组已保存</span>
		                <span v-else-if="segmentArrangementPending" class="tag tag-warning">编排保存中</span>
		                <span v-if="segmentReviewDone && !videosDone" class="tag tag-warning">
		                  片段已可审片，合成还缺 {{ missingStoryboardVideoCount }} 个镜头视频
		                </span>
		                <span v-if="!currentStoryboardVersionLocked" class="tag tag-warning">需锁定后生成</span>
		              </div>
		              <div class="prod-section-controls">
              <div class="stage-model-control stage-model-control-text">
                <span class="stage-model-label">文本</span>
                <BaseSelect v-model="activeSegmentTextConfigId" :options="textConfigOptions" placeholder="文本模型" searchable style="width:210px" :disabled="isHistoricalGovernanceView" />
              </div>
              <div class="stage-model-control stage-model-control-video">
                <span class="stage-model-label">视频</span>
                <BaseSelect v-model="activeSegmentVideoConfigId" :options="videoConfigOptions" placeholder="视频模型" searchable style="width:220px" :disabled="isHistoricalGovernanceView" />
                <BaseSelect v-model="segmentVideoAspectRatio" :options="segmentVideoAspectRatioOptions" placeholder="画幅" style="width:112px" :disabled="isHistoricalGovernanceView" />
                <BaseSelect v-model="segmentVideoResolution" :options="segmentVideoResolutionOptions" placeholder="分辨率" style="width:104px" :disabled="isHistoricalGovernanceView" />
              </div>
              <label class="inline-check">
                <input v-model="includeStoryboardReference" type="checkbox" :disabled="isHistoricalGovernanceView || !currentStoryboardVersionLocked" />
                <span>带故事板图</span>
              </label>
              <div class="ml-auto flex gap-1">
                <button class="btn btn-sm" :disabled="mediaProductionBlocked || isExportingStage('segments')" :title="mediaProductionBlocked ? mediaProductionBlockedReason : ''" @click="downloadStageAssets('segments')">
                  <Download :size="11" />
                  {{ isExportingStage('segments') ? '导出中...' : '导出片段素材' }}
                </button>
                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="segmentsLoading || !sbs.length || segmentArrangementPending" :title="segmentArrangementDisabledReason" @click="autoArrangeSegments(segmentArrangementReady)">
                  {{ segmentArrangementButtonLabel }}
                </button>
                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="!segments.length || !currentStoryboardVersionLocked" :title="batchSegmentVideosDisabledReason" @click="batchSegmentVideos">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
                  批量生成片段视频
                </button>
              </div>
		              </div>
	            </div>
	              <div v-if="!segments.length" class="step-empty" style="min-height:260px">
	              <div class="empty-title">还没有可生成的视频片段</div>
	              <div class="empty-desc">{{ segmentVideoEmptyDescription }}</div>
	            </div>
	            <div v-else class="prod-grid">
	              <div v-for="(segment, i) in segments" :key="segment.id" class="card prod-card" :class="{ 'is-draft-segment': isSegmentDraft(segment) }">
	                <div class="prod-cover" :style="videoPreviewAspectStyle(segmentPreviewAspectRatio(segment))">
		                  <video
		                    v-if="hasSegmentVideo(segment)"
		                    :src="assetImageSrc(getSegmentVideoPreviewUrl(segment))"
		                    class="prod-video"
		                    controls
	                    preload="metadata"
	                    playsinline
	                    @loadedmetadata="rememberPreviewMediaSize(segmentVideoPreviewKey(segment), $event)"
	                  />
	                  <div v-else class="prod-cover-empty">
	                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
	                  </div>
	                  <span class="prod-idx">#{{ String(i+1).padStart(2,'0') }}</span>
	                </div>
	                <div class="prod-info">
	                  <div class="prod-shot-title truncate" :title="segment.title">{{ segment.title || `片段 #${String(i + 1).padStart(2, '0')}` }}</div>
	                  <div class="prod-desc prod-desc-clamped">{{ segment.description || '暂无描述' }}</div>
	                  <div class="prod-meta-line">{{ segmentDurationValue(segment) }}s · {{ (segment.storyboards || []).length }} 个镜头</div>
	                  <div class="prod-dots">
		                    <span :class="['dot', hasSegmentVideo(segment) && 'ok', isPendingSegmentVideo(segment.id) && 'pending']" /><span style="font-size:10px">{{ isPendingSegmentVideo(segment.id) ? segmentPendingVideoLabel(segment) : '片段视频' }}</span>
	                  </div>
	                  <div class="prod-dots prod-prompt-status" :title="segmentPromptStatusTitle(segment)">
		                    <span :class="['dot', segmentPromptStatusDotClass(segment)]" /><span style="font-size:10px">{{ segmentPromptStatusLabel(segment) }}</span>
	                  </div>
	                  <div class="segment-shot-row">
	                    <span v-for="shot in segment.storyboards || []" :key="shot.id" class="segment-shot-chip">
	                      #{{ String(shot.storyboard_number || shot.storyboardNumber || 0).padStart(2, '0') }}
	                    </span>
	                  </div>
	                  <div class="segment-video-storyboard-ref">
	                    <button
	                      type="button"
	                      class="segment-video-storyboard-thumb"
	                      :disabled="!hasSegmentStoryboardImage(segment)"
	                      @click.stop="hasSegmentStoryboardImage(segment) && openImageViewer(assetImageSrc(getSegmentStoryboardImageUrl(segment)), `${segmentDisplayTitle(segment)} 片段故事板`)"
	                    >
	                      <img v-if="hasSegmentStoryboardImage(segment)" :src="assetImageSrc(getSegmentStoryboardImageUrl(segment))" />
	                      <span v-else>无故事板</span>
	                    </button>
	                    <span>{{ includeStoryboardReference && hasSegmentStoryboardImage(segment) ? '会作为故事板参考图' : '片段故事板参考' }}</span>
	                  </div>
	                  <div v-if="segmentVideoHistory(segment.id).length" class="prod-task-history">
	                    <div class="prod-task-history-head">
	                      <span>视频版本</span>
	                      <span>{{ segmentVideoHistory(segment.id).length }} 个</span>
	                    </div>
	                    <div
	                      v-for="task in segmentVideoHistory(segment.id)"
	                      :key="task.id"
	                      :class="['prod-task-history-item', isCurrentSegmentVideoHistoryTask(task, segment) && 'is-current']"
	                    >
	                      <span v-if="isCurrentSegmentVideoHistoryTask(task, segment)" class="prod-task-current">当前</span>
	                      <span class="mono">#{{ getVideoTaskId(task) }}</span>
	                      <span :class="['prod-task-inline', `is-${videoTaskStatusClass(getVideoTaskStatus(task))}`]">
		                        {{ videoTaskStatusTextForTask(task) }}
	                      </span>
	                      <span>{{ formatVideoTaskTime(getVideoTaskCreatedAt(task)) }}</span>
	                      <span v-if="hasVideoTaskLocalFile(task)">已落地</span>
	                      <span v-if="retainedVideoHistoryReason(task)" class="prod-task-retained" :title="retainedVideoHistoryReason(task)">未启用</span>
	                      <span v-if="taskFailureReason(task)" class="prod-task-error" :title="taskFailureReason(task)">失败原因：{{ taskFailureReason(task) }}</span>
	                      <button
	                        v-if="!isHistoricalGovernanceView && canUseSegmentVideoHistoryTask(task, segment)"
	                        class="btn btn-sm prod-history-use"
	                        @click.stop="selectSegmentVideoHistory(task)"
	                      >使用</button>
	                    </div>
	                  </div>
	                </div>
	                <div class="prod-actions">
	                  <div class="duration-control duration-control-compact">
	                    <input
	                      class="duration-range"
	                      type="range"
	                      :min="segmentVideoDurationMin"
	                      :max="segmentVideoDurationMax"
	                      :value="segmentDurationValue(segment)"
	                      :disabled="isSegmentDurationDisabled(segment)"
	                      @input="setSegmentDurationDraft(segment, $event.target.value)"
	                      @change="updateSegmentDuration(segment, $event.target.value)"
	                    />
	                    <span class="duration-value mono">{{ segmentDurationValue(segment) }}s</span>
	                    <span v-if="isDurationSaving(durationKey('segment', segment.id))" class="duration-saving">保存中...</span>
	                  </div>
	                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="isSegmentDraft(segment) || !currentStoryboardVersionLocked" :title="segmentPromptEditDisabledReason(segment) || segmentPromptStatusTitle(segment)" @click="openSegmentPromptEditor(segment)">
	                    {{ isPendingSegmentPrompt(segment.id) ? '查看 Prompt' : '编辑 Prompt' }}
	                  </button>
		                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="isSegmentDraft(segment) || !currentStoryboardVersionLocked || isPendingSegmentVideo(segment.id)" :title="segmentVideoDisabledReason(segment)" @click="genSegmentVideo(segment)">
	                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
	                    {{ isPendingSegmentVideo(segment.id) ? segmentPendingVideoShortLabel(segment) : (hasSegmentVideo(segment) ? '再生成片段视频' : '生成片段视频') }}
	                  </button>
	                </div>
	              </div>
	            </div>
	          </div>

	          <!-- Sub: Single Shot Videos -->
	          <div v-else-if="prodTab === 'shotVideos'" class="prod-content">
	            <div class="prod-section-bar prod-section-bar-split">
	              <div class="prod-section-summary">
	                <span class="dim" style="font-size:12px">{{ finalShotCount }} 个最终镜头</span>
	                <span class="tag mono">{{ finalShotVideoCount }}/{{ finalShotCount }} 已有视频</span>
	                <span v-if="customShotItems.length" class="tag mono">{{ customShotItems.length }} 个自定义镜头</span>
	                <span v-if="!currentStoryboardVersionLocked" class="tag tag-warning">需锁定后生成</span>
	              </div>
	              <div class="prod-section-controls">
	              <div class="stage-model-control stage-model-control-text">
	                <span class="stage-model-label">文本</span>
	                <BaseSelect v-model="activeShotTextConfigId" :options="textConfigOptions" placeholder="文本模型" searchable style="width:210px" :disabled="isHistoricalGovernanceView" />
	              </div>
	              <div class="stage-model-control stage-model-control-video">
	                <span class="stage-model-label">视频</span>
	                <BaseSelect v-model="activeShotVideoConfigId" :options="videoConfigOptions" placeholder="视频模型" searchable style="width:220px" :disabled="isHistoricalGovernanceView" />
	                <BaseSelect v-model="shotVideoAspectRatio" :options="shotVideoAspectRatioOptions" placeholder="画幅" style="width:112px" :disabled="isHistoricalGovernanceView" />
	                <BaseSelect v-model="shotVideoResolution" :options="shotVideoResolutionOptions" placeholder="分辨率" style="width:104px" :disabled="isHistoricalGovernanceView" />
	              </div>
              <label class="inline-check">
                <input v-model="includeStoryboardReference" type="checkbox" :disabled="isHistoricalGovernanceView || !currentStoryboardVersionLocked" />
                <span>带故事板图</span>
	              </label>
	              <div class="ml-auto flex gap-1">
	                <button class="btn btn-sm" :disabled="mediaProductionBlocked || isExportingStage('storyboards')" :title="mediaProductionBlocked ? mediaProductionBlockedReason : ''" @click="downloadStageAssets('storyboards')">
	                  <Download :size="11" />
	                  {{ isExportingStage('storyboards') ? '导出中...' : '导出镜头素材' }}
	                </button>
	                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="!currentStoryboardVersionLocked" :title="storyboardLockDisabledReason" @click="createCustomRepairShot">+ 添加自定义镜头</button>
	                <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="mediaProductionBlocked || !finalShotCount || !currentStoryboardVersionLocked" :title="batchShotVideosDisabledReason" @click="batchFinalShotVideos">
	                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
	                  批量生成单镜头视频
	                </button>
	              </div>
	              </div>
	            </div>
	            <div v-if="!finalShotItems.length" class="step-empty" style="min-height:260px">
	              <div class="empty-title">还没有可生成的单镜头</div>
	              <div class="empty-desc">先完成分镜拆解，再回到这里生成正式单镜头视频。</div>
	            </div>
	            <div v-else class="prod-grid">
	              <div v-for="(sb, i) in finalShotItems" :key="repairItemKey(sb)" class="card prod-card">
	                <div class="prod-cover" :style="videoPreviewAspectStyle(finalShotPreviewAspectRatio(sb))">
		                  <video
		                    v-if="hasFinalShotVideo(sb)"
		                    :src="'/' + getFinalShotVideoUrl(sb)"
		                    class="prod-video"
		                    controls
		                    preload="metadata"
		                    playsinline
		                    @loadedmetadata="rememberPreviewMediaSize(finalShotPreviewKey(sb), $event)"
		                  />
		                  <img
		                    v-else-if="hasFinalShotCoverImage(sb)"
		                    :src="assetImageSrc(getFinalShotCoverImage(sb))"
		                    class="previewable-image"
		                    @load="rememberPreviewMediaSize(finalShotPreviewKey(sb), $event)"
		                    @click.stop="openImageViewer(assetImageSrc(getFinalShotCoverImage(sb)), finalShotImageViewerTitle(sb, i))"
		                  />
	                  <div v-else class="prod-cover-empty">
	                    <Clapperboard :size="20" />
	                  </div>
	                  <span class="prod-idx">{{ repairItemNumber(sb, i) }}</span>
	                  <span v-if="isPendingFinalShotVideo(sb)" class="prod-overlay-badge">{{ finalShotPendingVideoShortLabel(sb) }}</span>
	                  <span v-else-if="hasFinalShotVideo(sb)" class="prod-overlay-badge">已生成</span>
	                  <span v-if="isCustomRepairShotItem(sb)" class="prod-overlay-badge repair-badge">自定义</span>
	                </div>
	                <div class="prod-info">
	                  <div v-if="isCustomRepairShotItem(sb)" class="repair-title-edit-row">
	                    <input
	                      class="input repair-title-input"
	                      :value="repairDisplayTitle(sb, i)"
	                      :readonly="isHistoricalGovernanceView || !currentStoryboardVersionLocked"
	                      :style="{ color: repairTitleColor(sb) }"
	                      @blur="updateRepairDisplay(sb, { title: $event.target.value })"
	                    />
	                    <input
	                      class="repair-color-input"
	                      type="color"
	                      :value="repairTitleColor(sb)"
	                      :disabled="isHistoricalGovernanceView || !currentStoryboardVersionLocked"
	                      @change="updateRepairDisplay(sb, { title_color: $event.target.value })"
	                    />
	                  </div>
	                  <div v-else class="prod-shot-title truncate" :title="sb.title || sb.description">{{ sb.title || `镜头 #${String(i + 1).padStart(2, '0')}` }}</div>
	                  <textarea
	                    v-if="isCustomRepairShotItem(sb)"
	                    class="textarea repair-desc-input"
	                    rows="3"
	                    :value="repairItemDescription(sb)"
	                    :readonly="isHistoricalGovernanceView || !currentStoryboardVersionLocked"
	                    @blur="updateRepairDisplay(sb, { description: $event.target.value })"
	                  />
	                  <div v-else class="prod-desc prod-desc-clamped">{{ repairItemDescription(sb) }}</div>
	                  <div class="prod-meta-line">{{ repairItemMeta(sb) }}</div>
	                  <div class="prod-dots">
	                    <span :class="['dot', hasFinalShotCoverImage(sb) && 'ok']" /><span style="font-size:10px">{{ isCustomRepairShotItem(sb) ? '首尾帧' : '故事板图' }}</span>
		                    <span :class="['dot', hasFinalShotVideo(sb) && 'ok', isPendingFinalShotVideo(sb) && 'pending']" /><span style="font-size:10px">{{ isPendingFinalShotVideo(sb) ? finalShotPendingVideoLabel(sb) : '单镜头视频' }}</span>
	                  </div>
	                  <div v-if="finalShotVideoHistory(sb).length" class="prod-task-history">
	                    <div class="prod-task-history-head">
	                      <span>视频版本</span>
	                      <span>{{ finalShotVideoHistory(sb).length }} 个</span>
	                    </div>
	                    <div
	                      v-for="task in finalShotVideoHistory(sb)"
	                      :key="getVideoTaskId(task)"
	                      :class="['prod-task-history-item', isCurrentFinalShotVideoHistoryTask(task, sb) && 'is-current']"
	                    >
	                      <span v-if="isCurrentFinalShotVideoHistoryTask(task, sb)" class="prod-task-current">当前</span>
	                      <span class="mono">#{{ getVideoTaskId(task) }}</span>
	                      <span :class="['prod-task-inline', `is-${videoTaskStatusClass(getVideoTaskStatus(task))}`]">
		                        {{ videoTaskStatusTextForTask(task) }}
	                      </span>
	                      <span>{{ formatVideoTaskTime(getVideoTaskCreatedAt(task)) }}</span>
	                      <span v-if="hasVideoTaskLocalFile(task)">已落地</span>
	                      <span v-if="retainedVideoHistoryReason(task)" class="prod-task-retained" :title="retainedVideoHistoryReason(task)">未启用</span>
	                      <span v-if="taskFailureReason(task)" class="prod-task-error" :title="taskFailureReason(task)">失败原因：{{ taskFailureReason(task) }}</span>
	                      <button
	                        v-if="!isHistoricalGovernanceView && canUseFinalShotVideoHistoryTask(task, sb)"
	                        class="btn btn-sm prod-history-use"
	                        @click.stop="selectFinalShotVideoHistory(task, sb)"
	                      >使用</button>
	                    </div>
	                  </div>
	                  <div v-if="finalShotVideoFailMessage(sb)" class="prod-error">{{ finalShotVideoFailMessage(sb) }}</div>
		                  <div class="repair-mode-row">
		                    <button
		                      type="button"
		                      :class="['asset-scope-tab', getShotRepairMode(sb) === 'first_last' && 'active']"
		                      :disabled="isHistoricalGovernanceView || !currentStoryboardVersionLocked"
		                      @click="updateShotRepairMode(sb, 'first_last')"
		                    >首尾帧</button>
		                    <button
		                      type="button"
		                      :class="['asset-scope-tab', getShotRepairMode(sb) === 'all_in_one' && 'active']"
		                      :disabled="isHistoricalGovernanceView || !currentStoryboardVersionLocked"
		                      @click="updateShotRepairMode(sb, 'all_in_one')"
		                    >全能参考</button>
		                  </div>
		                  <div v-if="getShotRepairMode(sb) === 'first_last'" class="repair-frame-row">
		                    <button
		                      type="button"
		                      class="repair-frame-box"
		                      :disabled="isHistoricalGovernanceView || !currentStoryboardVersionLocked || isShotRepairFrameUploading(sb, 'first')"
		                      @click="triggerShotRepairFrameUpload(sb, 'first')"
		                    >
		                      <img v-if="getShotRepairFrameUrl(sb, 'first')" :src="assetImageSrc(getShotRepairFrameUrl(sb, 'first'))" alt="" />
		                      <span v-else>{{ isShotRepairFrameUploading(sb, 'first') ? '上传中' : '+ 首帧' }}</span>
		                    </button>
		                    <button
		                      type="button"
		                      class="repair-frame-box"
		                      :disabled="isHistoricalGovernanceView || !currentStoryboardVersionLocked || isShotRepairFrameUploading(sb, 'last')"
		                      @click="triggerShotRepairFrameUpload(sb, 'last')"
		                    >
		                      <img v-if="getShotRepairFrameUrl(sb, 'last')" :src="assetImageSrc(getShotRepairFrameUrl(sb, 'last'))" alt="" />
		                      <span v-else>{{ isShotRepairFrameUploading(sb, 'last') ? '上传中' : '+ 尾帧' }}</span>
		                    </button>
		                  </div>
		                </div>
		                <div class="prod-actions">
		                  <div class="duration-control duration-control-compact">
		                    <input
		                      class="duration-range"
		                      type="range"
		                      :min="shotVideoDurationMin"
		                      :max="shotVideoDurationMax"
		                      :value="finalShotDurationValue(sb)"
		                      :disabled="isFinalShotDurationDisabled(sb)"
		                      @input="setFinalShotDurationDraft(sb, $event.target.value)"
		                      @change="updateFinalShotDuration(sb, $event.target.value)"
		                    />
		                    <span class="duration-value mono">{{ finalShotDurationValue(sb) }}s</span>
		                    <span v-if="isDurationSaving(finalShotDurationKey(sb))" class="duration-saving">保存中...</span>
		                  </div>
		                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="mediaProductionBlocked || !currentStoryboardVersionLocked" :title="finalShotPromptEditDisabledReason(sb)" @click="openFinalShotPromptEditor(sb)">
		                    编辑 Prompt
		                  </button>
	                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="mediaProductionBlocked || !currentStoryboardVersionLocked || isPendingFinalShotVideo(sb)" :title="finalShotVideoDisabledReason(sb)" @click="genFinalShotVideo(sb)">
		                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
		                    {{ isPendingFinalShotVideo(sb) ? finalShotPendingVideoShortLabel(sb) : (hasFinalShotVideo(sb) ? '重新生成' : '生成视频') }}
		                  </button>
		                  <button v-if="!isHistoricalGovernanceView && isCustomRepairShotItem(sb)" class="btn btn-sm btn-ghost" :disabled="!currentStoryboardVersionLocked" :title="storyboardLockDisabledReason" @click="deleteCustomRepairShot(sb)">删除</button>
		                </div>
		              </div>
		            </div>
		          </div>

	          <!-- Sub: Compose -->
		          <div v-else-if="prodTab === 'compose'" class="prod-content">
	            <div class="prod-section-bar">
	              <span class="dim" style="font-size:12px">{{ sbs.length }} 个镜头</span>
	              <span class="tag mono">{{ composedCount }}/{{ sbs.length }} 已合成</span>
	              <span v-if="missingStoryboardVideoCount > 0" class="tag tag-warning">缺 {{ missingStoryboardVideoCount }} 个镜头视频</span>
	              <div class="ml-auto flex gap-1">
	                <button
	                  v-if="!isHistoricalGovernanceView"
	                  class="btn btn-sm"
	                  :disabled="mediaProductionBlocked || storyboardVideoCount === 0"
	                  :title="mediaProductionBlocked ? mediaProductionBlockedReason : (storyboardVideoCount === 0 ? '需要先生成单镜头视频；片段视频只用于审片和查漏补缺' : '')"
	                  @click="batchCompose"
	                >
	                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
	                  批量合成
                </button>
              </div>
            </div>
            <div class="prod-grid">
              <div v-for="(sb, i) in sbs" :key="sb.id" class="card prod-card">
                <div class="prod-cover" :style="videoPreviewAspectStyle(storyboardPreviewAspectRatio(sb))">
                  <video
                    v-if="hasComposed(sb)"
                    :src="'/' + getComposedVideoUrl(sb)"
                    class="prod-video"
                    controls
                    preload="metadata"
                    playsinline
                    @loadedmetadata="rememberPreviewMediaSize(storyboardVideoPreviewKey(sb), $event)"
                  />
                  <video
                    v-else-if="hasVid(sb)"
                    :src="'/' + getVideoUrl(sb)"
                    class="prod-video"
                    controls
                    preload="metadata"
                    playsinline
                    @loadedmetadata="rememberPreviewMediaSize(storyboardVideoPreviewKey(sb), $event)"
                  />
	                  <img
	                    v-else-if="hasStoryboardImage(sb)"
	                    :src="assetImageSrc(getStoryboardImage(sb))"
	                    class="previewable-image"
	                    @load="rememberPreviewMediaSize(storyboardVideoPreviewKey(sb), $event)"
	                    @click.stop="openImageViewer(assetImageSrc(getStoryboardImage(sb)), storyboardImageViewerTitle(sb, i))"
	                  />
                  <div v-else class="prod-cover-empty">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
                  </div>
                  <span class="prod-idx">#{{ String(i+1).padStart(2,'0') }}</span>
                  <span v-if="hasComposed(sb)" class="prod-overlay-badge">已合成</span>
                </div>
                <div class="prod-info">
                  <div class="prod-desc truncate">{{ sb.description || sb.title || '—' }}</div>
                  <div class="prod-meta-line">{{ sb.shot_type || sb.shotType || '未设景别' }} · {{ sb.duration || 10 }}s</div>
	                  <div class="prod-dots">
	                    <span :class="['dot', hasVid(sb) && 'ok']" /><span style="font-size:10px">视频</span>
	                    <span :class="['dot', hasTTS(sb) && 'ok']" /><span style="font-size:10px">配音</span>
	                    <span :class="['dot', hasComposed(sb) && 'ok', isPendingCompose(sb.id) && 'pending']" /><span style="font-size:10px">{{ isPendingCompose(sb.id) ? '合成中' : '合成' }}</span>
	                  </div>
	                  <div v-if="videoTaskHistory(sb.id).length" class="prod-task-history">
	                    <div class="prod-task-history-head">
	                      <span>镜头视频版本</span>
	                      <span>{{ videoTaskHistory(sb.id).length }} 个</span>
	                    </div>
	                    <div
	                      v-for="task in videoTaskHistory(sb.id)"
	                      :key="getVideoTaskId(task)"
	                      :class="['prod-task-history-item', isCurrentVideoHistoryTask(task, sb) && 'is-current']"
	                    >
	                      <span v-if="isCurrentVideoHistoryTask(task, sb)" class="prod-task-current">当前</span>
	                      <span class="mono">#{{ getVideoTaskId(task) }}</span>
	                      <span :class="['prod-task-inline', `is-${videoTaskStatusClass(getVideoTaskStatus(task))}`]">
	                        {{ videoTaskStatusTextForTask(task) }}
	                      </span>
	                      <span>{{ formatVideoTaskTime(getVideoTaskCreatedAt(task)) }}</span>
	                      <span v-if="hasVideoTaskLocalFile(task)">已落地</span>
	                      <span v-if="retainedVideoHistoryReason(task)" class="prod-task-retained" :title="retainedVideoHistoryReason(task)">未启用</span>
	                      <span v-if="taskFailureReason(task)" class="prod-task-error" :title="taskFailureReason(task)">失败原因：{{ taskFailureReason(task) }}</span>
	                      <button
	                        v-if="!isHistoricalGovernanceView && canUseVideoHistoryTask(task, sb)"
	                        class="btn btn-sm prod-history-use"
	                        @click.stop="selectVideoHistory(task, sb.id)"
	                      >使用</button>
	                    </div>
	                  </div>
	                  <div v-if="composeHistory(sb.id).length" class="prod-task-history">
                    <div class="prod-task-history-head">
                      <span>合成版本</span>
                      <span>{{ composeHistory(sb.id).length }} 个</span>
                    </div>
                    <div
                      v-for="item in composeHistory(sb.id)"
                      :key="getComposeHistoryId(item)"
                      :class="['prod-task-history-item', isCurrentComposeHistory(item, sb) && 'is-current']"
                    >
                      <span v-if="isCurrentComposeHistory(item, sb)" class="prod-task-current">当前</span>
                      <span class="mono">#{{ getComposeHistoryId(item) }}</span>
                      <span :class="['prod-task-inline', `is-${composeHistoryStatusClass(getComposeHistoryStatus(item))}`]">
                        {{ composeHistoryStatusText(getComposeHistoryStatus(item)) }}
                      </span>
                      <span>{{ formatVideoTaskTime(getComposeHistoryCreatedAt(item)) }}</span>
                      <span v-if="getComposeHistoryDuration(item)">{{ getComposeHistoryDuration(item) }}s</span>
                      <span v-if="taskFailureReason(item)" class="prod-task-error" :title="taskFailureReason(item)">失败原因：{{ taskFailureReason(item) }}</span>
                      <button
                        v-if="!isHistoricalGovernanceView && canUseComposeHistory(item, sb)"
                        class="btn btn-sm prod-history-use"
                        :disabled="composeHistoryApplyingId === getComposeHistoryId(item)"
                        @click.stop="selectComposeHistory(item, sb)"
                      >{{ composeHistoryApplyingId === getComposeHistoryId(item) ? '使用中' : '使用' }}</button>
                    </div>
                  </div>
                  <div v-if="composeFailMessage(sb.id)" class="prod-error">{{ composeFailMessage(sb.id) }}</div>
                  <div v-else-if="hasVid(sb) && !hasTTS(sb)" class="dim" style="font-size:11px">未单独配音时，会优先沿用视频原声</div>
                </div>
                <div class="prod-actions">
                  <button v-if="!isHistoricalGovernanceView" class="btn btn-sm" :disabled="mediaProductionBlocked || !canComposeShot(sb)" :title="composeShotDisabledReason(sb)" @click="doCompose(sb)">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
                    {{ isPendingCompose(sb.id) ? '合成中' : (hasComposed(sb) ? '重新合成' : '开始合成') }}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- Production Navigator -->
        </template>
      </div>

      <!-- ===== EXPORT PANEL ===== -->
      <div v-else class="content-panel">
        <div v-if="!sbs.length" class="step-empty" style="flex:1">
          <div class="empty-visual">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </div>
          <div class="empty-title">尚未准备就绪</div>
          <div class="empty-desc">请先完成分镜和制作流程</div>
          <button class="btn btn-primary" @click="panel = 'script'">前往剧本</button>
        </div>
        <div v-else class="export-split">
          <div class="export-main">
            <template v-if="mergeUrl">
              <video :src="'/' + mergeUrl" controls class="export-video" />
              <div class="export-bar">
                <span class="tag tag-success">拼接完成</span>
                <span class="dim" style="font-size:12px">{{ sbs.length }} 镜头 · {{ totalDuration }}s</span>
                <a :href="'/' + mergeUrl" download class="btn btn-primary ml-auto">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                  下载视频
                </a>
              </div>
              <div v-if="mergeCurrentWarning" class="prod-task-warning">{{ mergeCurrentWarning }}</div>
            </template>
            <template v-else>
              <div class="step-empty">
                <div class="empty-visual">
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
                </div>
                <div class="empty-title">拼接全集视频</div>
                <div class="empty-desc">{{ exportReadyHint }}</div>
                <button v-if="!isHistoricalGovernanceView" class="btn btn-primary" :disabled="!canExport" :title="exportReadyHint" @click="doMerge" style="margin-top:12px">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>
                  开始拼接
                </button>
              </div>
            </template>
            <div v-if="mergeHistoryLoading || mergeHistory.length" class="merge-history-panel">
              <div class="merge-history-head">
                <span>成片历史</span>
                <span>{{ mergeHistoryLoading ? '读取中' : `${mergeHistory.length} 个版本` }}</span>
              </div>
              <div v-if="mergeHistory.length" class="merge-history-list">
                <button
                  v-for="item in mergeHistory"
                  :key="getMergeHistoryId(item)"
                  :class="['merge-history-item', isCurrentMergeHistory(item) && 'is-current']"
                  :disabled="mergeHistoryApplyingId === getMergeHistoryId(item) || !canUseMergeHistory(item)"
                  @click="selectMergeHistory(item)"
                >
                  <span v-if="isCurrentMergeHistory(item)" class="prod-task-current">当前</span>
                  <span class="mono">#{{ getMergeHistoryId(item) }}</span>
                  <span :class="['prod-task-inline', `is-${mergeHistoryStatusClass(getMergeHistoryStatus(item))}`]">
                    {{ mergeHistoryStatusText(getMergeHistoryStatus(item)) }}
                  </span>
                  <span>{{ formatVideoTaskTime(getMergeHistoryCreatedAt(item)) }}</span>
                  <span v-if="getMergeHistoryDuration(item)">{{ getMergeHistoryDuration(item) }}s</span>
                  <span v-if="isArchivedMergeHistory(item) && !isCurrentMergeHistory(item)">历史</span>
                  <span v-if="taskFailureReason(item)" class="prod-task-error" :title="taskFailureReason(item)">失败原因：{{ taskFailureReason(item) }}</span>
                  <span v-if="canUseMergeHistory(item)" class="merge-history-use">{{ mergeHistoryApplyingId === getMergeHistoryId(item) ? '使用中' : '使用' }}</span>
                </button>
              </div>
            </div>
          </div>
          <div class="export-list">
            <div class="export-list-head">镜头概览</div>
            <div class="export-list-body">
              <div v-for="(sb, i) in sbs" :key="sb.id" class="exp-row">
                <span class="mono dim" style="font-size:10px">#{{ String(i+1).padStart(2,'0') }}</span>
                <span class="truncate" style="flex:1;font-size:11px">{{ sb.description || sb.title || '—' }}</span>
                <span :class="['dot', hasComposed(sb) && 'ok']" />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-if="showBottomBubble" class="step-bubble">
        <button
          v-if="panel === 'script'"
          class="bubble-btn"
          :disabled="scriptStep === 0"
          @click="goPrevStep"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>
          </svg>
          {{ prevStepLabel || '上一步' }}
        </button>
        <button
          v-else-if="panel === 'production'"
          class="bubble-btn"
          :disabled="!prevMainProdTab"
          @click="goPrevProd"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>
          </svg>
          {{ prevMainProdTab?.label || '上一步' }}
        </button>

        <div class="bubble-dots">
          <button
            v-for="step in bubbleSteps"
            :key="step.key"
            :class="['bubble-dot', { done: step.done, current: step.key === activeBubbleKey }]"
            @click="goSubStep(step.key)"
            :title="step.label"
          ></button>
        </div>

        <button
          v-if="panel === 'script'"
          class="bubble-btn primary"
          :disabled="!canGoNext || isSavingRaw || isSavingScript"
          :title="scriptNextDisabledReason"
          @click="goNextStep"
        >
          {{ nextStepLabel || '下一步' }}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>
          </svg>
        </button>
        <button
	          v-else-if="panel === 'production'"
	          class="bubble-btn primary"
	          :disabled="segmentContextBulkRefreshing || (panel === 'production' && !nextMainProdTab && !canExport)"
          :title="productionNextDisabledReason"
          @click="goNextProd"
        >
          {{ nextMainProdTab?.label || '进入导出' }}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>
          </svg>
        </button>
        <span v-if="bottomActionDisabledReason" class="bubble-disabled-reason">{{ bottomActionDisabledReason }}</span>
      </div>

      <div v-if="imageViewer.open && imageViewer.src" class="overlay image-viewer-overlay image-preview-overlay" @click.self="closeImageViewer">
        <div class="card image-viewer-dialog">
          <div class="image-viewer-head">
            <div class="image-viewer-title">{{ imageViewer.title || '图片预览' }}</div>
            <button class="btn btn-ghost btn-icon" @click="closeImageViewer">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="image-viewer-body">
            <img :src="imageViewer.src" :alt="imageViewer.title || '图片预览'" class="image-viewer-img" />
          </div>
        </div>
      </div>

      <div v-if="assetEditor.open" class="overlay image-viewer-overlay" @click.self="closeAssetEditor">
        <div class="card asset-editor-dialog">
          <div class="image-viewer-head">
            <div class="image-viewer-title">{{ assetEditorTitle }}</div>
            <button class="btn btn-ghost btn-icon" @click="closeAssetEditor">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="asset-editor-body">
            <div class="asset-editor-media">
              <div
                :class="[
                  'asset-editor-preview',
                  assetEditorDragActive && 'is-drag-over',
                  (isHistoricalGovernanceView || assetEditorUploading) && 'is-upload-disabled',
                ]"
                @dragenter.prevent.stop="onAssetEditorDragEnter"
                @dragover.prevent.stop="onAssetEditorDragOver"
                @dragleave.prevent.stop="onAssetEditorDragLeave"
                @drop.prevent.stop="onAssetEditorDrop"
              >
                <img
                  v-if="assetEditorImage"
                  :src="assetImageSrc(assetEditorImage)"
                  class="previewable-image"
                  @click.stop="openImageViewer(assetImageSrc(assetEditorImage), assetEditorTitle)"
                />
                <div v-else class="asset-cover-empty">
                  <ImageIcon :size="28" />
                </div>
                <div v-if="!isHistoricalGovernanceView" class="asset-editor-drop-overlay">
                  <Upload :size="18" />
                  <span>{{ assetEditorUploading ? '上传中' : '拖入图片上传' }}</span>
                </div>
              </div>
              <div v-if="assetEditorHistory.length" class="asset-editor-history">
                <button
                  v-for="task in assetEditorHistory"
                  :key="task.id"
                  :class="['asset-history-thumb', 'is-wide', getImageTaskId(task) === assetEditorSelectedImageGenId && 'is-selected']"
                  :title="assetEditorHistoryActionTitle(task)"
                  @click.stop="previewAndSelectAssetEditorHistory(task)"
                >
                  <img :src="assetImageSrc(getImageTaskUrl(task))" />
                </button>
              </div>
              <div v-else class="asset-editor-empty-history">暂无生成历史</div>
              <label v-if="assetEditorSelectedTask" class="asset-editor-version-field">
                <span class="field-label">当前图版本名</span>
                <input
                  v-model="assetEditorVersionLabelDraft"
                  class="input"
                  :disabled="assetEditorVersionLabelSaving"
                  :readonly="isHistoricalGovernanceView"
                  placeholder="标准版 / 受伤版 / 雨夜版"
                  @blur="saveAssetEditorVersionLabel"
                  @keydown.enter.prevent="saveAssetEditorVersionLabel"
                />
                <span class="asset-editor-hint">当前版本 #{{ getImageTaskId(assetEditorSelectedTask) }}</span>
              </label>
            </div>
            <div class="asset-editor-form">
              <div class="asset-editor-kind-row">
                <span class="asset-scope-chip is-global">{{ assetEditorKindLabel }}</span>
                <button
                  v-if="assetEditorCanSwitchScope && !isHistoricalGovernanceView"
                  type="button"
                  :class="['asset-scope-chip', assetEditorDraft.isGlobal && 'is-global']"
                  @click="assetEditorDraft.isGlobal = !assetEditorDraft.isGlobal"
                >{{ assetEditorDraft.isGlobal ? '通用' : '本集' }}</button>
              </div>
              <label class="field">
                <span class="field-label">名称</span>
                <input v-model="assetEditorDraft.name" class="input" :readonly="isHistoricalGovernanceView" />
              </label>
              <label v-if="assetEditor.kind === 'character'" class="field">
                <span class="field-label">角色 / 音色</span>
                <input v-model="assetEditorDraft.role" class="input" :readonly="isHistoricalGovernanceView" placeholder="角色定位" />
                <div class="asset-editor-hint">{{ assetEditorVoiceLabel }}</div>
              </label>
              <label v-else-if="assetEditor.kind === 'scene'" class="field">
                <span class="field-label">时间</span>
                <input v-model="assetEditorDraft.time" class="input" :readonly="isHistoricalGovernanceView" placeholder="日/夜/清晨等" />
              </label>
              <label v-else-if="assetEditor.kind === 'prop'" class="field">
                <span class="field-label">类型</span>
                <input v-model="assetEditorDraft.type" class="input" :readonly="isHistoricalGovernanceView" placeholder="道具类型" />
              </label>
              <label class="field">
                <span class="field-label">{{ assetEditorDescriptionLabel }}</span>
                <textarea v-model="assetEditorDraft.description" class="textarea" rows="4" :readonly="isHistoricalGovernanceView" />
              </label>
              <label class="field">
                <span class="field-label">生成 Prompt</span>
                <textarea v-model="assetEditorDraft.prompt" class="textarea" rows="4" :readonly="isHistoricalGovernanceView" />
              </label>
              <div class="asset-editor-actions">
                <button class="btn btn-sm" :disabled="isHistoricalGovernanceView || assetEditorUploading" @click="triggerAssetEditorUpload">
                  <Upload :size="11" />
                  {{ assetEditorUploading ? '上传中' : '本地上传' }}
                </button>
                <button
                  class="btn btn-sm"
                  :disabled="isHistoricalGovernanceView || assetEditorSaving || assetEditorGenerateBusy || assetEditorCancelingImage || (!assetEditorImagePending && !assetEditorGenerationPrompt.trim())"
                  @click="assetEditorImagePending ? cancelAssetEditorImageGeneration() : generateAssetEditorImage()"
                >
                  {{ assetEditorCancelingImage ? '停止中' : assetEditorImagePending ? '停止生成' : assetEditorGenerateBusy ? '提交中' : 'AI 生成' }}
                </button>
                <button class="btn btn-primary btn-sm ml-auto" :disabled="isHistoricalGovernanceView || assetEditorSaving" @click="saveAssetEditor()">
                  {{ assetEditorSaving ? '保存中' : '保存' }}
                </button>
              </div>
              <input ref="assetEditorFileInput" class="sr-only-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="uploadAssetEditorImage" />
            </div>
          </div>
        </div>
      </div>

      <PromptEditorDialog
        :open="promptEditor.open"
        :kind="promptEditor.kind"
        :title="promptEditor.title"
        :prompt="promptEditor.prompt"
        :confirm-label="promptEditor.confirmLabel"
        :submitting="promptEditor.submitting"
        :saving="promptEditor.saving"
        :reference-preview="promptEditorReferencePreview"
        :reference-assets="promptEditorReferenceCards"
        :reference-limit="promptEditorReferenceLimit"
        :reference-issue="promptEditorReferenceIssue"
        :submit-disabled="!!promptEditorReferenceIssue || (promptEditor.kind === 'video' && isPendingVideo(promptEditor.targetId))"
        :can-undo="promptEditor.prompt !== promptEditor.originalPrompt"
        :add-reference-loading="promptReferenceUploading"
        :reference-mode="promptEditor.kind === 'video'"
        :compile-status="promptEditor.compileStatus"
        :compile-error="promptEditor.compileError"
        :compile-completed-label="promptEditor.compiledAt ? `${formatVideoTaskTime(promptEditor.compiledAt)} 生成，可编辑后提交。` : ''"
        :last-compiled-prompt="promptEditor.lastCompiledPrompt"
        :on-generate-prompt="promptEditor.kind === 'video' ? generatePromptEditorVideoPrompt : undefined"
        :on-optimize-prompt="promptEditor.kind === 'video' ? optimizePromptEditorVideoPrompt : undefined"
        :on-cancel-generate-prompt="promptEditor.kind === 'video' ? cancelPromptEditorVideoCompile : undefined"
        :image-src="assetImageSrc"
        :on-preview-reference="previewPromptReferenceAsset"
        :on-close="closePromptEditor"
        :on-reset="resetPromptEditor"
        :on-undo="undoPromptEditor"
        :on-save-prompt="promptEditor.kind === 'video' ? savePromptEditorVideoPrompt : undefined"
        :on-submit="submitPromptEditor"
        :on-add-reference="triggerPromptReferenceUpload"
        :on-save-reference-as-asset="savePromptReferenceAsAsset"
        @update:prompt="(value) => { promptEditor.prompt = value }"
      />
      <input ref="promptReferenceFileInput" class="sr-only-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="uploadPromptReference" />

      <PromptEditorDialog
        :open="segmentStoryboardPromptEditor.open"
        kind="image"
        :title="segmentStoryboardPromptEditor.title"
        :prompt="segmentStoryboardPromptEditor.prompt"
        confirm-label="按此 Prompt 生成故事板"
        :submitting="segmentStoryboardPromptEditor.saving"
        :reference-preview="segmentStoryboardPromptReferencePreview"
        :reference-assets="segmentStoryboardPromptReferenceCards"
        :reference-limit="imageReferenceLimit"
        :reference-issue="segmentStoryboardPromptReferenceIssue"
        :submit-disabled="!!segmentStoryboardPromptReferenceIssue"
        :can-undo="segmentStoryboardPromptEditor.prompt !== segmentStoryboardPromptEditor.originalPrompt"
        :add-reference-loading="segmentStoryboardPromptReferenceUploading"
        :image-src="assetImageSrc"
        :on-preview-reference="previewPromptReferenceAsset"
        context-label="片段故事板"
        :reference-mode="true"
        reset-label="刷新资产链接"
        foot-copy="关闭会自动保存当前 Prompt；只有点击生成才会创建新故事板版本。刷新资产链接会重新搜索当前片段资产。"
        :on-close="closeSegmentStoryboardPromptEditor"
        :on-reset="refreshSegmentStoryboardPromptAssetLinks"
        :on-undo="resetSegmentStoryboardPromptEditor"
        :on-submit="submitSegmentStoryboardPromptEditor"
        :on-add-reference="triggerSegmentStoryboardPromptReferenceUpload"
        :on-save-reference-as-asset="savePromptReferenceAsAsset"
        @update:prompt="(value) => { segmentStoryboardPromptEditor.prompt = value }"
      />
      <input ref="segmentStoryboardPromptReferenceFileInput" class="sr-only-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="uploadSegmentStoryboardPromptReference" />

      <PromptEditorDialog
        :open="segmentPromptEditor.open"
        kind="video"
        :title="segmentPromptEditor.title"
        :prompt="segmentPromptEditor.prompt"
        confirm-label="按此 Prompt 生成片段视频"
        :submitting="segmentPromptEditor.submitting"
        :saving="segmentPromptEditor.saving"
        :reference-preview="segmentPromptReferencePreview"
        :reference-assets="segmentPromptReferenceCards"
        :reference-limit="segmentVideoMaxReferenceImages"
        :reference-issue="segmentPromptReferenceIssue"
        :submit-disabled="!!segmentPromptReferenceIssue || isPendingSegmentVideo(segmentPromptEditor.segmentId)"
        :can-undo="segmentPromptEditor.prompt !== segmentPromptEditor.originalPrompt"
        :add-reference-loading="segmentPromptReferenceUploading"
        :image-src="assetImageSrc"
        :on-preview-reference="previewPromptReferenceAsset"
        context-label="片段"
        :reference-mode="true"
        :compile-status="segmentPromptEditor.compileStatus"
        :compile-error="segmentPromptEditor.compileError"
        :compile-pending-label="segmentPromptEditor.compilePendingLabel"
        :compile-completed-label="segmentPromptEditor.compiledAt ? `${formatVideoTaskTime(segmentPromptEditor.compiledAt)} 生成，可编辑后提交。` : ''"
        :last-compiled-prompt="segmentPromptEditor.lastCompiledPrompt"
        :on-generate-prompt="generateSegmentPromptEditorPrompt"
        :on-optimize-prompt="optimizeSegmentPromptEditorPrompt"
        :on-cancel-generate-prompt="cancelSegmentPromptCompile"
        :on-close="closeSegmentPromptEditor"
        :on-reset="refreshSegmentPromptAssetLinks"
        :on-undo="resetSegmentPromptEditor"
        :on-save-prompt="saveSegmentPromptEditor"
        :on-submit="submitSegmentPromptEditor"
        :on-add-reference="triggerSegmentPromptReferenceUpload"
        :on-save-reference-as-asset="savePromptReferenceAsAsset"
        @update:prompt="(value) => { segmentPromptEditor.prompt = value }"
      />
      <input ref="segmentPromptReferenceFileInput" class="sr-only-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="uploadSegmentPromptReference" />

      <PromptEditorDialog
        :open="shotRepairPromptEditor.open"
        kind="video"
        :title="shotRepairPromptEditor.title"
        :prompt="shotRepairPromptEditor.prompt"
        confirm-label="按此 Prompt 生成视频"
        :submitting="shotRepairPromptEditor.submitting"
        :saving="shotRepairPromptEditor.saving"
        :reference-preview="shotRepairPromptReferencePreview"
        :reference-assets="shotRepairPromptReferenceCards"
        :reference-limit="shotRepairPromptReferenceLimit"
        :reference-issue="shotRepairPromptReferenceIssue"
        :submit-disabled="!!shotRepairPromptReferenceIssue || (shotRepairPromptTarget && isPendingFinalShotVideo(shotRepairPromptTarget))"
        :can-undo="shotRepairPromptEditor.prompt !== shotRepairPromptEditor.originalPrompt"
        :add-reference-loading="shotRepairPromptReferenceUploading"
        :image-src="assetImageSrc"
        :on-preview-reference="previewPromptReferenceAsset"
        context-label="单镜头"
        :reference-mode="true"
        :compile-status="shotRepairPromptEditor.compileStatus"
        :compile-error="shotRepairPromptEditor.compileError"
        :compile-pending-label="shotRepairPromptEditor.compilePendingLabel"
        :compile-completed-label="shotRepairPromptEditor.compiledAt ? `${formatVideoTaskTime(shotRepairPromptEditor.compiledAt)} 生成，可编辑后提交。` : ''"
        :last-compiled-prompt="shotRepairPromptEditor.lastCompiledPrompt"
        :on-generate-prompt="generateShotRepairPromptEditorPrompt"
        :on-cancel-generate-prompt="cancelShotRepairPromptCompile"
        :on-close="closeShotRepairPromptEditor"
        :on-reset="refreshShotRepairPromptAssetLinks"
        :on-undo="resetShotRepairPromptEditor"
        :on-save-prompt="saveShotRepairPromptEditor"
        :on-submit="submitShotRepairPromptEditor"
        :on-add-reference="triggerShotRepairPromptReferenceUpload"
        :on-save-reference-as-asset="savePromptReferenceAsAsset"
        @update:prompt="(value) => { shotRepairPromptEditor.prompt = value }"
      />
      <input ref="shotRepairPromptReferenceFileInput" class="sr-only-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="uploadShotRepairPromptReference" />
      <input ref="shotRepairFrameFileInput" class="sr-only-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="uploadShotRepairFrame" />

      <div v-if="rebreakDialog.open" class="overlay image-viewer-overlay" @click.self="closeRebreakDialog">
        <div class="card prompt-editor-dialog">
          <div class="image-viewer-head">
            <div class="image-viewer-title">{{ rebreakDialogTitle }}</div>
            <button class="btn btn-ghost btn-icon" @click="closeRebreakDialog">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="prompt-editor-body">
            <div class="prompt-editor-copy">{{ rebreakDialogCopy }}</div>
            <div v-if="rebreakIsFullScriptMode" class="rebreak-plain-card">
              <div class="rebreak-plain-title">这次会完全从剧本重新拆</div>
              <div class="rebreak-plain-text">系统只看当前剧本、人物、场景和道具，不参考这版镜头怎么切。原版本会保留，你可以生成后再比较。</div>
            </div>
            <textarea v-else v-model="rebreakDialog.instruction" class="textarea" rows="7" :placeholder="rebreakDialogPlaceholder" />
          </div>
          <div class="dialog-foot">
            <div class="dialog-foot-copy">{{ rebreakDialogFootCopy }}</div>
            <button v-if="!rebreakIsFullScriptMode" class="btn" :disabled="rebreakDialog.submitting || rebreakDialog.instruction === rebreakOriginalInstruction" @click="undoRebreakInstruction">撤销</button>
            <button class="btn" @click="closeRebreakDialog">取消</button>
            <button class="btn btn-primary" :disabled="rebreakDialogSubmitDisabled" @click="submitRebreak">
              {{ rebreakDialog.submitting ? '创建中...' : rebreakDialogConfirmLabel }}
            </button>
          </div>
        </div>
      </div>
    </main>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import {
  Users, MapPin, Video, ImageIcon, Layers, Mic2, FileText, Package, Loader2, Clapperboard, Download, Volume2, Upload, Trash2,
} from 'lucide-vue-next'
import { assetGovernanceAPI, characterAPI, composeAPI, customReferenceAPI, customRepairShotAPI, exportAPI, imageAPI, mergeAPI, promptReferenceAPI, propAPI, sceneAPI, segmentAPI, storyboardAPI, uploadAPI, videoAPI, videoPromptCompileAPI } from '~/composables/useApi'
import { useAgent } from '~/composables/useAgent'
import { usePolling } from '~/composables/usePolling'
import BaseSelect from '~/components/BaseSelect.vue'
import BaseActionMenu from '~/components/BaseActionMenu.vue'
import WorkbenchSidebar from '~/components/workbench/WorkbenchSidebar.vue'
import PromptEditorDialog from '~/components/workbench/PromptEditorDialog.vue'
import GridToolDialog from '~/components/workbench/GridToolDialog.vue'
import { useEpisodeWorkbenchStatus } from '~/composables/workbench/useEpisodeWorkbenchStatus'
import { useEpisodeScriptWorkflow } from '~/composables/workbench/useEpisodeScriptWorkflow'
import { useEpisodePrompting } from '~/composables/workbench/useEpisodePrompting'
import { useStoryboardGridTool } from '~/composables/workbench/useStoryboardGridTool'
import {
  isGenerationCompleted,
  isGenerationFailed,
  isGenerationPending,
  normalizeGenerationStatus,
  resolveTerminalMediaPath,
} from '~/composables/workbench/generationStatus'
import {
  createVideoPromptEditorState,
  markPromptSaved as markVideoPromptSaved,
  setCompileFailed,
  setCompileIdle,
  setCompilePendingPhase,
  setCompiledPrompt as setCompiledVideoPrompt,
} from '~/composables/workbench/videoPromptCompileState'
import {
  applyBackendPromptReferenceValidation,
  buildPromptReferenceModel,
  replaceLooseReferenceTokens as replaceSharedLooseReferenceTokens,
  refreshPromptAssetLinks as refreshSharedPromptAssetLinks,
} from '~/composables/workbench/promptReferences'
import { createVideoGenerationPollCheck } from '~/composables/workbench/videoGenerationPolling'

definePageMeta({
  layout: 'studio',
  key: route => route.fullPath,
})

const route = useRoute()
const router = useRouter()
const dramaId = Number(route.params.id)
const episodeNumber = Number(route.params.episodeNumber)

const drama = ref(null)
const episode = ref(null)
const chars = ref([])
const scenes = ref([])
const propsList = ref([])
const customRefs = ref([])
const promptScopedCustomRefs = ref([])
const sbs = ref([])
const customRepairShots = ref([])
const segments = ref([])
const segmentsLoading = ref(false)
const segmentContextBulkRefreshing = ref(false)
const segmentContextBulkProgress = ref({ done: 0, total: 0, current: '' })
const segmentBoundaryDrag = ref({
  sourceIndex: -1,
  shotIndex: -1,
  storyboardId: 0,
  targetIndex: -1,
})
const segmentGroupingDraftGroups = ref([])
const segmentGroupingSelection = ref({ anchorId: 0, endId: 0 })
const segmentGroupingUndoStack = ref([])
const segmentGroupingDirty = ref(false)
const SEGMENT_GROUPING_BACKEND_MAX_SECONDS = 15
const SEGMENT_GROUPING_DEFAULT_MIN_SECONDS = 10
const SEGMENT_GROUPING_UNDO_LIMIT = 20
const SEGMENT_ARRANGE_PENDING_STORAGE_PREFIX = 'huobao:segment-arrange:v1'
const WORKBENCH_VIEW_STORAGE_PREFIX = 'huobao:workbench-view:v1'
const ASSET_DISPLAY_ORDER_STORAGE_PREFIX = 'huobao:asset-display-order:v1'
const ASSET_ORDER_DRAG_MIME = 'application/x-nox-asset-order'
const segmentArrangementPending = ref(false)
const segmentArrangementState = ref(null)
let segmentArrangementPendingTimer = null
const segmentVideoHistoryById = ref({})
const segmentStoryboardHistoryById = ref({})
const pendingSegmentVideoIds = ref([])
const pendingSegmentStoryboardIds = ref([])
const pendingCustomRepairVideoIds = ref([])
const customRepairVideoHistoryById = ref({})
const mediaPreviewSizes = ref({})
const durationDrafts = ref({})
const durationSavingKeys = ref([])
const segmentStoryboardPromptEditor = ref({
  open: false,
  segmentId: null,
  title: '',
  prompt: '',
  originalPrompt: '',
  saving: false,
})
const segmentPromptEditor = ref({
  open: false,
  segmentId: null,
  title: '',
  prompt: '',
  originalPrompt: '',
  saving: false,
  submitting: false,
  compileStatus: 'idle',
  compileError: '',
  compilePendingLabel: '',
  compiledAt: '',
  lastCompiledPrompt: '',
})
const segmentPromptStatusById = ref({})
const segmentPromptBackendReferenceModel = ref(null)
let segmentPromptReferenceValidationTimer = null
let segmentPromptReferenceValidationSeq = 0
const shotRepairPromptEditor = ref({
  open: false,
  storyboardId: null,
  customRepairShotId: null,
  title: '',
  prompt: '',
  originalPrompt: '',
  saving: false,
  submitting: false,
  compileStatus: 'idle',
  compileError: '',
  compilePendingLabel: '',
  compiledAt: '',
  lastCompiledPrompt: '',
})
const shotRepairPromptBackendReferenceModel = ref(null)
let shotRepairPromptReferenceValidationTimer = null
let shotRepairPromptReferenceValidationSeq = 0
const mergeData = ref(null)
const mergeHistory = ref([])
const mergeHistoryLoading = ref(false)
const mergeHistoryApplyingId = ref(null)
const composeHistoryByStoryboardId = ref({})
const composeHistoryLoading = ref(false)
const composeHistoryApplyingId = ref(null)
const exportingStage = ref('')
const projectChars = ref([])
const projectScenes = ref([])
const projectProps = ref([])
const projectCustomRefs = ref([])
const assetScopeCandidates = ref([])
const assetScopeCandidatesLoading = ref(false)
const assetScopeCandidatesError = ref('')
const assetScopeCandidateMerging = ref('')
const storyboardVersions = ref([])
const governanceSnapshot = ref(null)
const panel = ref('script')
const prodTab = ref('chars')
const selectedSb = ref(null)
const storyboardViewMode = ref('overview')
const imageViewer = ref({ open: false, src: '', title: '' })
const { running: rn, runningType: rt, run: runAgent } = useAgent()
const workbenchPolling = usePolling()
const { isPollingActive: isPagePollingActive, poll: pollPageTask, startPolling: startPagePolling } = workbenchPolling

let loadLatestGridImageBridge = async () => {}

const {
  textConfigs,
  imageConfigs,
  videoConfigs,
  audioConfigs,
  voiceProfiles,
	  storyboardLayout,
	  imageAspectRatio,
	  imageResolution,
	  imageQuality,
  imageConfigOverrideId,
  videoAspectRatio,
  videoResolution,
  activeExtractTextConfigId,
  activeStoryboardTextConfigId,
  activeSegmentTextConfigId,
  activeShotTextConfigId,
  activeSegmentVideoConfigId,
  activeShotVideoConfigId,
  segmentVideoAspectRatio,
  segmentVideoResolution,
  shotVideoAspectRatio,
  shotVideoResolution,
  includeStoryboardReference,
  pendingCharImageIds,
  pendingSceneImageIds,
  pendingPropImageIds,
  failedCharImageMessages,
  failedSceneImageMessages,
  failedPropImageMessages,
  pendingShotFrameKeys,
  pendingVideoIds,
  pendingComposeIds,
  failedShotFrameMessages,
  failedVideoMessages,
  failedComposeMessages,
  videoGenerationStates,
  videoReuseHints,
  refreshRunToken,
  epId,
  charsVoiced,
  voiceSampleCount,
  composedCount,
  mergeUrl,
  governance,
  usableTextConfigs,
  usableImageConfigs,
  usableVideoConfigs,
  usableAudioConfigs,
  voiceSelectOptions,
  textConfigOptions,
  videoConfigOptions,
	  storyboardLayoutOptions,
	  imageAspectRatioOptions,
		  imageQualityOptions,
  segmentVideoAspectRatioOptions,
  segmentVideoResolutionOptions,
  shotVideoAspectRatioOptions,
  shotVideoResolutionOptions,
  segmentVideoDurationMin,
  segmentVideoDurationMax,
  shotVideoDurationMin,
  shotVideoDurationMax,
  segmentVideoMaxReferenceImages,
  shotVideoMaxReferenceImages,
  shotDurationMin,
  shotDurationMax,
  currentStoryboardVersion,
  currentStoryboardVersionId,
  currentStoryboardVersionNumber,
  currentStoryboardVersionSourceId,
  currentStoryboardVersionLabel,
  currentStoryboardVersionLocked,
  currentStoryboardVersionLockedAt,
  shouldUseStoryboardRebreakFlow,
  governanceQueueLabel,
  governanceCurrentStageKey,
  governanceCurrentStageLabel,
  canRetryEpisodePipeline,
  canReleaseEpisodeQueue,
  canRollbackCurrentStage,
  canResumeEpisodePipeline,
  hasAdvancedEpisodeActions,
  isHistoricalGovernanceView,
  queuePillClass,
  workbenchStateNotice,
  storyboardStageRun,
  storyboardStageVersionId,
  isStoryboardStageForCurrentVersion,
  currentStoryboardFailureMessage,
  lockedImageConfigId,
  lockedVideoConfigId,
  lockedAudioConfigId,
  lockedAudioProvider,
  activeImageConfigId,
  segmentVideoProtocol,
  shotVideoProtocol,
  segmentVideoCapabilities,
  shotVideoCapabilities,
  imageConfigOptions,
  lockedVideoConfigLabel,
	  lockedAudioConfigLabel,
	  imageResolutionOptions,
	  imageQualityForRequest,
	  imageSize,
  isStoryboardBreaking,
  configLabel,
  framePendingKey,
  imageTaskHistory,
  getImageTaskId,
  getImageTaskStatus,
  getImageTaskCreatedAt,
  getImageTaskLabel,
  getImageTaskUrl,
  hasImageTaskLocalFile,
  isPendingCharImage,
  isPendingSceneImage,
  isPendingPropImage,
  assetImageFailureMessage,
  assetImageState,
  assetImageBadgeClass,
  assetImageStatusText,
  assetImageStatusDetail,
  isPendingShotFrame,
  shotFrameFailMessage,
  isPendingVideo,
  videoFailMessage,
  videoTaskState,
  videoTaskLatest,
  videoTaskHistory,
  getVideoTaskId,
  getVideoTaskStatus,
  getVideoTaskError,
  getVideoTaskCreatedAt,
  hasVideoTaskLocalFile,
  formatVideoTaskTime,
  videoTaskStatusText,
  videoTaskStatusClass,
  isPendingCompose,
  composeFailMessage,
  canComposeShot,
  refresh,
  retryEpisodePipeline,
  rollbackCurrentStage,
  releaseEpisodeQueue,
  resumeEpisodePipeline,
  switchStoryboardVersion,
  ensureUsableTextConfig,
  loadConfigs,
  loadVoices,
} = useEpisodeWorkbenchStatus({
  dramaId,
  episodeNumber,
  panel,
  prodTab,
  route,
  router,
  selectedSb,
  drama,
  episode,
  chars,
  scenes,
  propsList,
  customRefs,
  sbs,
  mergeData,
  projectChars,
  projectScenes,
  projectProps,
  projectCustomRefs,
  promptScopedCustomRefs,
  storyboardVersions,
  governanceSnapshot,
  rn,
  rt,
  loadLatestGridImage: () => loadLatestGridImageBridge(),
  cancelPolling: () => workbenchPolling.cancelActivePolling(),
})

const mediaProductionBlocker = computed(() => {
  const stages = Array.isArray(governance.value?.stages) ? governance.value.stages : []
  return stages.find(stage => (
    ['raw_content', 'script_rewrite', 'extract_assets', 'storyboard'].includes(String(stage.stage_type || stage.stageType || ''))
    && ['failed', 'processing', 'verifying'].includes(String(stage.status || ''))
  )) || null
})
const mediaProductionBlocked = computed(() => !!mediaProductionBlocker.value && !isHistoricalGovernanceView.value)
const mediaProductionBlockedReason = computed(() => {
  const stage = mediaProductionBlocker.value
  const label = String(stage?.stage_label || stage?.stageLabel || '前置阶段')
  const errorMessage = String(stage?.error_message || stage?.errorMessage || '').trim()
  const status = String(stage?.status || '').trim()
  if (status === 'processing' || status === 'verifying') {
    return `${label}仍在处理中，不能继续媒体生产，请等待完成后再操作。`
  }
  if (label.includes('分镜') && /AI 结构化输出没有返回可解析的 JSON|JSON|Expected .* after array element/i.test(errorMessage)) {
    return '分镜返回格式不合法，故事板图、视频、合成等下游生产暂时不能继续；请先在高级操作里重试分镜拆解。'
  }
  return `${label}失败，不能继续媒体生产，请先修复或重试${label}。`
})
const audioConfigUnavailableReason = computed(() => {
  const lockedId = Number(lockedAudioConfigId.value || 0)
  if (!lockedId) return '当前集未配置音频模型，请先在项目或剧集设置中选择可用音频模型。'
  const isUsable = usableAudioConfigs.value.some(item => Number(item.id) === lockedId)
  if (!isUsable) return '当前集音频模型已停用或不可用，请先在设置中恢复或重新选择音频模型。'
  return ''
})
const audioGenerationBlocked = computed(() => !!audioConfigUnavailableReason.value && !isHistoricalGovernanceView.value)
const audioGenerationDisabledReason = computed(() => {
  if (mediaProductionBlocked.value) return mediaProductionBlockedReason.value
  return audioConfigUnavailableReason.value
})

function ensureMediaProductionAllowed() {
  if (!mediaProductionBlocked.value) return true
  toast.error(mediaProductionBlockedReason.value)
  return false
}

function ensureAudioGenerationAllowed() {
  if (!ensureMediaProductionAllowed()) return false
  if (!audioConfigUnavailableReason.value) return true
  toast.error(audioConfigUnavailableReason.value)
  return false
}

function voiceSampleDisabledReason(character) {
  if (!(character?.voice_style || character?.voiceStyle)) return '请先分配音色'
  return audioGenerationDisabledReason.value
}

const imageReferenceLimit = computed(() => 6)

function clampVideoDurationForRange(value, fallback = 5, minValue = 1, maxValue = 15) {
  const raw = Number(value ?? fallback)
  const parsed = Number.isFinite(raw) ? Math.round(raw) : fallback
  const min = Number(minValue || 1)
  const max = Number(maxValue || 15)
  return Math.max(min, Math.min(parsed, max))
}

function clampSegmentVideoDuration(value, fallback = 10) {
  return clampVideoDurationForRange(value, fallback, segmentVideoDurationMin.value, segmentVideoDurationMax.value)
}

function clampShotVideoDuration(value, fallback = 5) {
  return clampVideoDurationForRange(value, fallback, shotVideoDurationMin.value, shotVideoDurationMax.value)
}

function durationKey(kind, id) {
  return `${kind}:${Number(id || 0)}`
}

function isDurationSaving(key) {
  return durationSavingKeys.value.includes(key)
}

function setDurationSaving(key, saving) {
  durationSavingKeys.value = saving
    ? [...new Set([...durationSavingKeys.value, key])]
    : durationSavingKeys.value.filter(item => item !== key)
}

function setDurationDraft(key, rawValue, fallback = 5, clamp = clampShotVideoDuration) {
  const next = clamp(rawValue, fallback)
  durationDrafts.value = { ...durationDrafts.value, [key]: next }
  return next
}

function clearDurationDraft(key) {
  if (!(key in durationDrafts.value)) return
  const next = { ...durationDrafts.value }
  delete next[key]
  durationDrafts.value = next
}

function durationValue(key, storedValue, fallback = 5, clamp = clampShotVideoDuration) {
  if (durationDrafts.value[key] !== undefined) return durationDrafts.value[key]
  return clamp(storedValue, fallback)
}

function previewAspectFromDimensions(width, height) {
  const parsedWidth = Number(width || 0)
  const parsedHeight = Number(height || 0)
  if (parsedWidth > 0 && parsedHeight > 0) {
    return parsedWidth > parsedHeight ? '16 / 9' : '9 / 16'
  }
  return ''
}

function normalizePreviewAspectRatio(value, width, height) {
  const fromDimensions = previewAspectFromDimensions(width, height)
  if (fromDimensions) return fromDimensions
  const raw = String(value || '').trim()
  const match = raw.match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/)
  if (match) {
    const w = Number(match[1])
    const h = Number(match[2])
    if (w > 0 && h > 0) return w > h ? '16 / 9' : '9 / 16'
  }
  return '9 / 16'
}

function mediaPreviewKey(kind, id, src = '') {
  return `${kind}:${Number(id || 0) || 0}:${String(src || '')}`
}

function rememberPreviewMediaSize(key, event) {
  const el = event?.target
  const width = Number(el?.videoWidth || el?.naturalWidth || 0)
  const height = Number(el?.videoHeight || el?.naturalHeight || 0)
  if (!key || !width || !height) return
  mediaPreviewSizes.value = {
    ...mediaPreviewSizes.value,
    [key]: { width, height },
  }
}

function videoTaskAspectRatio(task, previewKey = '') {
  const previewSize = previewKey ? mediaPreviewSizes.value[previewKey] : null
  return normalizePreviewAspectRatio(
    task?.aspect_ratio || task?.aspectRatio || videoAspectRatio.value,
    previewSize?.width || task?.width,
    previewSize?.height || task?.height,
  )
}

function videoPreviewAspectStyle(aspectRatio) {
  return { aspectRatio: aspectRatio || normalizePreviewAspectRatio(videoAspectRatio.value) }
}

const {
  gridDialog,
  gridStep,
  gridLayout,
  gridMode,
  gridSelected,
  gridSingleTarget,
  gridImagePath,
  gridStatusText,
  gridActualLayout,
  gridPromptText,
  gridCellPrompts,
  gridPromptSource,
  gridPromptLoading,
  gridPromptStatus,
  gridAssignments,
  activeGridCell,
  gridAssignmentPage,
  gridCellEditPrompt,
  gridCellEditLoading,
  gridCellEditStatus,
  gridCellHistory,
  gridCellHistoryLoading,
  gridCellApplyLoadingId,
  gridModes,
  gridLayoutOptions,
  gridCanStart,
  gridSummary,
  gridAssignmentShotOptions,
  gridFrameTypeOptions,
  gridAssignedCount,
  gridAssignmentTotalPages,
  gridAssignmentPageStart,
  gridAssignmentPageEnd,
  pagedGridAssignments,
  gridOverlayStyle,
  gridAutoLayout,
  gridBlankStyle,
  gridCellLabel,
  gridCellTitle,
  updateGridAssignment,
  focusGridCell,
  editActiveGridCell,
  applyGridCellHistory,
  gridSelectAll,
  openGridTool,
  closeGridTool,
  generateGridPrompt,
  startGridGen,
  loadLatestGridImage,
  doGridSplit,
  handleDoneClose,
} = useStoryboardGridTool({
  dramaId,
  episodeNumber,
  epId,
  sbs,
  refresh,
  polling: workbenchPolling,
  confirmExternalAiCall,
})

loadLatestGridImageBridge = loadLatestGridImage

const {
  promptEditor,
  promptEditorTarget,
  promptEditorReferenceCards,
  promptEditorReferencePreview,
  promptEditorReferenceIssue,
  promptEditorReferenceLimit,
  closePromptEditor,
  loadPromptTemplates,
  buildStoryboardReferencePool,
  getStoryboardImage: getStoryboardImageBase,
  getVideoUrl: getVideoUrlBase,
  getComposedVideoUrl: getComposedVideoUrlBase,
  hasStoryboardImage: hasStoryboardImageBase,
  hasVid: hasVidBase,
  hasComposed: hasComposedBase,
  genCharImg: runGenCharImg,
  batchCharImages: runBatchCharImages,
  genSceneImg: runGenSceneImg,
  batchSceneImages: runBatchSceneImages,
  genPropImg: runGenPropImg,
  batchPropImages: runBatchPropImages,
  genStoryboardImage: runGenStoryboardImage,
  editStoryboardImage: runEditStoryboardImage,
  genVid: runGenVid,
  genVidWithPrompt: runGenVidWithPrompt,
  batchVideos: runBatchVideos,
  openPromptEditor,
  resetPromptEditor,
  undoPromptEditor,
  generatePromptEditorVideoPrompt,
  optimizePromptEditorVideoPrompt,
  cancelPromptEditorVideoCompile,
  savePromptEditorVideoPrompt,
  submitVideoGeneration,
  buildVideoCompileRequest,
  selectImageHistory,
  selectVideoHistory,
  submitPromptEditor,
} = useEpisodePrompting({
  dramaId,
  epId,
  chars,
  scenes,
  propsList,
  sbs,
  projectChars,
  projectScenes,
  projectProps,
  projectCustomRefs,
  customRefs,
  promptScopedCustomRefs,
  imageSize,
  imageQualityForRequest,
  activeImageConfigId,
  activeTextConfigId: activeShotTextConfigId,
  activeVideoConfigId: activeShotVideoConfigId,
  lockedVideoProtocol: shotVideoProtocol,
  videoMaxReferenceImages: shotVideoMaxReferenceImages,
  videoDurationMin: shotVideoDurationMin,
  videoDurationMax: shotVideoDurationMax,
  includeStoryboardReference,
  storyboardLayout,
  videoAspectRatio: shotVideoAspectRatio,
  videoResolution: shotVideoResolution,
  pendingCharImageIds,
  pendingSceneImageIds,
  pendingPropImageIds,
  pendingShotFrameKeys,
  pendingVideoIds,
  failedVideoMessages,
  videoGenerationStates,
  videoReuseHints,
  refresh,
  polling: workbenchPolling,
  confirmExternalAiCall,
})

async function genCharImg(...args) {
  return await runGenCharImg(...args)
}

async function batchCharImages(...args) {
  return await runBatchCharImages(...args)
}

async function genSceneImg(...args) {
  return await runGenSceneImg(...args)
}

async function batchSceneImages(...args) {
  return await runBatchSceneImages(...args)
}

async function genPropImg(...args) {
  return await runGenPropImg(...args)
}

async function batchPropImages(...args) {
  return await runBatchPropImages(...args)
}

async function genStoryboardImage(...args) {
  if (!ensureMediaProductionAllowed()) return
  if (!await ensureStoryboardLockedForProduction('生成故事板图')) return
  return await runGenStoryboardImage(...args)
}

async function editStoryboardImage(...args) {
  if (!ensureMediaProductionAllowed()) return
  if (!await ensureStoryboardLockedForProduction('重绘故事板图')) return
  return await runEditStoryboardImage(...args)
}

async function genVid(...args) {
  if (!ensureMediaProductionAllowed()) return
  return await runGenVid(...args)
}

async function genVidWithPrompt(...args) {
  if (!ensureMediaProductionAllowed()) return
  return await runGenVidWithPrompt(...args)
}

async function batchVideos(...args) {
  if (!ensureMediaProductionAllowed()) return
  return await runBatchVideos(...args)
}

function getSelectedImageGenId(entity) {
  return Number(entity?.selected_image_gen_id || entity?.selectedImageGenId || 0) || 0
}

function getSelectedVideoGenId(storyboard) {
  return Number(storyboard?.selected_video_gen_id || storyboard?.selectedVideoGenId || 0) || 0
}

function getVideoTaskUrl(task) {
  return normalizeAssetImagePath(task?.video_url || task?.videoUrl || task?.local_path || task?.localPath || '')
}

function selectedVideoTask(storyboard) {
  const selectedId = getSelectedVideoGenId(storyboard)
  if (!selectedId) return null
  return videoTaskHistory(storyboard?.id).find(task => getVideoTaskId(task) === selectedId) || null
}

function latestCompletedVideoTask(storyboard) {
  return videoTaskHistory(storyboard?.id).find(task => isGenerationCompleted(getVideoTaskStatus(task)) && getVideoTaskUrl(task)) || null
}

function getStoryboardImage(storyboard) {
  if (!storyboard) return ''
  const currentPath = normalizeAssetImagePath(getStoryboardImageBase(storyboard))
  const selectedId = getSelectedImageGenId(storyboard)
  const selectedPath = selectedId ? getImageTaskUrl(selectedImageTask('storyboard', storyboard)) : ''
  return normalizeAssetImagePath(resolveTerminalMediaPath({
    currentPath,
    selectedGenerationId: selectedId,
    selectedPath,
    latestCompletedPath: latestCompletedImageTaskUrl('storyboard', storyboard.id),
  }))
}

function getVideoUrl(storyboard) {
  if (!storyboard) return ''
  const currentPath = normalizeAssetImagePath(getVideoUrlBase(storyboard))
  const selectedId = getSelectedVideoGenId(storyboard)
  const selectedPath = selectedId ? getVideoTaskUrl(selectedVideoTask(storyboard)) : ''
  return normalizeAssetImagePath(resolveTerminalMediaPath({
    currentPath,
    selectedGenerationId: selectedId,
    selectedPath,
    latestCompletedPath: getVideoTaskUrl(latestCompletedVideoTask(storyboard)),
  }))
}

function getComposedVideoUrl(storyboard) {
  if (!storyboard) return ''
  const currentPath = normalizeAssetImagePath(getComposedVideoUrlBase(storyboard))
  const latestCompleted = composeHistory(storyboard.id).find(item => isGenerationCompleted(getComposeHistoryStatus(item)) && getComposeHistoryUrl(item)) || null
  return normalizeAssetImagePath(resolveTerminalMediaPath({
    currentPath,
    latestCompletedPath: getComposeHistoryUrl(latestCompleted),
  }))
}

function hasStoryboardImage(storyboard) {
  return hasStoryboardImageBase(storyboard) || !!getStoryboardImage(storyboard)
}

function hasVid(storyboard) {
  return hasVidBase(storyboard) || !!getVideoUrl(storyboard)
}

function hasComposed(storyboard) {
  return hasComposedBase(storyboard) || !!getComposedVideoUrl(storyboard)
}

function storyboardVideoPreviewKey(storyboard) {
  return mediaPreviewKey('storyboard-video', storyboard?.id, getComposedVideoUrl(storyboard) || getVideoUrl(storyboard) || getStoryboardImage(storyboard))
}

function storyboardPreviewAspectRatio(storyboard) {
  return videoTaskAspectRatio(selectedVideoTask(storyboard) || latestCompletedVideoTask(storyboard), storyboardVideoPreviewKey(storyboard))
}

function canSelectImageHistoryTask(task) {
  return hasImageTaskLocalFile(task) && !isGenerationPending(getImageTaskStatus(task))
}

function isUserStoppedImageTask(task) {
  const status = String(getImageTaskStatus(task) || '').trim().toLowerCase()
  const error = String(task?.error_msg || task?.errorMsg || '').trim()
  return status === 'cancelled'
    || status === 'canceled'
    || error.includes('用户已停止图片生成')
}

function latestCompletedImageTask(kind, id) {
  return imageTaskHistory(kind, id)
    .find(task => isGenerationCompleted(getImageTaskStatus(task)) && getImageTaskUrl(task) && !isUserStoppedImageTask(task)) || null
}

function latestCompletedImageTaskUrl(kind, id) {
  return getImageTaskUrl(latestCompletedImageTask(kind, id))
}

function canUseImageHistoryTask(task, entity) {
  return canSelectImageHistoryTask(task) && getImageTaskId(task) !== getSelectedImageGenId(entity)
}

function canApplyImageHistoryTask(task) {
  return canSelectImageHistoryTask(task)
}

function getImageHistoryTaskTitle(task) {
  const label = getImageTaskLabel(task)
  return label || `#${getImageTaskId(task)} · ${formatVideoTaskTime(getImageTaskCreatedAt(task))}`
}

function imageHistoryActionTitle(task, entity) {
  const title = getImageHistoryTaskTitle(task)
  if (!isHistoricalGovernanceView.value && canUseImageHistoryTask(task, entity)) {
    return `${title} · 点击切换为当前图`
  }
  if (getImageTaskId(task) === getSelectedImageGenId(entity)) {
    return `${title} · 当前使用版本`
  }
  return title
}

function applyImageHistoryToEntity(entity, task) {
  if (!entity || !canApplyImageHistoryTask(task)) return
  const generationId = getImageTaskId(task)
  const imagePath = normalizeAssetImagePath(getImageTaskUrl(task))
  entity.selected_image_gen_id = generationId
  entity.selectedImageGenId = generationId
  entity.local_path = imagePath
  entity.localPath = imagePath
  entity.image_url = imagePath
  entity.imageUrl = imagePath
  if ('composed_image' in entity || 'composedImage' in entity || 'storyboard_number' in entity || 'storyboardNumber' in entity) {
    entity.composed_image = imagePath
    entity.composedImage = imagePath
  }
}

async function previewAndSelectImageHistory(task, entity) {
  const shouldPersist = !isHistoricalGovernanceView.value && canUseImageHistoryTask(task, entity)
  applyImageHistoryToEntity(entity, task)
  if (!shouldPersist) return
  await selectImageHistory(task)
}

function canUseVideoHistoryTask(task, storyboard) {
  return isGenerationCompleted(getVideoTaskStatus(task))
    && hasVideoTaskLocalFile(task)
    && getVideoTaskId(task) !== getSelectedVideoGenId(storyboard)
}

function retainedVideoHistoryReason(task) {
  return isGenerationCompleted(getVideoTaskStatus(task)) && hasVideoTaskLocalFile(task)
    ? getVideoTaskError(task)
    : ''
}

function taskFailureReason(task) {
  const status = String(task?.status || '').trim()
  if (!isGenerationFailed(status)) return ''
  const raw = String(task?.error_msg || task?.errorMsg || '').replace(/\s+/g, ' ').trim()
  if (!raw) return '任务失败，暂无详细原因'
  return raw.length > 140 ? `${raw.slice(0, 137)}...` : raw
}

function getVideoProviderTaskId(task) {
  return String(task?.task_id || task?.taskId || '').trim()
}

function isVideoTaskSubmitting(task) {
  return isGenerationPending(getVideoTaskStatus(task)) && !getVideoProviderTaskId(task)
}

function videoTaskStatusTextForTask(task) {
  if (isVideoTaskSubmitting(task)) return '提交中'
  return videoTaskStatusText(getVideoTaskStatus(task))
}

function pendingVideoLabelForTask(task, fallback = '视频生成中') {
  return isVideoTaskSubmitting(task) ? '提交中' : fallback
}

function pendingVideoShortLabelForTask(task) {
  return isVideoTaskSubmitting(task) ? '提交中' : '生成中'
}

function pendingVideoDisabledReasonForTask(task, label) {
  if (isVideoTaskSubmitting(task)) return `这个${label}正在提交给视频平台，还没拿到任务号；如果提交超时，后端会自动标失败后可重试。`
  return `这个${label}正在生成中，刷新后会继续恢复状态。`
}

function isCurrentVideoHistoryTask(task, storyboard) {
  return !!getSelectedVideoGenId(storyboard)
    && getVideoTaskId(task) === getSelectedVideoGenId(storyboard)
}

function getMergeHistoryId(item) {
  return Number(item?.id || 0) || 0
}

function getMergeHistoryStatus(item) {
  return String(item?.status || 'pending')
}

function getMergeHistoryUrl(item) {
  return String(item?.merged_url || item?.mergedUrl || '')
}

function getMergeHistoryCreatedAt(item) {
  return String(item?.created_at || item?.createdAt || item?.completed_at || item?.completedAt || '')
}

function getMergeHistoryDuration(item) {
  return Number(item?.duration || 0) || 0
}

function isCurrentMergeHistory(item) {
  return !!item?.selected || (!!mergeUrl.value && getMergeHistoryUrl(item) === mergeUrl.value)
}

function isArchivedMergeHistory(item) {
  return !!item?.archived || !!item?.deleted_at || !!item?.deletedAt
}

function canUseMergeHistory(item) {
  return isGenerationCompleted(getMergeHistoryStatus(item))
    && !!getMergeHistoryUrl(item)
    && !isCurrentMergeHistory(item)
}

const mergeCurrentWarning = computed(() => {
  if (!mergeUrl.value) return ''
  const latestStatus = String(mergeData.value?.status || '').trim()
  if (!isGenerationFailed(latestStatus)) return ''
  const latestId = Number(mergeData.value?.id || 0) || 0
  const currentId = Number(mergeData.value?.current_merge_id || mergeData.value?.currentMergeId || 0) || 0
  if (currentId && latestId && currentId === latestId) return ''
  const reason = taskFailureReason(mergeData.value)
  return reason
    ? `最新一次拼接失败：${reason}。当前成片仍保留，可继续下载或从历史里切换版本。`
    : '最新一次拼接失败。当前成片仍保留，可继续下载或从历史里切换版本。'
})

function composeHistory(storyboardId) {
  return composeHistoryByStoryboardId.value[String(storyboardId)] || []
}

function getComposeHistoryId(item) {
  return Number(item?.id || 0) || 0
}

function getComposeHistoryStatus(item) {
  return String(item?.status || 'pending')
}

function getComposeHistoryUrl(item) {
  return String(item?.composed_video_url || item?.composedVideoUrl || '')
}

function getComposeHistoryCreatedAt(item) {
  return String(item?.created_at || item?.createdAt || item?.completed_at || item?.completedAt || '')
}

function getComposeHistoryDuration(item) {
  return Number(item?.duration || 0) || 0
}

function isCurrentComposeHistory(item, storyboard) {
  return !!item?.selected || (!!getComposedVideoUrl(storyboard) && getComposeHistoryUrl(item) === getComposedVideoUrl(storyboard))
}

function canUseComposeHistory(item, storyboard) {
  return isGenerationCompleted(getComposeHistoryStatus(item))
    && !!getComposeHistoryUrl(item)
    && !isCurrentComposeHistory(item, storyboard)
}

function composeHistoryStatusText(status) {
  const normalized = normalizeGenerationStatus(status)
  if (normalized === 'completed') return '已合成'
  if (normalized === 'pending') return '合成中'
  if (normalized === 'failed') return '失败'
  return '等待'
}

function composeHistoryStatusClass(status) {
  const normalized = normalizeGenerationStatus(status)
  if (normalized === 'completed') return 'completed'
  if (normalized === 'pending') return 'processing'
  if (normalized === 'failed') return 'failed'
  return 'idle'
}

async function loadComposeHistoryForStoryboard(storyboardId) {
  if (!storyboardId) return []
  try {
    const rows = await composeAPI.history(storyboardId)
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

async function loadComposeHistories() {
  const ids = sbs.value.map(item => item.id).filter(Boolean)
  if (!ids.length) {
    composeHistoryByStoryboardId.value = {}
    return
  }
  composeHistoryLoading.value = true
  try {
    const entries = await Promise.all(ids.map(async (id) => [String(id), await loadComposeHistoryForStoryboard(id)]))
    composeHistoryByStoryboardId.value = Object.fromEntries(entries)
  } finally {
    composeHistoryLoading.value = false
  }
}

async function selectComposeHistory(item, storyboard) {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (!await ensureStoryboardLockedForProduction('切换合成版本')) return
  const composeId = getComposeHistoryId(item)
  if (!composeId || !storyboard?.id || !canUseComposeHistory(item, storyboard)) return
  composeHistoryApplyingId.value = composeId
  try {
    await composeAPI.selectHistory(storyboard.id, composeId)
    toast.success('已切换合成版本')
    await refresh()
    composeHistoryByStoryboardId.value = {
      ...composeHistoryByStoryboardId.value,
      [String(storyboard.id)]: await loadComposeHistoryForStoryboard(storyboard.id),
    }
  } catch (error) {
    toast.error(error?.message || '切换合成版本失败')
  } finally {
    composeHistoryApplyingId.value = null
  }
}

function mergeHistoryStatusText(status) {
  const normalized = normalizeGenerationStatus(status)
  if (normalized === 'completed') return '已生成'
  if (normalized === 'pending') return '生成中'
  if (normalized === 'failed') return '失败'
  return '等待'
}

function mergeHistoryStatusClass(status) {
  const normalized = normalizeGenerationStatus(status)
  if (normalized === 'completed') return 'completed'
  if (normalized === 'pending') return 'processing'
  if (normalized === 'failed') return 'failed'
  return 'idle'
}

async function loadMergeHistory() {
  if (!epId.value) {
    mergeHistory.value = []
    return
  }
  mergeHistoryLoading.value = true
  try {
    const rows = await mergeAPI.history(epId.value, currentStoryboardVersionId.value)
    mergeHistory.value = Array.isArray(rows) ? rows : []
  } catch {
    mergeHistory.value = []
  } finally {
    mergeHistoryLoading.value = false
  }
}

async function selectMergeHistory(item) {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (!await ensureStoryboardLockedForProduction('切换成片版本')) return
  const mergeId = getMergeHistoryId(item)
  if (!mergeId || !canUseMergeHistory(item)) return
  mergeHistoryApplyingId.value = mergeId
  try {
    const selected = await mergeAPI.selectHistory(epId.value, mergeId, currentStoryboardVersionId.value)
    mergeData.value = selected
    toast.success('已切换成片版本')
    await refresh()
    await loadMergeHistory()
  } catch (error) {
    toast.error(error?.message || '切换成片版本失败')
  } finally {
    mergeHistoryApplyingId.value = null
  }
}

const { confirm: dialogConfirm, prompt: dialogPrompt } = useDialog()

async function confirmExternalAiCall(label, detail = '') {
  return await dialogConfirm({
    title: '确认调用外部 AI？',
    message: `${label} 会调用当前配置的外部 AI 服务，可能消耗 API 额度。`,
    detail: detail || '请确认这不是误点；确认后才会提交任务。',
    confirmLabel: '确认调用',
    cancelLabel: '取消',
    destructive: true,
  })
}

function isSegmentDraft(segment) {
  return !!segment?.draft || Number(segment?.id || 0) < 0
}

function buildReferenceSnapshot(assets = [], extras = []) {
  const rows = []
  const seen = new Set()
  const push = (item) => {
    const imageUrl = compactRefText(item?.imageUrl || item?.image_url || item?.url || '')
    const refName = compactRefText(item?.refName || item?.ref_name || item?.name || item?.label || '')
    const key = `${item?.kind || item?.sourceType || 'reference'}:${item?.entityId || item?.id || refName}:${imageUrl}`
    if (!imageUrl || seen.has(key)) return
    seen.add(key)
    rows.push({
      sourceType: item?.sourceType || item?.kind || 'reference',
      kind: item?.kind || item?.sourceType || 'reference',
      refName,
      entityId: Number(item?.entityId || item?.id || 0) || null,
      imageUrl,
      versionLabel: item?.versionLabel || item?.version_label || '',
      imageGenId: Number(item?.imageGenId || item?.image_gen_id || 0) || null,
      assetIdentityId: Number(item?.assetIdentityId || item?.asset_identity_id || 0) || null,
      assetVersionId: Number(item?.assetVersionId || item?.asset_version_id || 0) || null,
    })
  }
  for (const asset of assets || []) push(asset)
  for (const extra of extras || []) push(extra)
  return rows
}

function buildPromptReferenceSnapshot(model, extras = []) {
  const sendableUrls = new Set(model?.sendableImageUrls || [])
  const assets = (model?.cards || model?.sendableAssets || []).filter((asset) => {
    const imageUrl = compactRefText(asset?.imageUrl || asset?.image_url || '')
    return imageUrl && sendableUrls.has(imageUrl)
  })
  return buildReferenceSnapshot(assets, extras)
}

async function lockCurrentStoryboardVersion() {
  if (!epId.value || !currentStoryboardVersionId.value || currentStoryboardVersionLocked.value) return true
  const confirmed = await dialogConfirm({
    title: '锁定镜头拆解版本？',
    message: '锁定后就可以保存片段分组、生成故事板和视频。',
    detail: '锁定后不能直接改镜头；如果之后还要改，需要复制一个新版本再编辑。',
    confirmLabel: '锁定',
    cancelLabel: '先不锁定',
  })
  if (!confirmed) return false
  try {
    await episodeAPI.lockStoryboardVersion(epId.value, currentStoryboardVersionId.value)
    toast.success('镜头拆解版本已锁定')
    await refreshWorkbenchData()
    return true
  } catch (error) {
    toast.error(error.message || '锁定失败')
    return false
  }
}

async function duplicateCurrentStoryboardVersion() {
  if (!epId.value || !currentStoryboardVersionId.value) return false
  const confirmed = await dialogConfirm({
    title: '复制这版手动改？',
    message: '会复制当前这版分镜，生成一个新的可编辑副本。',
    detail: '原版本不动；片段、故事板图、视频和自定义镜头不会一起复制。',
    confirmLabel: '复制一份',
    cancelLabel: '取消',
  })
  if (!confirmed) return false
  try {
    const result = await episodeAPI.duplicateStoryboardVersion(epId.value, currentStoryboardVersionId.value)
    const nextVersion = result?.storyboard_version || result?.storyboardVersion
    if (nextVersion?.version_number || nextVersion?.versionNumber) {
      await router.replace({
        query: {
          ...route.query,
          sv: String(nextVersion.version_number || nextVersion.versionNumber),
        },
      })
    }
    toast.success('已复制为新的可编辑镜头版本')
    await refreshWorkbenchData()
    return true
  } catch (error) {
    toast.error(error.message || '复制版本失败')
    return false
  }
}

function ensureStoryboardUnlockedForEdit() {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return false
  }
  if (currentStoryboardVersionLocked.value) {
    toast.warning('当前镜头拆解已锁定。如需修改，请点“复制后编辑”。')
    return false
  }
  return true
}

const lockedStoryboardProductionFields = new Set(['bgm_prompt', 'sound_effect'])

function ensureStoryboardFieldWritable(field) {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return false
  }
  if (currentStoryboardVersionLocked.value && !lockedStoryboardProductionFields.has(field)) {
    toast.warning('当前镜头拆解已锁定。如需修改镜头，请点“复制后编辑”。')
    return false
  }
  return true
}

async function ensureStoryboardLockedForProduction(label = '后续生产') {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return false
  }
  if (currentStoryboardVersionLocked.value) return true
  const confirmed = await dialogConfirm({
    title: '需要先锁定镜头拆解版本',
    message: `${label} 需要使用一个稳定的镜头拆解版本。`,
    detail: '锁定后不能直接改镜头；如果之后还要改，需要复制一个新版本再编辑。',
    confirmLabel: '锁定并继续',
    cancelLabel: '先不锁定',
  })
  if (!confirmed) return false
  try {
    await episodeAPI.lockStoryboardVersion(epId.value, currentStoryboardVersionId.value)
    toast.success('镜头拆解版本已锁定')
    await refreshWorkbenchData()
    return true
  } catch (error) {
    toast.error(error.message || '锁定失败')
    return false
  }
}

const {
  scriptStep,
  localRaw,
  localScript,
  savingDraftField,
  rebreakDialog,
  rebreakOriginalInstruction,
  rawContent,
  scriptContent,
  hasUsableScriptSource,
  isSavingRaw,
  isSavingScript,
  rawLen,
  scriptLen,
  prevStepLabel,
  nextStepLabel,
  canGoNext,
  setScriptStepManually,
  closeRebreakDialog,
  undoRebreakInstruction,
  saveRaw,
  saveScr,
  goPrevStep,
  goNextStep,
  doRewrite,
  skipRewrite,
  doExtract,
  doVoice,
  skipVoiceStep,
  doBreakdown,
  openRebreakDialog,
  submitRebreak,
} = useEpisodeScriptWorkflow({
  dramaId,
  panel,
  episode,
  chars,
  scenes,
  propsList,
  sbs,
  segments,
  customRepairShots,
  videoConfigs,
  lockedVideoConfigId,
  activeExtractTextConfigId,
  activeStoryboardTextConfigId,
  currentStoryboardVersionId,
  shouldUseStoryboardRebreakFlow,
  isStoryboardBreaking,
  isReadOnlyStoryboardView: isHistoricalGovernanceView,
  route,
  router,
  runAgent,
  refresh,
  ensureUsableTextConfig,
  openAssetWorkspace,
  openContinueStage,
  openVideoWorkspace,
  resetStoryboardFocus: () => {
    selectedSb.value = null
    mergeData.value = null
  },
  confirmExternalAiCall,
})

const rebreakMode = computed(() => rebreakDialog.value.mode || 'optimize_from_version')
const rebreakIsFullScriptMode = computed(() => rebreakMode.value === 'full_rebreak_from_script')
const rebreakDialogTitle = computed(() => (
  rebreakIsFullScriptMode.value ? '从剧本重新拆一版' : 'AI 优化这版分镜'
))
const rebreakDialogCopy = computed(() => (
  rebreakIsFullScriptMode.value
    ? '会创建一个新版本，只根据剧本和资产重新拆分镜，不参考当前镜头结构。原版本会保留。'
    : '会创建一个新版本，参考当前这版的结构，再按你的要求优化。原版本会保留。'
))
const rebreakDialogPlaceholder = computed(() => (
  '例如：前半段节奏更快，增加对峙过程中的短镜头，把结尾情绪停留拉长，并减少空镜。'
))
const rebreakDialogFootCopy = computed(() => (
  rebreakIsFullScriptMode.value
    ? '新版本不会覆盖旧版本；生成后你可以比较效果，再决定是否继续用它。'
    : '新版本会基于当前这版优化；旧版本及其下游内容都会保留。'
))
const rebreakDialogConfirmLabel = computed(() => (
  rebreakIsFullScriptMode.value ? '从剧本重拆' : '创建优化版'
))
const rebreakDialogSubmitDisabled = computed(() => (
  rebreakDialog.value.submitting
  || (!rebreakIsFullScriptMode.value && !rebreakDialog.value.instruction.trim())
))

async function refreshWorkbenchData() {
  isRefreshingWorkbenchData.value = true
  try {
    await refresh()
    await loadSegments()
    await loadVisibleWorkbenchData()
  } finally {
    isRefreshingWorkbenchData.value = false
  }
}

const isRefreshingWorkbenchData = ref(false)

function shouldLoadSegmentPromptReferenceData() {
  return panel.value === 'production' && (prodTab.value === 'shots' || prodTab.value === 'videos')
}

function shouldLoadSegmentStoryboardHistoryData() {
  return panel.value === 'production' && prodTab.value === 'shots'
}

function shouldLoadSegmentVideoHistoryData() {
  return panel.value === 'production' && prodTab.value === 'videos'
}

function shouldLoadCustomRepairData() {
  return (panel.value === 'production' && prodTab.value === 'shotVideos') || panel.value === 'export'
}

function shouldLoadComposeHistoryData() {
  return panel.value === 'production' && prodTab.value === 'compose'
}

function shouldLoadMergeHistoryData() {
  return panel.value === 'export'
}

function shouldLoadAssetScopeCandidateData() {
  return panel.value === 'production' && ['chars', 'scenes', 'props'].includes(prodTab.value)
}

async function loadVisibleWorkbenchData() {
  if (shouldLoadCustomRepairData()) {
    await loadCustomRepairShots()
  } else {
    customRepairShots.value = []
    customRepairVideoHistoryById.value = {}
  }

  if (shouldLoadAssetScopeCandidateData()) {
    await loadAssetScopeCandidates()
  } else {
    assetScopeCandidates.value = []
    assetScopeCandidatesError.value = ''
  }

  if (shouldLoadComposeHistoryData()) {
    await loadComposeHistories()
  } else {
    composeHistoryByStoryboardId.value = {}
  }

  if (shouldLoadMergeHistoryData()) {
    await loadMergeHistory()
  } else {
    mergeHistory.value = []
  }
}

function segmentArrangementStorageKey() {
  const episodeId = Number(epId.value || 0)
  const versionId = Number(currentStoryboardVersionId.value || 0)
  if (!episodeId || !versionId) return ''
  return `${SEGMENT_ARRANGE_PENDING_STORAGE_PREFIX}:${dramaId}:${episodeId}:${versionId}`
}

function workbenchViewStorageKey() {
  const versionToken = String(route.query.sv || 'latest').trim() || 'latest'
  if (!dramaId || !episodeNumber) return ''
  return `${WORKBENCH_VIEW_STORAGE_PREFIX}:${dramaId}:${episodeNumber}:${versionToken}`
}

function persistWorkbenchViewState() {
  if (typeof window === 'undefined') return
  const key = workbenchViewStorageKey()
  if (!key) return
  try {
    window.sessionStorage.setItem(key, JSON.stringify({
      panel: panel.value,
      prodTab: prodTab.value,
    }))
  } catch {}
}

function restoreWorkbenchViewState() {
  if (typeof window === 'undefined') return
  const key = workbenchViewStorageKey()
  if (!key) return
  try {
    const raw = window.sessionStorage.getItem(key)
    if (!raw) return
    const parsed = JSON.parse(raw || '{}')
    const nextPanel = String(parsed?.panel || '')
    const nextProdTab = String(parsed?.prodTab || '')
    const validPanels = new Set(['script', 'production', 'export'])
    const validProdTabs = new Set(['chars', 'scenes', 'props', 'shots', 'videos', 'shotVideos', 'sound', 'dubbing', 'compose'])
    if (validPanels.has(nextPanel)) {
      panel.value = nextPanel
    }
    if (nextPanel === 'production' && validProdTabs.has(nextProdTab)) {
      prodTab.value = nextProdTab
    }
  } catch {}
}

function clearSegmentArrangementPoll() {
  if (segmentArrangementPendingTimer) {
    clearTimeout(segmentArrangementPendingTimer)
    segmentArrangementPendingTimer = null
  }
}

function applySegmentArrangementState(state) {
  segmentArrangementState.value = state || null
  segmentArrangementPending.value = state?.status === 'processing'
}

function setSegmentArrangementPendingFlag(pending, startedAt = Date.now()) {
  segmentArrangementPending.value = !!pending
  if (typeof window === 'undefined') return
  const key = segmentArrangementStorageKey()
  if (!key) return
  try {
    if (pending) {
      window.localStorage.setItem(key, JSON.stringify({ startedAt }))
    } else {
      window.localStorage.removeItem(key)
    }
  } catch {}
}

async function loadSegmentArrangementState() {
  if (!epId.value || !currentStoryboardVersionId.value || !currentStoryboardVersionLocked.value) {
    applySegmentArrangementState(null)
    return null
  }
  const state = await segmentAPI.arrangementStatus(epId.value, currentStoryboardVersionId.value)
  applySegmentArrangementState(state)
  if (state?.status !== 'processing') setSegmentArrangementPendingFlag(false)
  return state
}

function segmentsHaveReadyArrangement(rows) {
  return Array.isArray(rows)
    && rows.length > 0
    && rows.every(item => !isSegmentDraft(item))
}

function missingSegmentStoryContextItems() {
  return segments.value.filter(item => !isSegmentDraft(item) && !segmentStoryContext(item) && Number(item?.id || 0) > 0)
}

function shouldGenerateSegmentContextsBeforeLeaving(nextTab) {
  if (isHistoricalGovernanceView.value) return false
  if (prodTab.value !== 'shots') return false
  if (!currentStoryboardVersionLocked.value) return false
  if (!segmentsHaveReadyArrangement(segments.value)) return false
  const currentIndex = prodTabDefs.value.findIndex(item => item.id === 'shots')
  const nextIndex = prodTabDefs.value.findIndex(item => item.id === nextTab)
  return currentIndex >= 0 && nextIndex > currentIndex && missingSegmentStoryContextItems().length > 0
}

function prodTabLabel(tabId) {
  return prodTabDefs.value.find(item => item.id === tabId)?.label || '下一步'
}

async function ensureAllSegmentStoryContextsBeforeLeaving(nextTab) {
  if (!shouldGenerateSegmentContextsBeforeLeaving(nextTab)) return true
  const missing = missingSegmentStoryContextItems()
  if (!missing.length) return true
  const targetLabel = prodTabLabel(nextTab)
  segmentContextBulkRefreshing.value = true
  segmentContextBulkProgress.value = { done: 0, total: missing.length, current: segmentDisplayTitle(missing[0]) }
  segmentsLoading.value = true
  toast.info(`正在补齐 ${missing.length} 个片段的剧情说明，完成后进入${targetLabel}。`)
  try {
    for (let index = 0; index < missing.length; index += 1) {
      const segment = missing[index]
      segmentContextBulkProgress.value = {
        done: index,
        total: missing.length,
        current: segmentDisplayTitle(segment),
      }
      const updated = await segmentAPI.ensureStoryContext(segment.id, {
        text_config_id: activeSegmentTextConfigId.value || undefined,
      })
      patchLocalSegment(segment.id, updated)
      segmentContextBulkProgress.value = {
        done: index + 1,
        total: missing.length,
        current: index + 1 < missing.length ? segmentDisplayTitle(missing[index + 1]) : '',
      }
    }
    await loadSegmentArrangementState()
    toast.success('片段剧情说明已补齐')
    return true
  } catch (error) {
    toast.error(error.message || '片段剧情说明生成失败，请先处理后再进入下一步')
    return false
  } finally {
    segmentContextBulkRefreshing.value = false
    segmentContextBulkProgress.value = { done: 0, total: 0, current: '' }
    segmentsLoading.value = false
  }
}

async function switchProdTab(nextTab) {
  const target = nextTab === 'refs' ? 'videos' : nextTab === 'shotRepair' ? 'shotVideos' : nextTab
  if (!target || target === prodTab.value) return
  if (!await ensureAllSegmentStoryContextsBeforeLeaving(target)) return
  prodTab.value = target
}

function scheduleSegmentArrangementPoll() {
  clearSegmentArrangementPoll()
  if (!segmentArrangementPending.value || isHistoricalGovernanceView.value) return
  segmentArrangementPendingTimer = setTimeout(async () => {
    await loadSegments()
    if (segmentArrangementPending.value) scheduleSegmentArrangementPoll()
  }, 4000)
}

async function loadSegments() {
  if (!epId.value || !currentStoryboardVersionId.value || !sbs.value.length) {
    segments.value = []
    if (!epId.value || !currentStoryboardVersionId.value) {
      applySegmentArrangementState(null)
      setSegmentArrangementPendingFlag(false)
      clearSegmentArrangementPoll()
    }
    return
  }
  try {
    segments.value = currentStoryboardVersionLocked.value
      ? await segmentAPI.list(epId.value, currentStoryboardVersionId.value)
      : await segmentAPI.preview(epId.value, currentStoryboardVersionId.value)
    if (shouldLoadSegmentPromptReferenceData()) {
      await loadSegmentScopedCustomReferences(segments.value.map(item => Number(item.id || 0)))
    } else {
      promptScopedCustomRefs.value = promptScopedCustomRefs.value.filter(item => !Number(item?.segment_id || item?.segmentId || 0))
    }
    if (currentStoryboardVersionLocked.value) {
      if (shouldLoadSegmentStoryboardHistoryData()) {
        await loadSegmentStoryboardHistory()
      } else {
        segmentStoryboardHistoryById.value = {}
      }
      if (shouldLoadSegmentVideoHistoryData()) {
        await loadSegmentVideoHistory()
      } else {
        segmentVideoHistoryById.value = {}
      }
    } else {
      segmentStoryboardHistoryById.value = {}
      segmentVideoHistoryById.value = {}
    }
    const state = currentStoryboardVersionLocked.value
      ? await loadSegmentArrangementState()
      : null
    if (state?.status === 'processing') {
      scheduleSegmentArrangementPoll()
    } else if (segmentsHaveReadyArrangement(segments.value)) {
      setSegmentArrangementPendingFlag(false)
      clearSegmentArrangementPoll()
    } else {
      clearSegmentArrangementPoll()
    }
  } catch {
    segments.value = []
    segmentStoryboardHistoryById.value = {}
    segmentVideoHistoryById.value = {}
    try {
      const state = await loadSegmentArrangementState()
      if (state?.status === 'processing') scheduleSegmentArrangementPoll()
    } catch {
      applySegmentArrangementState(null)
      setSegmentArrangementPendingFlag(false)
      clearSegmentArrangementPoll()
    }
  }
}

async function loadSegmentStoryboardHistory() {
  const ids = segments.value.map(item => Number(item.id)).filter(id => id > 0)
  if (!ids.length) {
    segmentStoryboardHistoryById.value = {}
    return
  }
  const entries = await Promise.all(ids.map(async (id) => {
    try {
      const rows = await imageAPI.list({ segment_id: id, target_type: 'segment_storyboard' })
      return [id, rows || []]
    } catch {
      return [id, []]
    }
  }))
  segmentStoryboardHistoryById.value = Object.fromEntries(entries)
}

async function loadSegmentVideoHistory() {
  const ids = segments.value.map(item => Number(item.id)).filter(id => id > 0)
  if (!ids.length) {
    segmentVideoHistoryById.value = {}
    return
  }
  const entries = await Promise.all(ids.map(async (id) => {
    try {
      const rows = await videoAPI.list({
        segment_id: id,
        target_type: 'segment',
        storyboard_version_id: currentStoryboardVersionId.value,
      })
      return [id, rows || []]
    } catch {
      return [id, []]
    }
  }))
  segmentVideoHistoryById.value = Object.fromEntries(entries)
}

async function loadCustomRepairShots() {
  if (!epId.value || !currentStoryboardVersionId.value || !currentStoryboardVersionLocked.value) {
    customRepairShots.value = []
    customRepairVideoHistoryById.value = {}
    return
  }
  try {
    const rows = await customRepairShotAPI.list(epId.value, currentStoryboardVersionId.value)
    customRepairShots.value = Array.isArray(rows) ? rows : []
    await loadCustomRepairScopedCustomReferences(customRepairShots.value.map(item => Number(item.id || 0)))
    await loadCustomRepairVideoHistory()
  } catch {
    customRepairShots.value = []
    customRepairVideoHistoryById.value = {}
  }
}

async function loadCustomRepairVideoHistory() {
  const ids = customRepairShots.value.map(item => Number(item.id)).filter(id => id > 0)
  if (!ids.length) {
    customRepairVideoHistoryById.value = {}
    return
  }
  const entries = await Promise.all(ids.map(async (id) => {
    try {
      const rows = await videoAPI.list({
        custom_repair_shot_id: id,
        target_type: 'custom_shot_repair',
        storyboard_version_id: currentStoryboardVersionId.value,
      })
      return [id, rows || []]
    } catch {
      return [id, []]
    }
  }))
  customRepairVideoHistoryById.value = Object.fromEntries(entries)
}

async function autoArrangeSegments(force = false) {
  if (isHistoricalGovernanceView.value || segmentsLoading.value || segmentArrangementPending.value) return
  if (!sbs.value.length) {
    toast.warning('请先完成镜头拆解')
    return
  }
  if (!await ensureStoryboardLockedForProduction('生成默认片段分组')) return
  if (force) {
    const confirmed = await dialogConfirm({
      title: '重新生成默认片段分组？',
      message: '系统会按当前镜头重新生成默认片段分组，覆盖你现在看到的片段划分。',
      detail: '分组已经保存时，不会自动重跑；只有你明确确认才会覆盖当前结果。新片段的剧情说明会在生成 Prompt 或视频前补齐。',
      confirmLabel: '重新生成默认分组',
      cancelLabel: '保持当前分组',
      destructive: true,
    })
    if (!confirmed) return
  }
  segmentsLoading.value = true
  setSegmentArrangementPendingFlag(true)
  scheduleSegmentArrangementPoll()
  try {
    segments.value = await segmentAPI.autoArrange({
      episode_id: epId.value,
      storyboard_version_id: currentStoryboardVersionId.value,
      force,
    })
    if (segmentsHaveReadyArrangement(segments.value)) {
      setSegmentArrangementPendingFlag(false)
      clearSegmentArrangementPoll()
    }
    await loadSegmentArrangementState()
    await loadSegmentStoryboardHistory()
    await loadSegmentVideoHistory()
    toast.success(force ? '默认片段分组已重新生成' : '默认片段分组已生成')
  } catch (error) {
    setSegmentArrangementPendingFlag(false)
    clearSegmentArrangementPoll()
    toast.error(error.message || '片段分组生成失败')
  } finally {
    segmentsLoading.value = false
  }
}

function applySegmentMutationResult(result, fallbackSuccess = '片段分组已更新') {
  const nextSegments = Array.isArray(result) ? result : result?.segments
  if (Array.isArray(nextSegments)) segments.value = nextSegments
  const warnings = Array.isArray(result?.warnings) ? result.warnings : []
  if (warnings.length) {
    toast.warning(warnings.join('；'))
  } else {
    toast.success(fallbackSuccess)
  }
}

function canDragSegmentBoundaryShot(segment, shotIndex, segmentIndex) {
  if (
    isHistoricalGovernanceView.value
    || isSegmentDraft(segment)
    || !currentStoryboardVersionLocked.value
    || segmentsLoading.value
    || segmentArrangementPending.value
  ) return false
  const shots = Array.isArray(segment?.storyboards) ? segment.storyboards : []
  if (shots.length <= 1) return false
  return (shotIndex === 0 && segmentIndex > 0) || (shotIndex === shots.length - 1 && segmentIndex < segments.value.length - 1)
}

function isSegmentBoundaryDropTarget(segmentIndex) {
  const drag = segmentBoundaryDrag.value
  if (drag.sourceIndex < 0 || drag.targetIndex < 0) return false
  return drag.targetIndex === segmentIndex
}

function validSegmentBoundaryDropTarget(targetIndex) {
  const drag = segmentBoundaryDrag.value
  if (drag.sourceIndex < 0 || drag.shotIndex < 0) return false
  const source = segments.value[drag.sourceIndex]
  const shots = Array.isArray(source?.storyboards) ? source.storyboards : []
  if (targetIndex === drag.sourceIndex - 1 && drag.shotIndex === 0) return true
  if (targetIndex === drag.sourceIndex + 1 && drag.shotIndex === shots.length - 1) return true
  return false
}

function onSegmentBoundaryDragStart(segment, shot, shotIndex, segmentIndex, event) {
  if (!canDragSegmentBoundaryShot(segment, shotIndex, segmentIndex)) {
    event?.preventDefault?.()
    return
  }
  segmentBoundaryDrag.value = {
    sourceIndex: segmentIndex,
    shotIndex,
    storyboardId: Number(shot?.id || 0),
    targetIndex: -1,
  }
  if (event?.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(shot?.id || ''))
  }
}

function onSegmentBoundaryDragOver(targetIndex, event) {
  if (!validSegmentBoundaryDropTarget(targetIndex)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  if (segmentBoundaryDrag.value.targetIndex !== targetIndex) {
    segmentBoundaryDrag.value = { ...segmentBoundaryDrag.value, targetIndex }
  }
}

function onSegmentBoundaryDragLeave(targetIndex) {
  if (segmentBoundaryDrag.value.targetIndex !== targetIndex) return
  segmentBoundaryDrag.value = { ...segmentBoundaryDrag.value, targetIndex: -1 }
}

function onSegmentBoundaryDragEnd() {
  segmentBoundaryDrag.value = { sourceIndex: -1, shotIndex: -1, storyboardId: 0, targetIndex: -1 }
}

function buildSegmentRearrangeGroups(sourceIndex, targetIndex) {
  const groups = segments.value.map(segment => (Array.isArray(segment?.storyboards) ? segment.storyboards : [])
    .map(shot => Number(shot?.id || 0))
    .filter(Boolean))
  const sourceGroup = groups[sourceIndex]
  const targetGroup = groups[targetIndex]
  if (!sourceGroup || !targetGroup || sourceGroup.length <= 1) return null
  if (targetIndex === sourceIndex - 1) {
    const moved = sourceGroup.shift()
    if (!moved) return null
    targetGroup.push(moved)
  } else if (targetIndex === sourceIndex + 1) {
    const moved = sourceGroup.pop()
    if (!moved) return null
    targetGroup.unshift(moved)
  } else {
    return null
  }
  if (groups.some(group => !group.length)) return null
  return groups.map(storyboardIds => ({ storyboard_ids: storyboardIds }))
}

async function onSegmentBoundaryDrop(targetIndex, event) {
  if (!validSegmentBoundaryDropTarget(targetIndex)) return
  event.preventDefault()
  const drag = segmentBoundaryDrag.value
  const groups = buildSegmentRearrangeGroups(drag.sourceIndex, targetIndex)
  onSegmentBoundaryDragEnd()
  if (!groups) {
    toast.error('只能拖动相邻片段边界镜头')
    return
  }
  if (!await ensureStoryboardLockedForProduction('调整片段边界')) return
  segmentsLoading.value = true
  try {
    const result = await segmentAPI.rearrange({
      episode_id: epId.value,
      storyboard_version_id: currentStoryboardVersionId.value,
      groups,
    })
    applySegmentMutationResult(result, '片段边界已调整')
    await loadSegmentStoryboardHistory()
    await loadSegmentVideoHistory()
  } catch (error) {
    toast.error(error.message || '片段边界调整失败')
  } finally {
    segmentsLoading.value = false
  }
}

async function updateSegmentMeta(segment, updates) {
  if (isHistoricalGovernanceView.value || isSegmentDraft(segment) || !segment?.id) return
  if (!await ensureStoryboardLockedForProduction('编辑片段标题描述')) return
  const payload = {}
  if (updates.title !== undefined && String(updates.title || '').trim() !== String(segment.title || '').trim()) {
    payload.title = String(updates.title || '').trim()
  }
  if (updates.description !== undefined && String(updates.description || '').trim() !== String(segment.description || '').trim()) {
    payload.description = String(updates.description || '').trim()
  }
  if (updates.story_context !== undefined && String(updates.story_context || '').trim() !== segmentStoryContext(segment)) {
    payload.story_context = String(updates.story_context || '').trim()
  }
  if (!Object.keys(payload).length) return
  try {
    const updated = await segmentAPI.update(segment.id, payload)
    const index = segments.value.findIndex(item => Number(item.id) === Number(segment.id))
    if (index >= 0) segments.value[index] = { ...segments.value[index], ...updated }
    toast.success('片段信息已保存')
  } catch (error) {
    toast.error(error.message || '片段信息保存失败')
    await loadSegments()
  }
}

function segmentDurationValue(segment) {
  return durationValue(durationKey('segment', segment?.id), segment?.duration, 10, clampSegmentVideoDuration)
}

function setSegmentDurationDraft(segment, rawValue) {
  if (!segment?.id) return
  setDurationDraft(durationKey('segment', segment.id), rawValue, 10, clampSegmentVideoDuration)
}

function isSegmentDurationDisabled(segment) {
  return isSegmentDraft(segment)
    || isHistoricalGovernanceView.value
    || !currentStoryboardVersionLocked.value
    || isDurationSaving(durationKey('segment', segment?.id))
}

async function updateSegmentDuration(segment, rawValue) {
  if (!segment?.id || isSegmentDurationDisabled(segment)) return
  if (!await ensureStoryboardLockedForProduction('编辑片段时长')) return
  const key = durationKey('segment', segment.id)
  const previous = clampSegmentVideoDuration(segment.duration, 10)
  const next = setDurationDraft(key, rawValue, 10, clampSegmentVideoDuration)
  if (next === previous) {
    clearDurationDraft(key)
    return
  }
  patchLocalSegment(segment.id, { duration: next })
  setDurationSaving(key, true)
  try {
    const updated = await segmentAPI.update(segment.id, { duration: next })
    patchLocalSegment(segment.id, { ...updated, duration: next })
    clearDurationDraft(key)
    toast.success('片段时长已保存')
  } catch (error) {
    patchLocalSegment(segment.id, { duration: previous })
    clearDurationDraft(key)
    toast.error(error.message || '片段时长保存失败')
  } finally {
    setDurationSaving(key, false)
  }
}

async function splitSegmentAt(segment, shot) {
  if (isHistoricalGovernanceView.value || isSegmentDraft(segment) || !segment?.id || !shot?.id || segmentsLoading.value) return
  if (!await ensureStoryboardLockedForProduction('拆分片段')) return
  segmentsLoading.value = true
  try {
    const result = await segmentAPI.split(segment.id, { storyboard_id: shot.id })
    applySegmentMutationResult(result, '已拆成新片段')
    await loadSegmentStoryboardHistory()
    await loadSegmentVideoHistory()
  } catch (error) {
    toast.error(error.message || '拆分片段失败')
  } finally {
    segmentsLoading.value = false
  }
}

async function mergeSegment(segment, direction) {
  if (isHistoricalGovernanceView.value || isSegmentDraft(segment) || !segment?.id || segmentsLoading.value) return
  if (!await ensureStoryboardLockedForProduction(direction === 'previous' ? '并入上一片段' : '并入下一片段')) return
  segmentsLoading.value = true
  try {
    const result = await segmentAPI.merge(segment.id, direction)
    applySegmentMutationResult(result, direction === 'previous' ? '已并入上一片段' : '已并入下一片段')
    await loadSegmentStoryboardHistory()
    await loadSegmentVideoHistory()
  } catch (error) {
    toast.error(error.message || '合并片段失败')
  } finally {
    segmentsLoading.value = false
  }
}

function getSegmentVideoUrl(segment) {
  return normalizeAssetImagePath(segment?.video_url || segment?.videoUrl || '')
}

function getSegmentVideoTaskUrl(task) {
  return getVideoTaskUrl(task)
}

function getSelectedSegmentVideoHistoryTask(segment) {
  const selectedId = getSelectedSegmentVideoGenId(segment)
  if (!selectedId) return null
  return segmentVideoHistory(segment?.id).find(task => getVideoTaskId(task) === selectedId) || null
}

function getLatestCompletedSegmentVideoTask(segment) {
  return segmentVideoHistory(segment?.id).find(task => isGenerationCompleted(getVideoTaskStatus(task)) && getSegmentVideoTaskUrl(task)) || null
}

function getSegmentVideoPreviewUrl(segment) {
  const currentUrl = getSegmentVideoUrl(segment)
  const selectedId = getSelectedSegmentVideoGenId(segment)
  const selectedUrl = selectedId ? getSegmentVideoTaskUrl(getSelectedSegmentVideoHistoryTask(segment)) : ''
  return normalizeAssetImagePath(resolveTerminalMediaPath({
    currentPath: currentUrl,
    selectedGenerationId: selectedId,
    selectedPath: selectedUrl,
    latestCompletedPath: getSegmentVideoTaskUrl(getLatestCompletedSegmentVideoTask(segment)),
  }))
}

function hasSegmentVideo(segment) {
  return !!getSegmentVideoPreviewUrl(segment)
}

function getSelectedSegmentVideoGenId(segment) {
  return Number(segment?.selected_video_gen_id || segment?.selectedVideoGenId || 0)
}

function segmentVideoHistory(segmentId) {
  return segmentVideoHistoryById.value[Number(segmentId)] || []
}

function selectedSegmentVideoTask(segment) {
  const history = segmentVideoHistory(segment?.id)
  const selectedId = getSelectedSegmentVideoGenId(segment)
  if (selectedId) {
    const selected = history.find(task => getVideoTaskId(task) === selectedId)
    if (selected) return selected
  }
  return history.find(task => isGenerationCompleted(getVideoTaskStatus(task)) && getVideoTaskUrl(task)) || history[0] || null
}

function segmentVideoPreviewKey(segment) {
  return mediaPreviewKey('segment-video', segment?.id, getSegmentVideoPreviewUrl(segment))
}

function segmentPreviewAspectRatio(segment) {
  return videoTaskAspectRatio(selectedSegmentVideoTask(segment), segmentVideoPreviewKey(segment))
}

function isCurrentSegmentVideoHistoryTask(task, segment) {
  return getSelectedSegmentVideoGenId(segment) && getVideoTaskId(task) === getSelectedSegmentVideoGenId(segment)
}

function canUseSegmentVideoHistoryTask(task, segment) {
  return isGenerationCompleted(getVideoTaskStatus(task))
    && hasVideoTaskLocalFile(task)
    && !isCurrentSegmentVideoHistoryTask(task, segment)
}

async function selectSegmentVideoHistory(task) {
  if (isHistoricalGovernanceView.value) return
  if (!await ensureStoryboardLockedForProduction('切换片段视频版本')) return
  const id = getVideoTaskId(task)
  if (!id) return
  try {
    await videoAPI.select(id)
    toast.success('已切换片段视频版本')
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error.message || '切换片段视频版本失败')
  }
}

function isPendingSegmentVideo(segmentId) {
  const id = Number(segmentId)
  if (pendingSegmentVideoIds.value.includes(id)) return true
  const latest = segmentVideoHistory(id)[0]
  return isGenerationPending(getVideoTaskStatus(latest))
}

function segmentPendingVideoLabel(segment) {
  return pendingVideoLabelForTask(segmentVideoHistory(segment?.id)[0], '视频生成中')
}

function segmentPendingVideoShortLabel(segment) {
  return pendingVideoShortLabelForTask(segmentVideoHistory(segment?.id)[0])
}

function getSegmentStoryboardImageUrl(segment) {
  const currentPath = normalizeAssetImagePath(segment?.storyboard_image_url || segment?.storyboardImageUrl || '')
  const selectedId = getSelectedSegmentImageGenId(segment)
  const selectedTask = selectedId
    ? segmentStoryboardHistory(segment?.id).find(task => getImageTaskId(task) === selectedId) || null
    : null
  const latestCompleted = segmentStoryboardHistory(segment?.id)
    .find(task => isGenerationCompleted(getImageTaskStatus(task)) && getImageTaskUrl(task)) || null
  return normalizeAssetImagePath(resolveTerminalMediaPath({
    currentPath,
    selectedGenerationId: selectedId,
    selectedPath: getImageTaskUrl(selectedTask),
    latestCompletedPath: getImageTaskUrl(latestCompleted),
  }))
}

function hasSegmentStoryboardImage(segment) {
  return !!getSegmentStoryboardImageUrl(segment)
}

function getSelectedSegmentImageGenId(segment) {
  return Number(segment?.selected_image_gen_id || segment?.selectedImageGenId || 0)
}

function segmentStoryboardHistory(segmentId) {
  return segmentStoryboardHistoryById.value[Number(segmentId)] || []
}

function isPendingSegmentStoryboard(segmentId) {
  const id = Number(segmentId)
  if (pendingSegmentStoryboardIds.value.includes(id)) return true
  const latest = segmentStoryboardHistory(id)[0]
  return isGenerationPending(getImageTaskStatus(latest))
}

function isCurrentSegmentStoryboardTask(task, segment) {
  return getSelectedSegmentImageGenId(segment) && getImageTaskId(task) === getSelectedSegmentImageGenId(segment)
}

function canUseSegmentStoryboardTask(task, segment) {
  return canSelectImageHistoryTask(task) && !isCurrentSegmentStoryboardTask(task, segment)
}

function segmentStoryboardHistoryActionTitle(task, segment) {
  const title = getImageHistoryTaskTitle(task)
  if (!isHistoricalGovernanceView.value && !isSegmentDraft(segment) && canUseSegmentStoryboardTask(task, segment)) {
    return `${title} · 点击切换为当前片段故事板`
  }
  if (isCurrentSegmentStoryboardTask(task, segment)) {
    return `${title} · 当前使用版本`
  }
  return title
}

function applySegmentStoryboardHistory(segment, task) {
  if (!segment || !canApplyImageHistoryTask(task)) return
  const generationId = getImageTaskId(task)
  const imagePath = normalizeAssetImagePath(getImageTaskUrl(task))
  segment.selected_image_gen_id = generationId
  segment.selectedImageGenId = generationId
  segment.storyboard_image_url = imagePath
  segment.storyboardImageUrl = imagePath
}

async function previewAndSelectSegmentStoryboardHistory(task, segment) {
  const shouldPersist = !isHistoricalGovernanceView.value && !isSegmentDraft(segment) && canUseSegmentStoryboardTask(task, segment)
  applySegmentStoryboardHistory(segment, task)
  if (!shouldPersist) return
  await selectSegmentStoryboardHistory(task, segment)
}

function getSegmentStoryboardLayout(segment) {
  const saved = String(segment?.storyboard_layout || segment?.storyboardLayout || '').trim()
  if (saved) return saved
  const shots = getSegmentStoryboards(segment)
  const shotCount = shots.length
  const duration = Number(segment?.duration || 0)
  const sceneKeys = new Set(shots
    .map(item => `${compactRefText(item?.location)}|${compactRefText(item?.time)}`)
    .filter(key => key !== '|'))
  const shotTypes = new Set(shots.map(item => compactRefText(item?.shot_type || item?.shotType)).filter(Boolean))
  const turnScore = shots.filter((item) => /(转|忽然|突然|发现|震惊|紧张|冲突|靠近|离开|进入|抬头|回头|崩溃|犹豫|对峙|追|躲|拉|推|举|落|笑|哭|喊|dialogue|realize|turn|shock|tension|move)/i.test([
    item?.title,
    item?.description,
    item?.action,
    item?.dialogue,
    item?.movement,
    item?.atmosphere,
    item?.result,
  ].map(value => String(value || '')).join(' '))).length
  return shotCount >= 4 || duration >= 13 || sceneKeys.size > 1 || shotTypes.size >= 3 || turnScore >= 3 ? '4x4' : '3x3'
}

function getSegmentStoryboardCellCount(segment) {
  return getSegmentStoryboardLayout(segment) === '4x4' ? 16 : 9
}

function getSegmentStoryboardGridSpec(segment) {
  const layout = getSegmentStoryboardLayout(segment)
  if (layout === '4x4') return '4列 x 4行，正好16格'
  return '3列 x 3行，正好9格'
}

function compactStoryboardFact(value, max = 180) {
  return compactRefText(value)
    .replace(/\s+/g, ' ')
    .slice(0, max)
}

function segmentShotSceneLabel(shot) {
  const location = compactStoryboardFact(shot?.location, 80)
  const time = compactStoryboardFact(shot?.time, 40)
  return [location, time].filter(Boolean).join(' / ') || '沿用当前片段场景'
}

function segmentShotReferenceNames(shot) {
  return buildStoryboardReferencePool(shot)
    .map(item => item.refName)
    .filter((name, index, list) => name && list.indexOf(name) === index)
}

function segmentShotPlotFact(shot) {
  const facts = [
    shot?.description,
    shot?.action,
    shot?.movement,
    shot?.atmosphere,
    shot?.result,
    shot?.dialogue ? `对白/旁白：${shot.dialogue}` : '',
  ].map(value => compactStoryboardFact(value, 220)).filter(Boolean)
  return facts.join('；') || '按镜头标题表达这一拍的动作和情绪'
}

function buildSegmentStoryboardShotFacts(segment) {
  let cursor = 0
  return getSegmentStoryboards(segment).map((shot, index) => {
    const duration = Math.max(1, Number(shot?.duration || 0) || 5)
    const start = cursor
    cursor += duration
    const number = String(shot?.storyboard_number || shot?.storyboardNumber || index + 1).padStart(2, '0')
    const title = compactStoryboardFact(shot?.title || `镜头 #${number}`, 80)
    const shotType = compactStoryboardFact(shot?.shot_type || shot?.shotType || '未设景别', 40)
    const refs = segmentShotReferenceNames(shot).map(name => `@${name}`).join('、') || '无明确资产'
    return [
      `镜头 #${number}`,
      `${start}-${cursor}秒`,
      `标题：${title}`,
      `场景：${segmentShotSceneLabel(shot)}`,
      `景别：${shotType}`,
      `资产：${refs}`,
      `剧情事实：${segmentShotPlotFact(shot)}`,
    ].join(' ｜ ')
  })
}

function buildSegmentStoryboardPrompt(segment) {
  const saved = String(segment?.storyboard_prompt || segment?.storyboardPrompt || '').trim()
  if (saved) return saved
  const layout = getSegmentStoryboardLayout(segment)
  const cellCount = getSegmentStoryboardCellCount(segment)
  const refs = buildSegmentReferencePool(segment).map(item => item.refName)
  const shotFacts = buildSegmentStoryboardShotFacts(segment)
  const shotCount = shotFacts.length
  const gridSpec = getSegmentStoryboardGridSpec(segment)
  return [
    `【任务】只为当前片段生成一张 ${layout} 片段故事板图。画布必须是标准网格：${gridSpec}，每格等宽等高，不能多格、少格、合并格或改成其他列数。`,
    `【片段事实】片段标题：${segmentDisplayTitle(segment)}；总时长：${segment?.duration || 0}s；包含 ${shotCount} 个镜头。`,
    refs.length ? `【可用资产】只能使用这些已列出的角色/场景/道具/参考图：${refs.map(item => `@${item}`).join('、')}。` : '【可用资产】没有额外资产时，只根据镜头事实画面，不要新增人物或地点。',
    '【硬性一致性】画面必须严格对应下面的“镜头事实表”。不得改剧情、不得新增事件、不得换场景、不得离开镜头事实表写明的地点、不得加入未列出的角色或道具。',
    `【画面顺序】按镜头顺序从左到右、从上到下铺满 ${cellCount} 格；每个镜头至少占 1 格。格数多于镜头数时，只能把同一镜头拆成更细的连续动作、表情、视角或景别变化，不得添加新剧情。`,
    '【画面要求】这是导演用的片段故事板，不是漫画。不要对白字、字幕、UI、说明文字、标题、logo、水印、AI生成标识、分镜编号或任何可读文字；只用画面表达构图、人物位置、景别、运动方向、情绪和连续性。',
    shotFacts.length ? `【镜头事实表】\n${shotFacts.map(item => `- ${item}`).join('\n')}` : '',
    `【最终检查】最终图片必须一眼看出是 ${gridSpec} 的规则故事板。如果某一格无法对应镜头事实表里的某个镜头或同镜头连续细节，就不要画这一格内容。`,
  ].filter(Boolean).join('\n')
}

function buildPromptReferenceLines(pool) {
  const byKind = {
    scene: pool.filter(item => item.kind === 'scene').map(item => `@${item.refName}`),
    character: pool.filter(item => item.kind === 'character').map(item => `@${item.refName}`),
    prop: pool.filter(item => item.kind === 'prop').map(item => `@${item.refName}`),
    custom_reference: pool.filter(item => item.kind === 'custom_reference' || item.kind === 'prompt_reference').map(item => `@${item.refName}`),
  }
  return [
    byKind.scene.length ? `场景：${byKind.scene.join('、')}` : '',
    byKind.character.length ? `角色：${byKind.character.join('、')}` : '',
    byKind.prop.length ? `道具：${byKind.prop.join('、')}` : '',
    byKind.custom_reference.length ? `参考：${byKind.custom_reference.join('、')}` : '',
  ].filter(Boolean).join('\n')
}

function stripSegmentStoryboardReferenceBlock(prompt) {
  const lines = String(prompt || '').split('\n')
  let index = 0
  while (index < lines.length && /^(场景|角色|道具|参考)：/.test(lines[index].trim())) {
    index += 1
  }
  while (index < lines.length && !lines[index].trim()) index += 1
  return lines.slice(index).join('\n').trim()
}

function refreshSegmentStoryboardPromptAssetLinksForSegment(segment, currentPrompt) {
  const pool = buildSegmentReferencePool(segment)
  const imagePool = imageReadyReferencePool(pool)
  const referenceLines = buildPromptReferenceLines(imagePool)
  const bodyPrompt = replaceSharedLooseReferenceTokens(stripSegmentStoryboardReferenceBlock(currentPrompt), imagePool)
  return [referenceLines, bodyPrompt].filter(Boolean).join('\n')
}

async function saveSegmentStoryboardPrompt(segment, prompt) {
  if (isHistoricalGovernanceView.value || !segment?.id || isSegmentDraft(segment)) return
  if (!await ensureStoryboardLockedForProduction('保存片段故事板 Prompt')) return false
  const nextPrompt = String(prompt || '').trim()
  if (!nextPrompt || nextPrompt === String(segment.storyboard_prompt || segment.storyboardPrompt || '').trim()) return segment
  try {
    const updated = await segmentAPI.update(segment.id, { storyboard_prompt: nextPrompt })
    const index = segments.value.findIndex(item => Number(item.id) === Number(segment.id))
    if (index >= 0) {
      segments.value[index] = {
        ...segments.value[index],
        ...updated,
        storyboard_prompt: nextPrompt,
        storyboardPrompt: nextPrompt,
      }
    }
    toast.success('片段故事板 Prompt 已保存')
    return updated
  } catch (error) {
    toast.error(error.message || '保存片段故事板 Prompt 失败')
    return false
  }
}

function refreshSegmentStoryboardPrompt(segment) {
  if (isHistoricalGovernanceView.value || !segment?.id || isSegmentDraft(segment)) return
  const nextPrompt = buildSegmentStoryboardPrompt({ ...segment, storyboard_prompt: '', storyboardPrompt: '' })
  void saveSegmentStoryboardPrompt(segment, nextPrompt)
}

const segmentStoryboardPromptTarget = computed(() => findSegmentById(segmentStoryboardPromptEditor.value.segmentId))

const segmentStoryboardPromptReferenceModel = computed(() => (
  segmentStoryboardPromptTarget.value
    ? buildSegmentPromptReferenceModel(
        segmentStoryboardPromptTarget.value,
        segmentStoryboardPromptEditor.value.prompt,
        imageReferenceLimit.value,
      )
    : null
))

const segmentStoryboardPromptReferenceState = computed(() => (
  segmentStoryboardPromptReferenceModel.value
    ? segmentStoryboardPromptReferenceModel.value.state
    : { matchedAssets: [], matched: [], unknown: [], ambiguous: [], pool: [] }
))

const segmentStoryboardPromptReferenceCards = computed(() => {
  return segmentStoryboardPromptReferenceModel.value?.cards || []
})

const segmentStoryboardPromptReferencePreview = computed(() => (
  segmentStoryboardPromptReferenceModel.value?.highlightedPrompt || ''
))

const segmentStoryboardPromptReferenceIssue = computed(() => segmentStoryboardPromptReferenceModel.value?.validationMessage || '')

async function openSegmentStoryboardPromptEditor(segment) {
  if (!segment?.id || isSegmentDraft(segment)) return
  if (!await ensureStoryboardLockedForProduction('编辑片段故事板 Prompt')) return
  const prompt = refreshSegmentStoryboardPromptAssetLinksForSegment(segment, buildSegmentStoryboardPrompt(segment))
  segmentStoryboardPromptEditor.value = {
    open: true,
    segmentId: segment.id,
    title: `${segmentDisplayTitle(segment)} 故事板 Prompt`,
    prompt,
    originalPrompt: prompt,
    saving: false,
  }
}

function resetSegmentStoryboardPromptEditor() {
  segmentStoryboardPromptEditor.value.prompt = segmentStoryboardPromptEditor.value.originalPrompt
}

function refreshSegmentStoryboardPromptAssetLinks() {
  const segment = findSegmentById(segmentStoryboardPromptEditor.value.segmentId)
  if (!segment) return
  segmentStoryboardPromptEditor.value.prompt = refreshSegmentStoryboardPromptAssetLinksForSegment(segment, segmentStoryboardPromptEditor.value.prompt || buildSegmentStoryboardPrompt(segment))
}

async function saveSegmentStoryboardPromptEditor() {
  const editor = segmentStoryboardPromptEditor.value
  if (!editor.open || !editor.segmentId) return null
  const segment = findSegmentById(editor.segmentId)
  if (!segment || isSegmentDraft(segment)) return false
  if (!await ensureStoryboardLockedForProduction('保存片段故事板 Prompt')) return false
  const nextPrompt = String(editor.prompt || '')
  if (nextPrompt === String(segment.storyboard_prompt || segment.storyboardPrompt || '')) return findSegmentById(editor.segmentId)
  editor.saving = true
  try {
    const updated = await segmentAPI.update(editor.segmentId, { storyboard_prompt: nextPrompt })
    const index = segments.value.findIndex(item => Number(item.id) === Number(editor.segmentId))
    if (index >= 0) {
      segments.value[index] = {
        ...segments.value[index],
        ...updated,
        storyboard_prompt: nextPrompt,
        storyboardPrompt: nextPrompt,
      }
    }
    editor.originalPrompt = nextPrompt
    toast.success('片段故事板 Prompt 已保存')
    return findSegmentById(editor.segmentId)
  } catch (error) {
    toast.error(error.message || '片段故事板 Prompt 保存失败')
    return false
  } finally {
    editor.saving = false
  }
}

async function closeSegmentStoryboardPromptEditor() {
  const saved = await saveSegmentStoryboardPromptEditor()
  if (saved === false) return
  segmentStoryboardPromptEditor.value.open = false
}

async function submitSegmentStoryboardPromptEditor() {
  const promptOverride = String(segmentStoryboardPromptEditor.value.prompt || '')
  const saved = await saveSegmentStoryboardPromptEditor()
  if (saved === false) return
  const segment = saved || findSegmentById(segmentStoryboardPromptEditor.value.segmentId)
  segmentStoryboardPromptEditor.value.open = false
  if (segment) await genSegmentStoryboard(segment, { confirm: true, promptOverride })
}

function getSegmentStoryboardReferenceImages(segment, prompt = buildSegmentStoryboardPrompt(segment)) {
  return buildSegmentPromptReferenceModel(segment, prompt, imageReferenceLimit.value).sendableImageUrls
}

async function selectSegmentStoryboardHistory(task, segment) {
  if (isHistoricalGovernanceView.value || isSegmentDraft(segment)) return
  if (!await ensureStoryboardLockedForProduction('切换片段故事板版本')) return
  const id = getImageTaskId(task)
  if (!id) return
  try {
    await imageAPI.select(id)
    toast.success('已切换片段故事板版本')
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error.message || '切换片段故事板版本失败')
    await refreshWorkbenchData()
  }
}

async function genSegmentStoryboard(segment, options = { confirm: true }) {
  if (isHistoricalGovernanceView.value || !segment?.id || isSegmentDraft(segment) || isPendingSegmentStoryboard(segment.id)) return
  if (!await ensureStoryboardLockedForProduction('生成片段故事板图')) return
  const prompt = options.promptOverride || refreshSegmentStoryboardPromptAssetLinksForSegment(segment, buildSegmentStoryboardPrompt(segment))
  if (!prompt) {
    toast.warning('片段缺少故事板 Prompt')
    return
  }
  const promptModel = buildSegmentPromptReferenceModel(segment, prompt, imageReferenceLimit.value)
  if (promptModel.validationMessage) {
    toast.error(promptModel.validationMessage)
    return
  }
  if (options.confirm && !await confirmExternalAiCall('生成片段故事板图')) return
  pendingSegmentStoryboardIds.value = [...pendingSegmentStoryboardIds.value, Number(segment.id)]
  try {
    const result = await imageAPI.generate({
      segment_id: segment.id,
      target_type: 'segment_storyboard',
      drama_id: dramaId,
      image_type: 'segment_storyboard',
      frame_type: getSegmentStoryboardLayout(segment),
      prompt,
      size: imageSize.value,
      quality: imageQualityForRequest.value,
      reference_images: promptModel.sendableImageUrls,
      reference_snapshot: buildReferenceSnapshot(promptModel.sendableAssets),
      config_id: activeImageConfigId.value,
    })
    toast.success('片段故事板图已提交生成')
    await loadSegmentStoryboardHistory()
    pollSegmentStoryboardGeneration(getImageTaskId(result), segment.id)
  } catch (error) {
    toast.error(error.message || '片段故事板图生成失败')
    pendingSegmentStoryboardIds.value = pendingSegmentStoryboardIds.value.filter(id => id !== Number(segment.id))
  }
}

function pollSegmentStoryboardGeneration(generationId, segmentId) {
  if (!generationId) {
    pendingSegmentStoryboardIds.value = pendingSegmentStoryboardIds.value.filter(id => id !== Number(segmentId))
    return
  }
  startPagePolling(async () => {
    try {
      const result = await imageAPI.get(generationId)
      await loadSegments()
      if (!isPagePollingActive()) return true
      if (isGenerationCompleted(result?.status)) {
        pendingSegmentStoryboardIds.value = pendingSegmentStoryboardIds.value.filter(id => id !== Number(segmentId))
        toast.success('片段故事板图生成完成')
        return true
      }
      if (isGenerationFailed(result?.status)) {
        pendingSegmentStoryboardIds.value = pendingSegmentStoryboardIds.value.filter(id => id !== Number(segmentId))
        toast.error(result?.error_msg || result?.errorMsg || '片段故事板图生成失败')
        return true
      }
    } catch {
      // Continue polling.
    }
    return false
  }, { attempts: 120, delay: 4000 })
}

function setEditorCompileResult(editor, result, options = {}) {
  return setCompiledVideoPrompt(editor, result, options)
}

function markEditorPromptSaved(editor, prompt) {
  markVideoPromptSaved(editor, prompt)
}

async function pollEditorVideoCompileLatest(editor, request, stillOpen, attempts = 60, onCompleted = null) {
  for (let index = 0; index < attempts; index += 1) {
    if (!stillOpen()) return
    try {
      const latest = await videoPromptCompileAPI.latest(request)
      if (isGenerationCompleted(latest?.status)) {
        const prompt = setEditorCompileResult(editor, latest.result)
        if (prompt && onCompleted) {
          const savedPrompt = await onCompleted(prompt)
          if (savedPrompt) markEditorPromptSaved(editor, savedPrompt)
        }
        return
      }
      if (isGenerationFailed(latest?.status)) {
        setCompileFailed(editor, latest.message || latest.errorCode || '视频 Prompt 生成失败')
        return
      }
      if (isGenerationPending(latest?.status)) setCompilePendingPhase(editor, 'compile')
      else setCompileIdle(editor)
      await new Promise(resolve => setTimeout(resolve, 1000))
    } catch (error) {
      setCompileFailed(editor, error.message || '读取最近视频 Prompt 失败')
      return
    }
  }
  if (stillOpen()) {
    setCompileFailed(editor, '视频 Prompt 生成超时')
  }
}

async function loadEditorVideoCompileLatest(editor, request, stillOpen, onCompleted = null) {
  try {
    const latest = await videoPromptCompileAPI.latest(request)
    if (isGenerationCompleted(latest?.status)) {
      const prompt = setEditorCompileResult(editor, latest.result)
      if (prompt && onCompleted) {
        const savedPrompt = await onCompleted(prompt)
        if (savedPrompt) markEditorPromptSaved(editor, savedPrompt)
      }
      return
    }
    if (isGenerationPending(latest?.status)) {
      setCompilePendingPhase(editor, 'compile')
      void pollEditorVideoCompileLatest(editor, request, stillOpen, 60, onCompleted)
      return
    }
    if (isGenerationFailed(latest?.status)) {
      setCompileFailed(editor, latest.message || latest.errorCode || '视频 Prompt 生成失败')
      return
    }
    setCompileIdle(editor)
  } catch (error) {
    setCompileFailed(editor, error.message || '读取最近视频 Prompt 失败')
  }
}

async function generateEditorVideoPrompt(editor, request, options = {}) {
  if (!options.skipOverwriteConfirm && String(editor.prompt || '').trim()
    && String(editor.prompt || '').trim() !== String(editor.lastCompiledPrompt || '').trim()) {
    const confirmed = await dialogConfirm({
      title: '覆盖当前 Prompt？',
      message: '生成新的 Prompt 会替换编辑框里的当前内容。',
      confirmLabel: '覆盖并生成',
      cancelLabel: '继续编辑',
      destructive: true,
    })
    if (!confirmed) return false
  }
  setCompilePendingPhase(editor, 'compile')
  try {
    const result = await videoPromptCompileAPI.compile(request)
    const prompt = setEditorCompileResult(editor, result)
    if (!prompt) return ''
    toast.success('视频 Prompt 已生成')
    return prompt
  } catch (error) {
    if (error?.message === 'compile_cancelled') {
      setCompileIdle(editor)
      return ''
    }
    setCompileFailed(editor, error.message || '视频 Prompt 生成失败')
    toast.error(editor.compileError)
    return ''
  }
}

async function cancelEditorVideoCompile(editor, request) {
  try {
    await videoPromptCompileAPI.cancel(request)
    setCompileIdle(editor)
  } catch (error) {
    toast.error(error.message || '取消视频 Prompt 生成失败')
  }
}

function looksLikeLegacySegmentVideoPrompt(value) {
  return /<\/?(location|role|voice|prop)>|<n>/i.test(String(value || ''))
}

function normalizeLegacySegmentVideoPrompt(value) {
  return String(value || '')
    .replace(/<\s*(location|role|voice|prop)\s*>([\s\S]*?)<\s*\/\s*\1\s*>/gi, (_, _tag, content) => `@${compactRefText(content)}`)
    .replace(/<\s*n\s*>/gi, '\n')
    .replace(/([，,]\s*)\d+(?:\.\d+)?\s*[-–—~到至]\s*\d+(?:\.\d+)?\s*秒\s*[：:]\s*/g, '$1')
    .replace(/(@[^\s，。！？、:：;；,.!?()[\]{}<>@\n]+)\s+\d+(?:\.\d+)?\s*[-–—~到至]\s*\d+(?:\.\d+)?\s*秒\s*[：:]\s*\1/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function getSegmentStoryboards(segment) {
  return Array.isArray(segment?.storyboards) ? segment.storyboards : []
}

function isSegmentScopedCustomReference(refAsset, segment) {
  const refCustomRepairShotId = Number(refAsset?.custom_repair_shot_id || refAsset?.customRepairShotId || 0) || 0
  if (refCustomRepairShotId) return false
  const refSegmentId = Number(refAsset?.segment_id || refAsset?.segmentId || 0) || 0
  if (refSegmentId) return refSegmentId === Number(segment?.id || 0)
  return false
}

async function loadSegmentScopedCustomReferences(segmentIds = []) {
  const ids = [...new Set(segmentIds.map(Number).filter(id => id > 0))]
  if (!ids.length) return
  const rows = await Promise.all(ids.map(async (segmentId) => {
    try {
      return await promptReferenceAPI.list({
        drama_id: dramaId,
        segment_id: segmentId,
      })
    } catch {
      return []
    }
  }))
  const byKey = new Map()
  for (const row of rows.flat()) {
    byKey.set(String(row?.id || `${row?.segment_id || row?.segmentId || 0}:${row?.name || ''}`), row)
  }
  const storyboardScopedRows = promptScopedCustomRefs.value
    .filter(item => Number(item?.storyboard_id || item?.storyboardId || 0))
  const customRepairScopedRows = promptScopedCustomRefs.value
    .filter(item => Number(item?.custom_repair_shot_id || item?.customRepairShotId || 0))
  promptScopedCustomRefs.value = [
    ...storyboardScopedRows,
    ...customRepairScopedRows,
    ...byKey.values(),
  ]
}

async function loadCustomRepairScopedCustomReferences(customRepairShotIds = []) {
  const ids = [...new Set(customRepairShotIds.map(Number).filter(id => id > 0))]
  const existingRows = promptScopedCustomRefs.value
    .filter(item => !Number(item?.custom_repair_shot_id || item?.customRepairShotId || 0))
  if (!ids.length) {
    promptScopedCustomRefs.value = existingRows
    return
  }
  const rows = await Promise.all(ids.map(async (customRepairShotId) => {
    try {
      return await promptReferenceAPI.list({
        drama_id: dramaId,
        custom_repair_shot_id: customRepairShotId,
      })
    } catch {
      return []
    }
  }))
  const byKey = new Map()
  for (const row of rows.flat()) {
    byKey.set(String(row?.id || `${row?.custom_repair_shot_id || row?.customRepairShotId || 0}:${row?.name || ''}`), row)
  }
  promptScopedCustomRefs.value = [
    ...existingRows,
    ...byKey.values(),
  ]
}

function buildSegmentReferencePool(segment) {
  const pool = []
  const seen = new Set()
  const pushAsset = (asset) => {
    const refName = compactRefText(asset?.refName || asset?.name || '')
    if (!refName || seen.has(refName)) return
    seen.add(refName)
    pool.push({
      kind: asset.kind || 'custom_reference',
      entityId: Number(asset.entityId || asset.id || 0),
      refName,
      label: asset.label || refName,
      imageUrl: asset.imageUrl || '',
      versionLabel: asset.versionLabel || '当前图',
    })
  }

  for (const shot of getSegmentStoryboards(segment)) {
    for (const asset of buildStoryboardReferencePool(shot)) pushAsset(asset)
  }
  for (const refAsset of promptScopedCustomRefs.value.filter(item => isSegmentScopedCustomReference(item, segment))) {
    pushAsset({
      kind: promptReferenceKind(refAsset),
      entityId: Number(refAsset?.id || 0),
      refName: refAsset?.name || '',
      label: refAsset?.name || '',
      imageUrl: getCustomRefImage(refAsset),
      versionLabel: getCustomRefImageGenId(refAsset) ? `版本 #${getCustomRefImageGenId(refAsset)}` : '当前图',
    })
  }
  return pool
}

function escapePromptHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function mergePromptReferencePools(...pools) {
  const merged = []
  const seen = new Set()
  for (const pool of pools) {
    for (const asset of pool || []) {
      const key = `${asset.kind}:${asset.entityId}:${asset.refName}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(asset)
    }
  }
  return merged
}

function imageReadyReferencePool(pool = []) {
  return (pool || []).filter(asset => compactRefText(asset?.imageUrl || asset?.image_url || asset?.localPath || asset?.url || ''))
}

function buildSegmentPromptReferenceModel(segment, prompt, maxReferenceImages = 6, reservedImageCount = 0) {
  const contextPool = buildSegmentReferencePool(segment)
  return buildPromptReferenceModel({
    prompt,
    recognitionPool: mergePromptReferencePools(buildCustomRepairReferencePool(), contextPool),
    contextPool,
    maxReferenceImages,
    reservedImageCount,
  })
}

async function validateVideoPromptReferences(target, prompt, extra = {}) {
  return await promptReferenceAPI.validate({
    ...buildVideoCompileRequest(target, extra),
    prompt,
  })
}

function buildSegmentPromptReferenceState(segment, prompt) {
  return buildSegmentPromptReferenceModel(segment, prompt, imageReferenceLimit.value).state
}

function renderSegmentPromptReferencePreview(segment, prompt) {
  return buildSegmentPromptReferenceModel(segment, prompt, imageReferenceLimit.value).highlightedPrompt
}

function stripSegmentAutoReferenceBlock(prompt) {
  const lines = String(prompt || '').split('\n')
  let index = 0
  while (index < lines.length && /^(场景|角色|道具|参考)：/.test(lines[index].trim())) {
    index += 1
  }
  while (index < lines.length && !lines[index].trim()) index += 1
  return lines.slice(index).join('\n').trim()
}

function refreshSegmentVideoPromptAssetLinks(segment, currentPrompt) {
  const pool = buildSegmentReferencePool(segment)
  const imagePool = imageReadyReferencePool(pool)
  return refreshSharedPromptAssetLinks(
    currentPrompt,
    imagePool,
    bodyPrompt => replaceSharedLooseReferenceTokens(
      looksLikeLegacySegmentVideoPrompt(bodyPrompt)
        ? normalizeLegacySegmentVideoPrompt(bodyPrompt)
        : bodyPrompt,
      imagePool,
    ),
  )
}

function normalizeSegmentVideoPromptReferences(segment, prompt) {
  if (!segment) return String(prompt || '').trim()
  return replaceSharedLooseReferenceTokens(
    String(prompt || '').trim(),
    buildSegmentReferencePool(segment),
    { prefixBareReferences: false },
  ).trim()
}

function findSegmentById(segmentId) {
  const id = Number(segmentId || 0)
  return segments.value.find(item => Number(item.id) === id) || null
}

function savedSegmentVideoPrompt(segment) {
  return String(segment?.video_prompt || segment?.videoPrompt || '').trim()
}

function setSegmentPromptStatus(segmentId, status, message = '') {
  const id = Number(segmentId || 0)
  if (!id) return
  segmentPromptStatusById.value = {
    ...segmentPromptStatusById.value,
    [id]: {
      status,
      message,
      updatedAt: new Date().toISOString(),
    },
  }
}

function segmentPromptEditorStatusForSegment(segmentId) {
  const id = Number(segmentId || 0)
  const editor = segmentPromptEditor.value
  if (!id || Number(editor.segmentId || 0) !== id) return null
  if (editor.compileStatus === 'pending') {
    return {
      status: 'pending',
      message: editor.compilePendingLabel || '正在生成视频 Prompt...',
    }
  }
  if (editor.compileStatus === 'failed') {
    return {
      status: 'failed',
      message: editor.compileError || '视频 Prompt 生成失败',
    }
  }
  if (editor.saving) {
    return { status: 'pending', message: '正在保存视频 Prompt...' }
  }
  if (editor.compileStatus === 'completed') {
    return { status: 'completed', message: '视频 Prompt 已生成' }
  }
  return null
}

function segmentPromptStatus(segment) {
  const id = Number(segment?.id || 0)
  const editorStatus = segmentPromptEditorStatusForSegment(id)
  if (editorStatus) return editorStatus
  const cached = segmentPromptStatusById.value[id]
  if (cached?.status === 'pending' || cached?.status === 'failed') return cached
  if (savedSegmentVideoPrompt(segment)) {
    return { status: 'completed', message: '视频 Prompt 已保存' }
  }
  if (cached?.status === 'completed') return cached
  return { status: 'idle', message: '未生成视频 Prompt' }
}

function isPendingSegmentPrompt(segmentId) {
  return segmentPromptStatus(findSegmentById(segmentId) || { id: segmentId }).status === 'pending'
}

function segmentPromptStatusLabel(segment) {
  const status = segmentPromptStatus(segment)
  if (status.status === 'pending') return status.message || 'Prompt 生成中'
  if (status.status === 'failed') return 'Prompt 失败'
  if (status.status === 'completed') return 'Prompt 已保存'
  return '未生成 Prompt'
}

function segmentPromptStatusTitle(segment) {
  return segmentPromptStatus(segment).message || segmentPromptStatusLabel(segment)
}

function segmentPromptStatusDotClass(segment) {
  const status = segmentPromptStatus(segment).status
  if (status === 'pending') return 'pending'
  if (status === 'failed') return 'failed'
  if (status === 'completed') return 'ok'
  return ''
}

function segmentStoryContext(segment) {
  return String(segment?.story_context || segment?.storyContext || '').trim()
}

function segmentStoryContextPlaceholder(segment) {
  if (segmentStoryContext(segment)) return ''
  if (segmentArrangementPending.value) return '片段结构保存中，请稍后。'
  return '待生成：生成片段 Prompt 或片段视频前会自动补齐；也可以手动补写。'
}

function displayableSegmentVideoPrompt(segment) {
  const prompt = savedSegmentVideoPrompt(segment)
  const body = looksLikeLegacySegmentVideoPrompt(prompt) ? normalizeLegacySegmentVideoPrompt(prompt) : prompt
  return normalizeSegmentVideoPromptReferences(segment, body)
}

function patchLocalSegment(segmentId, patch) {
  const index = segments.value.findIndex(item => Number(item.id) === Number(segmentId))
  if (index >= 0) segments.value[index] = { ...segments.value[index], ...patch }
}

async function persistSegmentVideoPrompt(segmentId, prompt) {
  const current = findSegmentById(segmentId)
  const cleanPrompt = normalizeSegmentVideoPromptReferences(current, prompt)
  if (!segmentId || !cleanPrompt) return
  if (savedSegmentVideoPrompt(current) === cleanPrompt) {
    setSegmentPromptStatus(segmentId, 'completed', '视频 Prompt 已保存')
    return
  }
  const updated = await segmentAPI.update(segmentId, {
    video_prompt: cleanPrompt,
    preserve_video_outputs: true,
  })
  patchLocalSegment(segmentId, {
    ...updated,
    video_prompt: cleanPrompt,
    videoPrompt: cleanPrompt,
  })
  setSegmentPromptStatus(segmentId, 'completed', '视频 Prompt 已保存')
}

function segmentVideoReservedReferenceCount(segment) {
  return includeStoryboardReference.value && hasSegmentStoryboardImage(segment) ? 1 : 0
}

const segmentPromptTarget = computed(() => findSegmentById(segmentPromptEditor.value.segmentId))

const segmentPromptReferenceModel = computed(() => (
  segmentPromptTarget.value
    ? applyBackendPromptReferenceValidation(
        buildSegmentPromptReferenceModel(
          segmentPromptTarget.value,
          segmentPromptEditor.value.prompt,
          segmentVideoMaxReferenceImages.value,
          segmentVideoReservedReferenceCount(segmentPromptTarget.value),
        ),
        segmentPromptBackendReferenceModel.value,
      )
    : null
))

const segmentPromptReferenceState = computed(() => (
  segmentPromptReferenceModel.value
    ? segmentPromptReferenceModel.value.state
    : { matchedAssets: [], matched: [], unknown: [], ambiguous: [], pool: [] }
))

const segmentPromptReferenceCards = computed(() => {
  return segmentPromptReferenceModel.value?.cards || []
})

const segmentPromptReferencePreview = computed(() => (
  segmentPromptReferenceModel.value?.highlightedPrompt || ''
))

const segmentPromptReferenceIssue = computed(() => segmentPromptReferenceModel.value?.validationMessage || '')

function clearSegmentPromptReferenceValidation() {
  segmentPromptBackendReferenceModel.value = null
  segmentPromptReferenceValidationSeq += 1
  if (segmentPromptReferenceValidationTimer) {
    clearTimeout(segmentPromptReferenceValidationTimer)
    segmentPromptReferenceValidationTimer = null
  }
}

function scheduleSegmentPromptReferenceValidation() {
  if (segmentPromptReferenceValidationTimer) clearTimeout(segmentPromptReferenceValidationTimer)
  const segment = segmentPromptTarget.value
  const prompt = String(segmentPromptEditor.value.prompt || '').trim()
  if (!segmentPromptEditor.value.open || !segment?.id || !prompt) {
    segmentPromptBackendReferenceModel.value = null
    return
  }
  const seq = ++segmentPromptReferenceValidationSeq
  segmentPromptReferenceValidationTimer = setTimeout(async () => {
    try {
      const result = await validateVideoPromptReferences(
        { type: 'segment', id: segment.id },
        prompt,
        { duration: clampSegmentVideoDuration(segment.duration, 10), textConfigId: activeSegmentTextConfigId.value },
      )
      if (seq === segmentPromptReferenceValidationSeq) segmentPromptBackendReferenceModel.value = result
    } catch (error) {
      if (seq === segmentPromptReferenceValidationSeq) {
        segmentPromptBackendReferenceModel.value = { error: error.message || '引用校验失败，请重试' }
      }
    }
  }, 350)
}

watch(
  () => [segmentPromptEditor.value.open, segmentPromptEditor.value.segmentId, segmentPromptEditor.value.prompt],
  scheduleSegmentPromptReferenceValidation,
)

watch(
  () => [
    segmentPromptEditor.value.segmentId,
    segmentPromptEditor.value.compileStatus,
    segmentPromptEditor.value.compilePendingLabel,
    segmentPromptEditor.value.compileError,
    segmentPromptEditor.value.saving,
  ],
  () => {
    const segmentId = Number(segmentPromptEditor.value.segmentId || 0)
    if (!segmentId) return
    if (segmentPromptEditor.value.saving) {
      setSegmentPromptStatus(segmentId, 'pending', '正在保存视频 Prompt...')
      return
    }
    if (segmentPromptEditor.value.compileStatus === 'pending') {
      setSegmentPromptStatus(segmentId, 'pending', segmentPromptEditor.value.compilePendingLabel || '正在生成视频 Prompt...')
      return
    }
    if (segmentPromptEditor.value.compileStatus === 'failed') {
      setSegmentPromptStatus(segmentId, 'failed', segmentPromptEditor.value.compileError || '视频 Prompt 生成失败')
      return
    }
    if (segmentPromptEditor.value.compileStatus === 'completed') {
      setSegmentPromptStatus(segmentId, 'completed', '视频 Prompt 已生成')
    }
  },
)

function segmentDisplayTitle(segment) {
  const number = String(segment?.segment_number || segment?.segmentNumber || 0).padStart(2, '0')
  return segment?.title || `片段 #${number}`
}

async function ensureSegmentStoryContextForProduction(segment, actionLabel = '生成片段视频 Prompt') {
  if (segmentStoryContext(segment)) return true
  if (!segment?.id || isSegmentDraft(segment)) return false
  toast.info(`正在补齐这个片段的剧情说明，然后继续${actionLabel}。`)
  try {
    const updated = await segmentAPI.ensureStoryContext(segment.id, {
      text_config_id: activeSegmentTextConfigId.value || undefined,
    })
    patchLocalSegment(segment.id, updated)
    await loadSegmentArrangementState()
    return true
  } catch (error) {
    toast.error(error.message || `片段剧情说明生成失败，暂时无法${actionLabel}`)
    return false
  }
}

async function openSegmentPromptEditor(segment) {
  if (!segment?.id || isSegmentDraft(segment)) return
  if (!await ensureStoryboardLockedForProduction('编辑片段视频 Prompt')) return
  const prompt = displayableSegmentVideoPrompt(segment)
  segmentPromptEditor.value = {
    ...createVideoPromptEditorState({
      prompt,
      originalPrompt: prompt,
      lastCompiledPrompt: prompt,
    }),
    open: true,
    segmentId: segment.id,
    title: `${segmentDisplayTitle(segment)} 视频 Prompt`,
    saving: false,
    submitting: false,
  }
  clearSegmentPromptReferenceValidation()
  if (prompt) {
    void persistSegmentVideoPrompt(segment.id, prompt).catch(() => {})
    return
  }
  const request = buildVideoCompileRequest(
    { type: 'segment', id: segment.id },
    {
      duration: clampSegmentVideoDuration(segment.duration, 10),
      mode: 'from_scratch',
      textConfigId: activeSegmentTextConfigId.value,
    },
  )
  void loadEditorVideoCompileLatest(
    segmentPromptEditor.value,
    request,
    () => segmentPromptEditor.value.open && Number(segmentPromptEditor.value.segmentId) === Number(segment.id),
    async (compiledPrompt) => {
      await persistSegmentVideoPrompt(segment.id, compiledPrompt)
      return normalizeSegmentVideoPromptReferences(findSegmentById(segment.id) || segment, compiledPrompt)
    },
  )
}

function resetSegmentPromptEditor() {
  segmentPromptEditor.value.prompt = segmentPromptEditor.value.originalPrompt
}

async function generateSegmentPromptEditorPrompt() {
  const segment = findSegmentById(segmentPromptEditor.value.segmentId)
  if (!segment) return
  if (!segmentStoryContext(segment)) {
    setSegmentPromptStatus(segment.id, 'pending', '正在补齐剧情说明...')
    setCompilePendingPhase(segmentPromptEditor.value, 'story_context')
  }
  if (!await ensureSegmentStoryContextForProduction(segment, '生成片段视频 Prompt')) {
    setSegmentPromptStatus(segment.id, 'failed', '片段剧情说明生成失败')
    setCompileFailed(segmentPromptEditor.value, '片段剧情说明生成失败')
    return
  }
  setSegmentPromptStatus(segment.id, 'pending', '正在生成视频 Prompt...')
  setCompilePendingPhase(segmentPromptEditor.value, 'compile')
  const request = buildVideoCompileRequest(
    { type: 'segment', id: segment.id },
    {
      duration: clampSegmentVideoDuration(segment.duration, 10),
      mode: 'from_scratch',
      textConfigId: activeSegmentTextConfigId.value,
    },
  )
  void generateEditorVideoPrompt(segmentPromptEditor.value, request).then(async (prompt) => {
    if (!prompt) {
      const status = segmentPromptEditor.value.compileStatus
      if (status === 'failed') setSegmentPromptStatus(segment.id, 'failed', segmentPromptEditor.value.compileError || '视频 Prompt 生成失败')
      else if (status !== 'pending') setSegmentPromptStatus(segment.id, savedSegmentVideoPrompt(segment) ? 'completed' : 'idle', savedSegmentVideoPrompt(segment) ? '视频 Prompt 已保存' : '未生成视频 Prompt')
      return
    }
    try {
      await persistSegmentVideoPrompt(segment.id, prompt)
      const savedPrompt = normalizeSegmentVideoPromptReferences(findSegmentById(segment.id) || segment, prompt)
      markEditorPromptSaved(segmentPromptEditor.value, savedPrompt)
      toast.success('片段视频 Prompt 已保存')
    } catch (error) {
      setSegmentPromptStatus(segment.id, 'failed', error.message || '片段视频 Prompt 保存失败')
      toast.error(error.message || '片段视频 Prompt 保存失败')
    }
  })
}

async function optimizeSegmentPromptEditorPrompt() {
  const segment = findSegmentById(segmentPromptEditor.value.segmentId)
  if (!segment) return
  if (!segmentStoryContext(segment)) {
    setSegmentPromptStatus(segment.id, 'pending', '正在补齐剧情说明...')
    setCompilePendingPhase(segmentPromptEditor.value, 'story_context')
  }
  if (!await ensureSegmentStoryContextForProduction(segment, '优化片段视频 Prompt')) {
    setSegmentPromptStatus(segment.id, 'failed', '片段剧情说明生成失败')
    setCompileFailed(segmentPromptEditor.value, '片段剧情说明生成失败')
    return
  }
  setSegmentPromptStatus(segment.id, 'pending', '正在优化视频 Prompt...')
  setCompilePendingPhase(segmentPromptEditor.value, 'compile')
  const request = buildVideoCompileRequest(
    { type: 'segment', id: segment.id },
    {
      duration: clampSegmentVideoDuration(segment.duration, 10),
      mode: 'optimize',
      currentPrompt: segmentPromptEditor.value.prompt,
      textConfigId: activeSegmentTextConfigId.value,
    },
  )
  void generateEditorVideoPrompt(segmentPromptEditor.value, request, { skipOverwriteConfirm: true }).then(async (prompt) => {
    if (!prompt) {
      const status = segmentPromptEditor.value.compileStatus
      if (status === 'failed') setSegmentPromptStatus(segment.id, 'failed', segmentPromptEditor.value.compileError || '视频 Prompt 生成失败')
      else if (status !== 'pending') setSegmentPromptStatus(segment.id, savedSegmentVideoPrompt(segment) ? 'completed' : 'idle', savedSegmentVideoPrompt(segment) ? '视频 Prompt 已保存' : '未生成视频 Prompt')
      return
    }
    try {
      await persistSegmentVideoPrompt(segment.id, prompt)
      const savedPrompt = normalizeSegmentVideoPromptReferences(findSegmentById(segment.id) || segment, prompt)
      markEditorPromptSaved(segmentPromptEditor.value, savedPrompt)
      toast.success('片段视频 Prompt 已优化并保存')
    } catch (error) {
      setSegmentPromptStatus(segment.id, 'failed', error.message || '片段视频 Prompt 保存失败')
      toast.error(error.message || '片段视频 Prompt 保存失败')
    }
  })
}

function refreshSegmentPromptAssetLinks() {
  const segment = findSegmentById(segmentPromptEditor.value.segmentId)
  if (!segment) return
  segmentPromptEditor.value.prompt = displayableSegmentVideoPrompt(segment) || segmentPromptEditor.value.originalPrompt
}

async function saveSegmentPromptEditor() {
  const prompt = String(segmentPromptEditor.value.prompt || '').trim()
  if (!prompt) {
    toast.warning('请先生成或填写片段视频 Prompt')
    return false
  }
  const segment = findSegmentById(segmentPromptEditor.value.segmentId)
  if (!segment) return false
  segmentPromptEditor.value.saving = true
  try {
    await persistSegmentVideoPrompt(segment.id, prompt)
    const savedPrompt = normalizeSegmentVideoPromptReferences(
      findSegmentById(segment.id) || segment,
      prompt,
    )
    segmentPromptEditor.value.prompt = savedPrompt
    segmentPromptEditor.value.originalPrompt = savedPrompt
    segmentPromptEditor.value.lastCompiledPrompt = savedPrompt
    toast.success('片段视频 Prompt 已保存')
    return true
  } catch (error) {
    toast.error(error.message || '片段视频 Prompt 保存失败')
    return false
  } finally {
    segmentPromptEditor.value.saving = false
  }
}

function cancelSegmentPromptCompile() {
  const segment = findSegmentById(segmentPromptEditor.value.segmentId)
  if (!segment) return
  const request = buildVideoCompileRequest(
    { type: 'segment', id: segment.id },
    {
      duration: clampSegmentVideoDuration(segment.duration, 10),
      mode: 'from_scratch',
      textConfigId: activeSegmentTextConfigId.value,
    },
  )
  setSegmentPromptStatus(segment.id, savedSegmentVideoPrompt(segment) ? 'completed' : 'idle', savedSegmentVideoPrompt(segment) ? '视频 Prompt 已保存' : '未生成视频 Prompt')
  void cancelEditorVideoCompile(segmentPromptEditor.value, request)
}

async function closeSegmentPromptEditor() {
  if (segmentPromptEditor.value.prompt !== segmentPromptEditor.value.originalPrompt) {
    const saved = await saveSegmentPromptEditor()
    if (!saved) return
  }
  segmentPromptEditor.value.open = false
  clearSegmentPromptReferenceValidation()
}

async function submitSegmentPromptEditor() {
  const promptOverride = String(segmentPromptEditor.value.prompt || '').trim()
  if (!promptOverride) {
    toast.warning('请先生成或填写片段视频 Prompt')
    return
  }
  const segment = findSegmentById(segmentPromptEditor.value.segmentId)
  if (segment && isPendingSegmentVideo(segment.id)) {
    toast.info(pendingVideoDisabledReasonForTask(segmentVideoHistory(segment.id)[0], '片段视频'))
    return
  }
  segmentPromptEditor.value.submitting = true
  if (segment) {
    try {
      await persistSegmentVideoPrompt(segment.id, promptOverride)
    } catch (error) {
      toast.error(error.message || '片段视频 Prompt 保存失败')
      segmentPromptEditor.value.submitting = false
      return
    }
  }
  segmentPromptEditor.value.open = false
  try {
    if (segment) await genSegmentVideo(segment, { confirm: true, promptOverride })
  } finally {
    segmentPromptEditor.value.submitting = false
  }
}

async function genSegmentVideo(segment, options = { confirm: true }) {
  if (isHistoricalGovernanceView.value || !segment?.id || isSegmentDraft(segment) || isPendingSegmentVideo(segment.id)) return
  if (!await ensureStoryboardLockedForProduction('生成片段视频')) return
  const prompt = String(options.promptOverride || '').trim()
  if (!prompt) {
    await openSegmentPromptEditor(segment)
    toast.info('请先确认片段视频 Prompt，再提交生成。')
    return
  }
  if (!await ensureSegmentStoryContextForProduction(segment, '生成片段视频')) return
  let backendReferenceResult = null
  try {
    backendReferenceResult = await validateVideoPromptReferences(
      { type: 'segment', id: segment.id },
      prompt,
      { duration: clampSegmentVideoDuration(segment.duration, 10), textConfigId: activeSegmentTextConfigId.value },
    )
  } catch (error) {
    toast.error(error.message || '引用校验失败，请重试')
    return
  }
  const promptModel = applyBackendPromptReferenceValidation(
    buildSegmentPromptReferenceModel(
      segment,
      prompt,
      segmentVideoMaxReferenceImages.value,
      segmentVideoReservedReferenceCount(segment),
    ),
    backendReferenceResult,
  )
  if (promptModel.validationMessage) {
    toast.error(promptModel.validationMessage)
    return
  }
  if (options.confirm && !await confirmExternalAiCall('生成片段视频')) return
  pendingSegmentVideoIds.value = [...pendingSegmentVideoIds.value, Number(segment.id)]
  try {
    const videoOptions = {
      target: { type: 'segment', id: segment.id },
      prompt,
      duration: clampSegmentVideoDuration(segment.duration, 10),
      aspectRatio: segmentVideoAspectRatio.value,
      resolution: segmentVideoResolution.value,
      configId: activeSegmentVideoConfigId.value,
      textConfigId: activeSegmentTextConfigId.value,
    }
    const matchedReferenceUrls = promptModel.sendableImageUrls
    const storyboardImage = includeStoryboardReference.value
      ? compactRefText(segment.storyboard_image_url || segment.storyboardImageUrl || '')
      : ''
    const allImageRefs = [...matchedReferenceUrls, storyboardImage]
      .filter((item, index, list) => !!item && list.indexOf(item) === index)
      .slice(0, segmentVideoMaxReferenceImages.value)
    if (allImageRefs.length) {
      Object.assign(videoOptions, {
        referenceMode: segmentVideoProtocol.value === 'volcengine'
          ? 'all_in_one'
          : (allImageRefs.length === 1 ? 'single' : 'multiple'),
        referenceImageUrls: allImageRefs,
        imageUrl: allImageRefs[0],
      })
    }
    const storyboardSnapshot = storyboardImage
      ? [{
          sourceType: 'segment_storyboard',
          kind: 'segment_storyboard',
          refName: `${segmentDisplayTitle(segment)} 片段故事板`,
          entityId: Number(segment.id),
          imageUrl: storyboardImage,
          versionLabel: getSelectedSegmentImageGenId(segment) ? `版本 #${getSelectedSegmentImageGenId(segment)}` : '当前故事板',
          imageGenId: getSelectedSegmentImageGenId(segment) || null,
        }]
      : []
    Object.assign(videoOptions, {
      referenceSnapshot: buildPromptReferenceSnapshot(promptModel, storyboardSnapshot),
    })
    const generation = await submitVideoGeneration(videoOptions)
    const generationId = Number(generation?.id || 0) || 0
    toast.success(generationId ? `已创建片段视频任务 #${generationId}` : '片段视频已提交生成')
    await refreshWorkbenchData()
    if (generationId) {
      pollSegmentVideoGeneration(generationId, segment.id)
    } else {
      pendingSegmentVideoIds.value = pendingSegmentVideoIds.value.filter(id => id !== Number(segment.id))
    }
  } catch (error) {
    toast.error(error.message || '片段视频生成失败')
    pendingSegmentVideoIds.value = pendingSegmentVideoIds.value.filter(id => id !== Number(segment.id))
  }
}

function pollSegmentVideoGeneration(generationId, segmentId) {
  const id = Number(generationId || 0)
  const targetId = Number(segmentId || 0)
  if (!id || !targetId) {
    pendingSegmentVideoIds.value = pendingSegmentVideoIds.value.filter(item => item !== targetId)
    return
  }
  startPagePolling(createVideoGenerationPollCheck({
    generationId: id,
    loadGeneration: currentId => videoAPI.get(currentId),
    refreshHistory: loadSegmentVideoHistory,
    isPollingActive: isPagePollingActive,
    failureFallback: '片段视频生成失败',
    onCompleted: async () => {
      pendingSegmentVideoIds.value = pendingSegmentVideoIds.value.filter(item => item !== targetId)
      toast.success('片段视频生成完成')
    },
    onFailed: async (message) => {
      pendingSegmentVideoIds.value = pendingSegmentVideoIds.value.filter(item => item !== targetId)
      toast.error(message)
    },
  }), { attempts: 120, delay: 4000 })
}

async function batchSegmentVideos() {
  if (isHistoricalGovernanceView.value || !segments.value.length) return
  if (!await ensureStoryboardLockedForProduction('批量生成片段视频')) return
  if (!segmentsHaveReadyArrangement(segments.value)) {
    toast.warning(batchSegmentVideosDisabledReason.value)
    return
  }
  if (!await confirmExternalAiCall('批量生成片段视频', `将提交 ${segments.value.length} 个片段视频任务。`)) return
  for (const segment of segments.value.filter(item => !isSegmentDraft(item))) {
    await genSegmentVideo(segment, { confirm: false })
  }
}

function isShotRepairMarked(sb) {
  return !!(sb?.marked_for_repair ?? sb?.markedForRepair)
}

function getShotRepairMode(sb) {
  const mode = String(sb?.repair_reference_mode || sb?.repairReferenceMode || sb?.reference_mode || sb?.referenceMode || '').trim()
  return mode === 'first_last' ? 'first_last' : 'all_in_one'
}

function getShotRepairFrameUrl(sb, field) {
  if (isCustomRepairShotItem(sb)) {
    if (field === 'last') return normalizeAssetImagePath(sb?.last_frame_url || sb?.lastFrameUrl || '')
    return normalizeAssetImagePath(sb?.first_frame_url || sb?.firstFrameUrl || '')
  }
  if (field === 'last') return normalizeAssetImagePath(sb?.repair_last_frame_url || sb?.repairLastFrameUrl || '')
  return normalizeAssetImagePath(sb?.repair_first_frame_url || sb?.repairFirstFrameUrl || '')
}

function repairItemKey(item) {
  return isCustomRepairShotItem(item) ? `custom:${item?.id}` : `storyboard:${item?.id}`
}

function isShotRepairFrameUploading(itemOrId, field) {
  const key = typeof itemOrId === 'object' ? repairItemKey(itemOrId) : `storyboard:${itemOrId}`
  return shotRepairFrameUploadingKey.value === `${key}:${field}`
}

function isCustomRepairShotItem(item) {
  return !!(item?.customRepairShot || item?.is_custom_repair_shot || item?.repair_kind === 'custom')
}

function decorateCustomRepairShot(item) {
  return { ...item, customRepairShot: true, repair_kind: 'custom' }
}

function repairDisplayTitle(item, index = -1) {
  if (isCustomRepairShotItem(item)) return String(item?.title || '').trim() || '自定义镜头'
  return String(item?.repair_display_title || item?.repairDisplayTitle || '').trim() || storyboardContextTitle(item, index)
}

function repairTitleColor(item) {
  const color = String(
    isCustomRepairShotItem(item)
      ? (item?.title_color || item?.titleColor || '')
      : (item?.repair_title_color || item?.repairTitleColor || ''),
  ).trim()
  return /^#[0-9a-f]{6}$/i.test(color) ? color : '#2563eb'
}

function repairItemDescription(item) {
  return String(item?.description || '').trim() || (isCustomRepairShotItem(item) ? '描述这个自定义镜头的画面、动作和用途' : '暂无描述')
}

function repairItemMeta(item) {
  if (isCustomRepairShotItem(item)) return `自定义镜头 · ${finalShotDurationValue(item)}s`
  return `${item?.shot_type || item?.shotType || '未设景别'} · ${item?.duration || 10}s`
}

function finalShotDurationKey(item) {
  return durationKey(isCustomRepairShotItem(item) ? 'custom_repair_shot' : 'storyboard', item?.id)
}

function storyboardVideoDuration(item) {
  return item?.video_duration ?? item?.videoDuration ?? item?.duration
}

function finalShotProductionDuration(item) {
  return isCustomRepairShotItem(item) ? item?.duration : storyboardVideoDuration(item)
}

function finalShotDurationValue(item) {
  return durationValue(finalShotDurationKey(item), finalShotProductionDuration(item), 5)
}

function setFinalShotDurationDraft(item, rawValue) {
  if (!item?.id) return
  setDurationDraft(finalShotDurationKey(item), rawValue, 5)
}

function isFinalShotDurationDisabled(item) {
  return isHistoricalGovernanceView.value
    || !currentStoryboardVersionLocked.value
    || isDurationSaving(finalShotDurationKey(item))
}

async function updateFinalShotDuration(item, rawValue) {
  if (!item?.id || isFinalShotDurationDisabled(item)) return
  if (!await ensureStoryboardLockedForProduction('编辑单镜头时长')) return
  const key = finalShotDurationKey(item)
  const previous = clampShotVideoDuration(finalShotProductionDuration(item), 5)
  const next = setDurationDraft(key, rawValue, 5)
  if (next === previous) {
    clearDurationDraft(key)
    return
  }
  if (isCustomRepairShotItem(item)) {
    item.duration = next
  } else {
    item.video_duration = next
    item.videoDuration = next
  }
  setDurationSaving(key, true)
  try {
    if (isCustomRepairShotItem(item)) {
      const updated = await customRepairShotAPI.update(item.id, { duration: next })
      patchLocalCustomRepairShot(item.id, { ...updated, duration: next })
    } else {
      await storyboardAPI.update(item.id, { video_duration: next })
      patchLocalStoryboard(item.id, { video_duration: next, videoDuration: next })
    }
    clearDurationDraft(key)
    toast.success('单镜头时长已保存')
  } catch (error) {
    if (isCustomRepairShotItem(item)) {
      item.duration = previous
      patchLocalCustomRepairShot(item.id, { duration: previous })
    } else {
      item.video_duration = previous
      item.videoDuration = previous
      patchLocalStoryboard(item.id, { video_duration: previous, videoDuration: previous })
    }
    clearDurationDraft(key)
    toast.error(error.message || '单镜头时长保存失败')
  } finally {
    setDurationSaving(key, false)
  }
}

function repairItemNumber(item, index = -1) {
  if (isCustomRepairShotItem(item)) return '自定义'
  return `#${storyboardDisplayNumber(item, index)}`
}

function getVideoTaskTargetType(task) {
  return String(task?.target_type || task?.targetType || 'storyboard_legacy').trim()
}

function getSelectedRepairVideoGenId(item) {
  if (isCustomRepairShotItem(item)) {
    return Number(item?.selected_video_gen_id || item?.selectedVideoGenId || 0)
  }
  return getSelectedVideoGenId(item)
}

function repairVideoHistory(item) {
  if (isCustomRepairShotItem(item)) {
    return customRepairVideoHistoryById.value[Number(item?.id || 0)] || []
  }
  return videoTaskHistory(item?.id)
}

function finalShotVideoHistory(item) {
  return repairVideoHistory(item)
}

function finalShotPendingVideoLabel(item) {
  return pendingVideoLabelForTask(finalShotVideoHistory(item)[0], '视频生成中')
}

function finalShotPendingVideoShortLabel(item) {
  return pendingVideoShortLabelForTask(finalShotVideoHistory(item)[0])
}

function selectedFinalShotVideoTask(item) {
  const history = finalShotVideoHistory(item)
  const selectedId = getSelectedRepairVideoGenId(item)
  if (selectedId) {
    const selected = history.find(task => getVideoTaskId(task) === selectedId)
    if (selected) return selected
  }
  return history.find(task => isGenerationCompleted(getVideoTaskStatus(task)) && getVideoTaskUrl(task)) || history[0] || null
}

function finalShotPreviewAspectRatio(item) {
  return videoTaskAspectRatio(selectedFinalShotVideoTask(item), finalShotPreviewKey(item))
}

function finalShotPreviewKey(item) {
  return mediaPreviewKey(isCustomRepairShotItem(item) ? 'custom-shot-video' : 'shot-video', item?.id, getFinalShotVideoUrl(item) || getFinalShotCoverImage(item))
}

function isCurrentRepairVideoHistoryTask(task, item) {
  const selectedId = getSelectedRepairVideoGenId(item)
  return !!selectedId && getVideoTaskId(task) === selectedId
}

function canUseRepairVideoHistoryTask(task, item) {
  return isGenerationCompleted(getVideoTaskStatus(task))
    && hasVideoTaskLocalFile(task)
    && !isCurrentRepairVideoHistoryTask(task, item)
}

function isCurrentFinalShotVideoHistoryTask(task, item) {
  return isCurrentRepairVideoHistoryTask(task, item)
}

function canUseFinalShotVideoHistoryTask(task, item) {
  return canUseRepairVideoHistoryTask(task, item)
}

async function selectFinalShotVideoHistory(task, item) {
  if (isCustomRepairShotItem(item)) {
    await selectRepairVideoHistory(task, item)
    return
  }
  await selectVideoHistory(task, item.id)
}

async function selectRepairVideoHistory(task, item) {
  if (isHistoricalGovernanceView.value) return
  if (!await ensureStoryboardLockedForProduction('切换视频版本')) return
  const id = getVideoTaskId(task)
  if (!id) return
  try {
    await videoAPI.select(id)
    toast.success('已切换视频版本')
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error.message || '切换视频版本失败')
  }
}

function isPendingRepairVideo(item) {
  if (isCustomRepairShotItem(item)) {
    const id = Number(item?.id || 0)
    if (pendingCustomRepairVideoIds.value.includes(id)) return true
    const latest = repairVideoHistory(item)[0]
    return isGenerationPending(getVideoTaskStatus(latest))
  }
  return isPendingVideo(item?.id)
}

function isPendingFinalShotVideo(item) {
  return isPendingRepairVideo(item)
}

function getFinalShotVideoUrl(item) {
  if (isCustomRepairShotItem(item)) {
    const currentPath = normalizeAssetImagePath(item?.video_url || item?.videoUrl || '')
    const selectedId = getSelectedRepairVideoGenId(item)
    const selectedTask = selectedId
      ? repairVideoHistory(item).find(task => getVideoTaskId(task) === selectedId) || null
      : null
    const latestCompleted = repairVideoHistory(item)
      .find(task => isGenerationCompleted(getVideoTaskStatus(task)) && getVideoTaskUrl(task)) || null
    return normalizeAssetImagePath(resolveTerminalMediaPath({
      currentPath,
      selectedGenerationId: selectedId,
      selectedPath: getVideoTaskUrl(selectedTask),
      latestCompletedPath: getVideoTaskUrl(latestCompleted),
    }))
  }
  return normalizeAssetImagePath(getVideoUrl(item))
}

function hasFinalShotVideo(item) {
  return !!getFinalShotVideoUrl(item)
}

function getFinalShotCoverImage(item) {
  if (isCustomRepairShotItem(item)) return getShotRepairFrameUrl(item, 'first') || getShotRepairFrameUrl(item, 'last')
  return getStoryboardImage(item)
}

function hasFinalShotCoverImage(item) {
  return !!getFinalShotCoverImage(item)
}

function finalShotImageViewerTitle(item, index = -1) {
  return isCustomRepairShotItem(item)
    ? `${repairDisplayTitle(item, index)} 首尾帧`
    : storyboardImageViewerTitle(item, index)
}

function finalShotVideoFailMessage(item) {
  if (isCustomRepairShotItem(item)) {
    const latest = repairVideoHistory(item)[0]
    return taskFailureReason(latest)
  }
  return videoFailMessage(item?.id)
}

function openFinalShotPromptEditor(item) {
  if (isCustomRepairShotItem(item)) return openShotRepairPromptEditor(item)
  return openPromptEditor('video', item)
}

function finalShotVideoDisabledReason(item) {
  if (mediaProductionBlocked.value) return mediaProductionBlockedReason.value
  if (!currentStoryboardVersionLocked.value) return storyboardLockDisabledReason.value
  if (isPendingFinalShotVideo(item)) return pendingVideoDisabledReasonForTask(finalShotVideoHistory(item)[0], '单镜头视频')
  if (!lockedVideoConfigId.value) return '当前集缺少视频模型配置，请先在项目或设置里补齐。'
  return ''
}

function finalShotPromptEditDisabledReason() {
  if (mediaProductionBlocked.value) return mediaProductionBlockedReason.value
  if (!currentStoryboardVersionLocked.value) return storyboardLockDisabledReason.value
  return ''
}

function findStoryboardById(storyboardId) {
  const id = Number(storyboardId || 0)
  return sbs.value.find(item => Number(item.id) === id) || null
}

function findCustomRepairShotById(id) {
  const targetId = Number(id || 0)
  const row = customRepairShots.value.find(item => Number(item.id) === targetId) || null
  return row ? decorateCustomRepairShot(row) : null
}

function findSegmentForStoryboard(storyboardId) {
  const id = Number(storyboardId || 0)
  if (!id) return null
  return segments.value.find(segment => getSegmentStoryboards(segment).some(shot => Number(shot?.id || 0) === id)) || null
}

function buildCustomRepairReferencePool() {
  const pool = []
  const seen = new Set()
  const push = (kind, entityId, refName, imageUrl, versionLabel = '当前图') => {
    const name = compactRefText(refName)
    if (!name || seen.has(`${kind}:${name}`)) return
    seen.add(`${kind}:${name}`)
    pool.push({ kind, entityId: Number(entityId || 0), refName: name, label: name, imageUrl: normalizeAssetImagePath(imageUrl), versionLabel })
  }
  for (const char of projectChars.value.length ? projectChars.value : chars.value) {
    push('character', char.id, char.name, getAssetImage('character', char), getSelectedImageGenId(char) ? `版本 #${getSelectedImageGenId(char)}` : '当前图')
  }
  for (const scene of projectScenes.value.length ? projectScenes.value : scenes.value) {
    push('scene', scene.id, sceneReferenceName(scene), getAssetImage('scene', scene), getSelectedImageGenId(scene) ? `版本 #${getSelectedImageGenId(scene)}` : '当前图')
  }
  for (const prop of projectProps.value.length ? projectProps.value : propsList.value) {
    push('prop', prop.id, prop.name, getAssetImage('prop', prop), getSelectedImageGenId(prop) ? `版本 #${getSelectedImageGenId(prop)}` : '当前图')
  }
  const currentCustomRepairShotId = Number(shotRepairPromptEditor.value.customRepairShotId || 0) || 0
  for (const refAsset of [...projectCustomRefs.value, ...customRefs.value, ...promptScopedCustomRefs.value]) {
    const refCustomRepairShotId = Number(refAsset?.custom_repair_shot_id || refAsset?.customRepairShotId || 0) || 0
    const refStoryboardId = Number(refAsset?.storyboard_id || refAsset?.storyboardId || 0) || 0
    const refSegmentId = Number(refAsset?.segment_id || refAsset?.segmentId || 0) || 0
    if (refStoryboardId || refSegmentId) continue
    if (refCustomRepairShotId && refCustomRepairShotId !== currentCustomRepairShotId) continue
    push(promptReferenceKind(refAsset), refAsset.id, refAsset.name, getCustomRefImage(refAsset), getCustomRefImageGenId(refAsset) ? `版本 #${getCustomRefImageGenId(refAsset)}` : '当前图')
  }
  return pool
}

function buildShotRepairReferencePool(sb) {
  if (isCustomRepairShotItem(sb)) return buildCustomRepairReferencePool()
  const segment = findSegmentForStoryboard(sb?.id)
  if (segment) return buildSegmentReferencePool(segment)
  return buildStoryboardReferencePool(sb)
}

function buildShotRepairPromptReferenceModel(sb, prompt) {
  const contextPool = buildShotRepairReferencePool(sb)
  return buildPromptReferenceModel({
    prompt,
    recognitionPool: mergePromptReferencePools(buildCustomRepairReferencePool(), contextPool),
    contextPool,
    maxReferenceImages: shotVideoMaxReferenceImages.value,
  })
}

function buildShotRepairReferenceState(sb, prompt) {
  return buildShotRepairPromptReferenceModel(sb, prompt).state
}

function renderShotRepairPromptReferencePreview(sb, prompt) {
  return buildShotRepairPromptReferenceModel(sb, prompt).highlightedPrompt
}

function refreshShotRepairPromptWithAssetLinks(sb, currentPrompt) {
  const pool = buildShotRepairReferencePool(sb)
  const imagePool = imageReadyReferencePool(pool)
  return refreshSharedPromptAssetLinks(
    currentPrompt,
    imagePool,
    bodyPrompt => replaceSharedLooseReferenceTokens(
      looksLikeLegacySegmentVideoPrompt(bodyPrompt)
        ? normalizeLegacySegmentVideoPrompt(bodyPrompt)
        : bodyPrompt,
      imagePool,
    ),
  )
}

function normalizeShotRepairVideoPromptReferences(item, prompt) {
  if (!item) return String(prompt || '').trim()
  return replaceSharedLooseReferenceTokens(
    String(prompt || '').trim(),
    buildShotRepairReferencePool(item),
    { prefixBareReferences: false },
  ).trim()
}

const shotRepairPromptTarget = computed(() => (
  shotRepairPromptEditor.value.customRepairShotId
    ? findCustomRepairShotById(shotRepairPromptEditor.value.customRepairShotId)
    : findStoryboardById(shotRepairPromptEditor.value.storyboardId)
))

const shotRepairPromptReferenceModel = computed(() => (
  shotRepairPromptTarget.value
    ? applyBackendPromptReferenceValidation(
        buildShotRepairPromptReferenceModel(shotRepairPromptTarget.value, shotRepairPromptEditor.value.prompt),
        shotRepairPromptBackendReferenceModel.value,
      )
    : null
))

const shotRepairPromptReferenceState = computed(() => (
  shotRepairPromptReferenceModel.value
    ? shotRepairPromptReferenceModel.value.state
    : { matchedAssets: [], matched: [], unknown: [], ambiguous: [], pool: [] }
))

const shotRepairPromptReferenceCards = computed(() => {
  return shotRepairPromptReferenceModel.value?.cards || []
})

const shotRepairPromptReferencePreview = computed(() => (
  shotRepairPromptReferenceModel.value?.highlightedPrompt || ''
))

const shotRepairPromptReferenceIssue = computed(() => shotRepairPromptReferenceModel.value?.validationMessage || '')
const shotRepairPromptReferenceLimit = computed(() => shotVideoMaxReferenceImages.value)

function clearShotRepairPromptReferenceValidation() {
  shotRepairPromptBackendReferenceModel.value = null
  shotRepairPromptReferenceValidationSeq += 1
  if (shotRepairPromptReferenceValidationTimer) {
    clearTimeout(shotRepairPromptReferenceValidationTimer)
    shotRepairPromptReferenceValidationTimer = null
  }
}

function scheduleShotRepairPromptReferenceValidation() {
  if (shotRepairPromptReferenceValidationTimer) clearTimeout(shotRepairPromptReferenceValidationTimer)
  const item = shotRepairPromptTarget.value
  const prompt = String(shotRepairPromptEditor.value.prompt || '').trim()
  if (!shotRepairPromptEditor.value.open || !item?.id || !prompt) {
    shotRepairPromptBackendReferenceModel.value = null
    return
  }
  const target = isCustomRepairShotItem(item)
    ? { type: 'custom_shot_repair', id: item.id }
    : { type: 'storyboard', id: item.id }
  const seq = ++shotRepairPromptReferenceValidationSeq
  shotRepairPromptReferenceValidationTimer = setTimeout(async () => {
    try {
      const result = await validateVideoPromptReferences(target, prompt, {
        duration: clampShotVideoDuration(finalShotProductionDuration(item), 5),
        referenceMode: getShotRepairMode(item),
      })
      if (seq === shotRepairPromptReferenceValidationSeq) shotRepairPromptBackendReferenceModel.value = result
    } catch (error) {
      if (seq === shotRepairPromptReferenceValidationSeq) {
        shotRepairPromptBackendReferenceModel.value = { error: error.message || '引用校验失败，请重试' }
      }
    }
  }, 350)
}

watch(
  () => [
    shotRepairPromptEditor.value.open,
    shotRepairPromptEditor.value.storyboardId,
    shotRepairPromptEditor.value.customRepairShotId,
    shotRepairPromptEditor.value.prompt,
  ],
  scheduleShotRepairPromptReferenceValidation,
)

function patchLocalStoryboard(storyboardId, patch) {
  const index = sbs.value.findIndex(item => Number(item.id) === Number(storyboardId))
  if (index >= 0) sbs.value[index] = { ...sbs.value[index], ...patch }
}

function patchLocalCustomRepairShot(id, patch) {
  const index = customRepairShots.value.findIndex(item => Number(item.id) === Number(id))
  if (index >= 0) customRepairShots.value[index] = { ...customRepairShots.value[index], ...patch }
}

function savedShotRepairVideoPrompt(item) {
  if (isCustomRepairShotItem(item)) {
    return String(item?.video_prompt || item?.videoPrompt || '').trim()
  }
  return String(item?.repair_video_prompt || item?.repairVideoPrompt || item?.video_prompt || item?.videoPrompt || '').trim()
}

function displayableShotRepairVideoPrompt(item) {
  const prompt = savedShotRepairVideoPrompt(item)
  const body = looksLikeLegacySegmentVideoPrompt(prompt) ? normalizeLegacySegmentVideoPrompt(prompt) : prompt
  return normalizeShotRepairVideoPromptReferences(item, body)
}

async function persistShotRepairVideoPrompt(item, prompt) {
  const cleanPrompt = normalizeShotRepairVideoPromptReferences(item, prompt)
  if (!item?.id || !cleanPrompt) return
  if (savedShotRepairVideoPrompt(item) === cleanPrompt) return
  if (isCustomRepairShotItem(item)) {
    const updated = await customRepairShotAPI.update(item.id, {
      video_prompt: cleanPrompt,
      preserve_video_outputs: true,
    })
    patchLocalCustomRepairShot(item.id, {
      ...updated,
      video_prompt: cleanPrompt,
      videoPrompt: cleanPrompt,
    })
    return
  }
  await storyboardAPI.update(item.id, {
    repair_video_prompt: cleanPrompt,
    preserve_video_outputs: true,
  })
  patchLocalStoryboard(item.id, {
    repair_video_prompt: cleanPrompt,
    repairVideoPrompt: cleanPrompt,
  })
}

async function createCustomRepairShot() {
  if (isHistoricalGovernanceView.value) return
  if (!await ensureStoryboardLockedForProduction('添加自定义镜头')) return
  const title = nextCustomAssetName('自定义镜头', customRepairShots.value, item => item.title)
  try {
    const created = await customRepairShotAPI.create({
      episode_id: epId.value,
      storyboard_version_id: currentStoryboardVersionId.value,
      title,
      title_color: '#2563eb',
      reference_mode: 'all_in_one',
    })
    toast.success('已添加自定义镜头')
    await loadCustomRepairShots()
    const item = decorateCustomRepairShot(customRepairShots.value.find(row => Number(row.id) === Number(created?.id)) || created)
    if (item?.id) await openShotRepairPromptEditor(item)
  } catch (error) {
    toast.error(error.message || '添加自定义镜头失败')
  }
}

async function deleteCustomRepairShot(item) {
  if (!isCustomRepairShotItem(item) || isHistoricalGovernanceView.value) return
  if (!await ensureStoryboardLockedForProduction('删除自定义镜头')) return
  try {
    await customRepairShotAPI.del(item.id)
    customRepairShots.value = customRepairShots.value.filter(row => Number(row.id) !== Number(item.id))
    toast.success('已删除自定义镜头')
  } catch (error) {
    toast.error(error.message || '删除自定义镜头失败')
  }
}

async function updateRepairDisplay(item, patch) {
  if (isHistoricalGovernanceView.value || !currentStoryboardVersionLocked.value || !item?.id) return
  if (!isCustomRepairShotItem(item)) return
  const title = patch.title !== undefined ? compactRefText(patch.title) : undefined
  const titleColor = patch.title_color !== undefined ? String(patch.title_color || '').trim() : undefined
  if (titleColor !== undefined && !/^#[0-9a-f]{6}$/i.test(titleColor)) return
  try {
    const payload = {}
    if (title !== undefined) payload.title = title || '自定义镜头'
    if (patch.description !== undefined) payload.description = String(patch.description || '').trim()
    if (titleColor !== undefined) payload.title_color = titleColor
    const updated = await customRepairShotAPI.update(item.id, payload)
    patchLocalCustomRepairShot(item.id, updated)
  } catch (error) {
    toast.error(error.message || '保存镜头信息失败')
  }
}

async function openShotRepairPromptEditor(sb) {
  if (!sb?.id) return
  if (!await ensureStoryboardLockedForProduction('编辑单镜头 Prompt')) return
  const prompt = displayableShotRepairVideoPrompt(sb)
  shotRepairPromptEditor.value = {
    ...createVideoPromptEditorState({
      prompt,
      originalPrompt: prompt,
      lastCompiledPrompt: prompt,
    }),
    open: true,
    storyboardId: isCustomRepairShotItem(sb) ? null : sb.id,
    customRepairShotId: isCustomRepairShotItem(sb) ? sb.id : null,
    title: `${repairDisplayTitle(sb, sbs.value.findIndex(item => item.id === sb.id))} 视频 Prompt`,
    saving: false,
    submitting: false,
  }
  shotRepairPromptBackendReferenceModel.value = null
  if (prompt) {
    void persistShotRepairVideoPrompt(sb, prompt).catch(() => {})
    return
  }
  const target = isCustomRepairShotItem(sb)
    ? { type: 'custom_shot_repair', id: sb.id }
    : { type: 'storyboard', id: sb.id }
  const request = buildVideoCompileRequest(target, {
    duration: clampShotVideoDuration(finalShotProductionDuration(sb), 5),
    referenceMode: getShotRepairMode(sb),
  })
  void loadEditorVideoCompileLatest(
    shotRepairPromptEditor.value,
    request,
    () => shotRepairPromptEditor.value.open
      && Number(shotRepairPromptEditor.value.storyboardId || shotRepairPromptEditor.value.customRepairShotId || 0) === Number(sb.id),
    async (compiledPrompt) => {
      await persistShotRepairVideoPrompt(sb, compiledPrompt)
      const latestTarget = isCustomRepairShotItem(sb)
        ? findCustomRepairShotById(sb.id) || sb
        : sbs.value.find(item => Number(item.id) === Number(sb.id)) || sb
      return normalizeShotRepairVideoPromptReferences(latestTarget, compiledPrompt)
    },
  )
}

function resetShotRepairPromptEditor() {
  shotRepairPromptEditor.value.prompt = shotRepairPromptEditor.value.originalPrompt
}

function generateShotRepairPromptEditorPrompt() {
  const sb = shotRepairPromptTarget.value
  if (!sb) return
  setCompilePendingPhase(shotRepairPromptEditor.value, 'compile')
  const target = isCustomRepairShotItem(sb)
    ? { type: 'custom_shot_repair', id: sb.id }
    : { type: 'storyboard', id: sb.id }
  const request = buildVideoCompileRequest(target, {
    duration: clampShotVideoDuration(finalShotProductionDuration(sb), 5),
    referenceMode: getShotRepairMode(sb),
  })
  void generateEditorVideoPrompt(shotRepairPromptEditor.value, request).then(async (prompt) => {
    if (!prompt) return
    try {
      await persistShotRepairVideoPrompt(sb, prompt)
      const latestTarget = isCustomRepairShotItem(sb)
        ? findCustomRepairShotById(sb.id) || sb
        : sbs.value.find(item => Number(item.id) === Number(sb.id)) || sb
      const savedPrompt = normalizeShotRepairVideoPromptReferences(latestTarget, prompt)
      markEditorPromptSaved(shotRepairPromptEditor.value, savedPrompt)
      toast.success('单镜头视频 Prompt 已保存')
    } catch (error) {
      toast.error(error.message || '单镜头视频 Prompt 保存失败')
    }
  })
}

function refreshShotRepairPromptAssetLinks() {
  const sb = shotRepairPromptTarget.value
  if (!sb) return
  shotRepairPromptEditor.value.prompt = displayableShotRepairVideoPrompt(sb) || shotRepairPromptEditor.value.originalPrompt
}

async function saveShotRepairPromptEditor() {
  const prompt = String(shotRepairPromptEditor.value.prompt || '').trim()
  if (!prompt) {
    toast.warning('请先生成或填写视频 Prompt')
    return false
  }
  const sb = shotRepairPromptTarget.value
  if (!sb) return false
  shotRepairPromptEditor.value.saving = true
  try {
    await persistShotRepairVideoPrompt(sb, prompt)
    const latestTarget = isCustomRepairShotItem(sb)
      ? findCustomRepairShotById(sb.id) || sb
      : sbs.value.find(item => Number(item.id) === Number(sb.id)) || sb
    const savedPrompt = normalizeShotRepairVideoPromptReferences(latestTarget, prompt)
    shotRepairPromptEditor.value.prompt = savedPrompt
    shotRepairPromptEditor.value.originalPrompt = savedPrompt
    shotRepairPromptEditor.value.lastCompiledPrompt = savedPrompt
    toast.success('视频 Prompt 已保存')
    return true
  } catch (error) {
    toast.error(error.message || '视频 Prompt 保存失败')
    return false
  } finally {
    shotRepairPromptEditor.value.saving = false
  }
}

function cancelShotRepairPromptCompile() {
  const sb = shotRepairPromptTarget.value
  if (!sb) return
  const target = isCustomRepairShotItem(sb)
    ? { type: 'custom_shot_repair', id: sb.id }
    : { type: 'storyboard', id: sb.id }
  const request = buildVideoCompileRequest(target, {
    duration: clampShotVideoDuration(finalShotProductionDuration(sb), 5),
    referenceMode: getShotRepairMode(sb),
  })
  void cancelEditorVideoCompile(shotRepairPromptEditor.value, request)
}

async function closeShotRepairPromptEditor() {
  if (shotRepairPromptEditor.value.prompt !== shotRepairPromptEditor.value.originalPrompt) {
    const saved = await saveShotRepairPromptEditor()
    if (!saved) return
  }
  shotRepairPromptEditor.value.open = false
  clearShotRepairPromptReferenceValidation()
}

async function submitShotRepairPromptEditor() {
  const promptOverride = String(shotRepairPromptEditor.value.prompt || '').trim()
  if (!promptOverride) {
    toast.warning('请先生成或填写视频 Prompt')
    return
  }
  const sb = shotRepairPromptTarget.value
  if (sb && isPendingFinalShotVideo(sb)) {
    toast.info(pendingVideoDisabledReasonForTask(finalShotVideoHistory(sb)[0], '单镜头视频'))
    return
  }
  shotRepairPromptEditor.value.submitting = true
  if (sb) {
    try {
      await persistShotRepairVideoPrompt(sb, promptOverride)
    } catch (error) {
      toast.error(error.message || '视频 Prompt 保存失败')
      shotRepairPromptEditor.value.submitting = false
      return
    }
  }
  shotRepairPromptEditor.value.open = false
  try {
    if (sb) await genFinalShotVideo(sb, { promptOverride })
  } finally {
    shotRepairPromptEditor.value.submitting = false
  }
}

async function updateShotRepairMode(sb, mode) {
  if (isHistoricalGovernanceView.value || !sb?.id || getShotRepairMode(sb) === mode) return
  if (!await ensureStoryboardLockedForProduction('切换生成模式')) return
  try {
    if (isCustomRepairShotItem(sb)) {
      const updated = await customRepairShotAPI.update(sb.id, { reference_mode: mode })
      patchLocalCustomRepairShot(sb.id, updated)
    } else {
      await storyboardAPI.update(sb.id, { repair_reference_mode: mode })
      patchLocalStoryboard(sb.id, { repair_reference_mode: mode, repairReferenceMode: mode })
    }
  } catch (error) {
    toast.error(error.message || '更新生成模式失败')
  }
}

async function triggerShotRepairFrameUpload(sb, field) {
  if (isHistoricalGovernanceView.value || !sb?.id) return
  if (!await ensureStoryboardLockedForProduction('上传首尾帧')) return
  shotRepairFrameUploadTarget.value = isCustomRepairShotItem(sb)
    ? { customRepairShotId: sb.id, field }
    : { storyboardId: sb.id, field }
  shotRepairFrameFileInput.value?.click?.()
}

async function uploadShotRepairFrame(event) {
  if (isHistoricalGovernanceView.value) return
  const input = event?.target
  const file = input?.files?.[0]
  const target = shotRepairFrameUploadTarget.value || {}
  const storyboardId = Number(target.storyboardId || 0)
  const customRepairShotId = Number(target.customRepairShotId || 0)
  const field = target.field === 'last' ? 'last' : 'first'
  if (!file || (!storyboardId && !customRepairShotId)) return
  if (!await ensureStoryboardLockedForProduction('上传首尾帧')) return
  shotRepairFrameUploadingKey.value = `${customRepairShotId ? `custom:${customRepairShotId}` : `storyboard:${storyboardId}`}:${field}`
  try {
    const form = new FormData()
    form.append('file', file)
    const uploaded = await uploadAPI.image(form)
    if (customRepairShotId) {
      const key = field === 'last' ? 'last_frame_url' : 'first_frame_url'
      const camelKey = field === 'last' ? 'lastFrameUrl' : 'firstFrameUrl'
      const updated = await customRepairShotAPI.update(customRepairShotId, { [key]: uploaded.path, reference_mode: 'first_last' })
      patchLocalCustomRepairShot(customRepairShotId, { ...updated, [key]: uploaded.path, [camelKey]: uploaded.path, reference_mode: 'first_last', referenceMode: 'first_last' })
    } else {
      const key = field === 'last' ? 'repair_last_frame_url' : 'repair_first_frame_url'
      const camelKey = field === 'last' ? 'repairLastFrameUrl' : 'repairFirstFrameUrl'
      await storyboardAPI.update(storyboardId, { [key]: uploaded.path, repair_reference_mode: 'first_last' })
      patchLocalStoryboard(storyboardId, { [key]: uploaded.path, [camelKey]: uploaded.path, repair_reference_mode: 'first_last', repairReferenceMode: 'first_last' })
    }
    toast.success(field === 'last' ? '尾帧已上传' : '首帧已上传')
  } catch (error) {
    toast.error(error.message || '上传首尾帧失败')
  } finally {
    shotRepairFrameUploadingKey.value = ''
    shotRepairFrameUploadTarget.value = { storyboardId: null, customRepairShotId: null, field: '' }
    if (input) input.value = ''
  }
}

async function triggerShotRepairPromptReferenceUpload() {
  if (isHistoricalGovernanceView.value || shotRepairPromptReferenceUploading.value) return
  if (!await ensureStoryboardLockedForProduction('添加单镜头参考图')) return
  shotRepairPromptReferenceFileInput.value?.click?.()
}

function appendShotRepairPromptReferenceName(refName) {
  const name = compactRefText(refName)
  if (!name || !shotRepairPromptEditor.value.open) return
  const token = `@${name}`
  if (String(shotRepairPromptEditor.value.prompt || '').includes(token)) return
  shotRepairPromptEditor.value.prompt = [String(shotRepairPromptEditor.value.prompt || '').trim(), `参考：${token}`]
    .filter(Boolean)
    .join('\n')
}

async function uploadShotRepairPromptReference(event) {
  if (isHistoricalGovernanceView.value) return
  const input = event?.target
  const file = input?.files?.[0]
  if (!file) return
  const storyboardId = Number(shotRepairPromptEditor.value.storyboardId || 0)
  const customRepairShotId = Number(shotRepairPromptEditor.value.customRepairShotId || 0)
  if (!storyboardId && !customRepairShotId) {
    toast.warning('请先打开一个视频 Prompt')
    return
  }
  if (!await ensureStoryboardLockedForProduction('添加单镜头参考图')) return
  shotRepairPromptReferenceUploading.value = true
  try {
    const form = new FormData()
    form.append('file', file)
    const uploaded = await uploadAPI.image(form)
    const fallbackName = file.name.replace(/\.[^.]+$/, '') || '参考图'
    const created = await promptReferenceAPI.create({
      drama_id: dramaId,
      episode_id: epId.value,
      storyboard_id: storyboardId || undefined,
      custom_repair_shot_id: customRepairShotId || undefined,
      type: 'image',
      name: fallbackName,
      description: customRepairShotId ? `自定义镜头参考：${fallbackName}` : `单镜头参考：${fallbackName}`,
      local_path: uploaded.path,
      url: uploaded.path,
    })
    mergePromptScopedReference(created)
    appendShotRepairPromptReferenceName(created?.name || fallbackName)
    toast.success('参考图已添加到当前镜头')
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error.message || '添加参考图失败')
  } finally {
    shotRepairPromptReferenceUploading.value = false
    if (input) input.value = ''
  }
}

async function toggleShotRepair(sb) {
  if (isHistoricalGovernanceView.value || !sb?.id) return
  if (!await ensureStoryboardLockedForProduction('更新单镜头状态')) return
  const nextMarked = !isShotRepairMarked(sb)
  try {
    await storyboardAPI.update(sb.id, { marked_for_repair: nextMarked })
    toast.success(nextMarked ? '已加入重点重生成' : '已取消重点重生成')
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error.message || '更新单镜头状态失败')
  }
}

async function genFinalShotVideo(sb, options = {}) {
  if (!ensureMediaProductionAllowed()) return
  if (isHistoricalGovernanceView.value || !sb?.id || isPendingFinalShotVideo(sb)) return
  if (isCustomRepairShotItem(sb)) {
    await genCustomShotVideo(sb, options)
    return
  }
  const promptOverride = String(options.promptOverride || '').trim()
  if (promptOverride) {
    await genVidWithPrompt(sb, promptOverride)
    return
  }
  await openPromptEditor('video', sb)
}

async function genCustomShotVideo(sb, options = {}) {
  if (!ensureMediaProductionAllowed()) return
  if (isHistoricalGovernanceView.value || !sb?.id || isPendingRepairVideo(sb)) return
  if (!await ensureStoryboardLockedForProduction('生成自定义镜头视频')) return
  const prompt = String(options.promptOverride || '').trim()
  if (!prompt) {
    await openShotRepairPromptEditor(sb)
    toast.info('请先确认视频 Prompt，再提交生成。')
    return
  }
  const mode = getShotRepairMode(sb)
  if (mode === 'first_last' && (!getShotRepairFrameUrl(sb, 'first') || !getShotRepairFrameUrl(sb, 'last'))) {
    toast.warning('首尾帧模式需要先上传首帧和尾帧')
    return
  }
  const target = isCustomRepairShotItem(sb)
    ? { type: 'custom_shot_repair', id: sb.id }
    : { type: 'storyboard', id: sb.id }
  let backendReferenceResult = null
  try {
    backendReferenceResult = await validateVideoPromptReferences(target, prompt, {
      duration: clampShotVideoDuration(finalShotProductionDuration(sb), 5),
      referenceMode: mode,
    })
  } catch (error) {
    toast.error(error.message || '引用校验失败，请重试')
    return
  }
  const promptModel = applyBackendPromptReferenceValidation(
    buildShotRepairPromptReferenceModel(sb, prompt),
    backendReferenceResult,
  )
  if (promptModel.validationMessage) {
    toast.error(promptModel.validationMessage)
    return
  }
  if (!await confirmExternalAiCall('生成自定义镜头视频')) return
  const matchedReferenceUrls = promptModel.sendableImageUrls.slice(0, shotVideoMaxReferenceImages.value)
  const firstFrameUrl = getShotRepairFrameUrl(sb, 'first')
  const lastFrameUrl = getShotRepairFrameUrl(sb, 'last')
  if (isCustomRepairShotItem(sb)) {
    pendingCustomRepairVideoIds.value = [...pendingCustomRepairVideoIds.value, Number(sb.id)]
  }
  const frameSnapshot = mode === 'first_last'
    ? [
        { sourceType: 'final_shot_frame', kind: 'first_frame', refName: '首帧', entityId: sb.id, imageUrl: firstFrameUrl },
        { sourceType: 'final_shot_frame', kind: 'last_frame', refName: '尾帧', entityId: sb.id, imageUrl: lastFrameUrl },
      ]
    : []
  try {
    const videoOptions = {
      target,
      prompt,
      referenceMode: mode,
      firstFrameUrl: mode === 'first_last' ? firstFrameUrl : undefined,
      lastFrameUrl: mode === 'first_last' ? lastFrameUrl : undefined,
      duration: clampShotVideoDuration(finalShotProductionDuration(sb), 5),
      aspectRatio: shotVideoAspectRatio.value,
      resolution: shotVideoResolution.value,
      configId: activeShotVideoConfigId.value,
      textConfigId: activeShotTextConfigId.value,
      referenceSnapshot: buildPromptReferenceSnapshot(promptModel, frameSnapshot),
    }
    if (mode === 'all_in_one' && matchedReferenceUrls.length) {
      Object.assign(videoOptions, {
        referenceImageUrls: matchedReferenceUrls,
        imageUrl: matchedReferenceUrls[0],
      })
    }
    await submitVideoGeneration(videoOptions)
    toast.success('自定义镜头视频已提交生成')
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error.message || '自定义镜头视频生成失败')
  } finally {
    pendingCustomRepairVideoIds.value = pendingCustomRepairVideoIds.value.filter(id => id !== Number(sb.id))
  }
}

async function batchFinalShotVideos() {
  if (!ensureMediaProductionAllowed()) return
  if (isHistoricalGovernanceView.value || !finalShotItems.value.length) return
  if (!await ensureStoryboardLockedForProduction('批量生成单镜头视频')) return
  for (const item of finalShotItems.value) {
    if (isPendingFinalShotVideo(item)) continue
    await genFinalShotVideo(item)
  }
}

async function refreshWorkbenchView() {
  const currentPanel = panel.value
  const currentProdTab = prodTab.value
  const currentScriptStep = scriptStep.value
  const currentStoryboardId = selectedSb.value?.id || null

  await refreshWorkbenchData()
  await nextTick()

  panel.value = currentPanel
  prodTab.value = currentProdTab
  setScriptStepManually(currentScriptStep)
  if (currentStoryboardId) {
    selectedSb.value = sbs.value.find(item => item.id === currentStoryboardId) || selectedSb.value
  }
}

function compactRefText(value) {
  return String(value || '').trim()
}

function sceneReferenceName(scene) {
  const time = compactRefText(scene?.time || '')
  let location = compactRefText(scene?.location || '')
  if (location && time) {
    for (const suffix of [`（${time}）`, `(${time})`]) {
      if (location.endsWith(suffix) && location.length > suffix.length) {
        location = compactRefText(location.slice(0, -suffix.length))
        break
      }
    }
  }
  if (!location) return ''
  return time ? `${location}（${time}）` : location
}

function isCustomAsset(asset) {
  return !!(asset?.is_custom ?? asset?.isCustom)
}

function nextCustomAssetName(base, items, getter) {
  const used = new Set((items || []).map(item => compactRefText(getter(item))).filter(Boolean))
  let name = base
  let index = 2
  while (used.has(name)) {
    name = `${base}${index}`
    index += 1
  }
  return name
}

const customAssetLabels = {
  character: '角色',
  scene: '场景',
  prop: '道具',
}

const assetCreateDropActiveKind = ref('')
const assetCreateDropDepth = ref(0)
const assetCreateDropBusy = ref(false)
const assetDisplayOrderByKind = ref({ character: [], scene: [], prop: [] })
const assetDisplayOrderStorageKeys = ref({ character: '', scene: '', prop: '' })
const assetOrderDrag = ref({ kind: '', id: 0 })
const assetOrderDropHint = ref({ kind: '', id: 0, position: '' })

function cleanDroppedAssetName(file) {
  const rawName = String(file?.name || '').replace(/\.[^.]+$/, '')
  return compactRefText(rawName.replace(/[_-]+/g, ' ')).slice(0, 60)
}

function customAssetCollection(kind) {
  if (kind === 'character') return chars.value
  if (kind === 'scene') return scenes.value
  if (kind === 'prop') return propsList.value
  return []
}

function findCreatedCustomAsset(kind, created) {
  const id = Number(created?.id || 0)
  return (id ? customAssetCollection(kind).find(item => Number(item.id) === id) : null) || created
}

function isAssetOrderKind(kind) {
  return ['character', 'scene', 'prop'].includes(kind)
}

function assetId(asset) {
  return Number(asset?.id || 0)
}

function isBrowserStorageReady() {
  return typeof window !== 'undefined' && !!window.localStorage
}

function normalizeAssetDisplayOrder(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  return value
    .map(id => Number(id || 0))
    .filter(id => {
      if (!id || seen.has(id)) return false
      seen.add(id)
      return true
    })
}

function assetDisplayOrderStorageKey(kind) {
  if (!isAssetOrderKind(kind)) return ''
  const episodeId = Number(epId.value || 0)
  if (!dramaId || !episodeId) return ''
  return `${ASSET_DISPLAY_ORDER_STORAGE_PREFIX}:${dramaId}:${episodeId}:${kind}`
}

function setAssetDisplayOrder(kind, ids, key = assetDisplayOrderStorageKey(kind)) {
  assetDisplayOrderByKind.value = {
    ...assetDisplayOrderByKind.value,
    [kind]: normalizeAssetDisplayOrder(ids),
  }
  assetDisplayOrderStorageKeys.value = {
    ...assetDisplayOrderStorageKeys.value,
    [kind]: key || '',
  }
}

function loadAssetDisplayOrder(kind) {
  if (!isAssetOrderKind(kind)) return []
  const key = assetDisplayOrderStorageKey(kind)
  if (!key) {
    setAssetDisplayOrder(kind, [], '')
    return []
  }
  if (assetDisplayOrderStorageKeys.value[kind] === key) {
    return assetDisplayOrderByKind.value[kind] || []
  }
  if (!isBrowserStorageReady()) {
    setAssetDisplayOrder(kind, [], key)
    return []
  }
  try {
    const raw = window.localStorage.getItem(key)
    const ids = raw ? JSON.parse(raw) : []
    setAssetDisplayOrder(kind, ids, key)
  } catch {
    setAssetDisplayOrder(kind, [], key)
  }
  return assetDisplayOrderByKind.value[kind] || []
}

function loadAssetDisplayOrders() {
  for (const kind of ['character', 'scene', 'prop']) loadAssetDisplayOrder(kind)
}

watch(() => epId.value, loadAssetDisplayOrders, { immediate: true })

function saveAssetDisplayOrder(kind, ids) {
  if (!isAssetOrderKind(kind)) return
  const key = assetDisplayOrderStorageKey(kind)
  const nextIds = normalizeAssetDisplayOrder(ids)
  setAssetDisplayOrder(kind, nextIds, key)
  if (!key || !isBrowserStorageReady()) return
  try {
    window.localStorage.setItem(key, JSON.stringify(nextIds))
  } catch {}
}

function orderedAssets(kind, list) {
  const items = Array.isArray(list) ? list : []
  const order = assetDisplayOrderByKind.value[kind] || []
  if (!order.length || items.length < 2) return items
  const byId = new Map(items.map(item => [assetId(item), item]).filter(([id]) => id))
  const ordered = order.map(id => byId.get(id)).filter(Boolean)
  const seen = new Set(ordered.map(item => assetId(item)))
  return [
    ...ordered,
    ...items.filter(item => !seen.has(assetId(item))),
  ]
}

function currentAssetOrderBaseList(kind) {
  if (kind === 'character') return visualChars.value
  if (kind === 'scene') return scenes.value
  if (kind === 'prop') return propsList.value
  return []
}

function canReorderAsset(kind) {
  return isAssetOrderKind(kind) && !isHistoricalGovernanceView.value && !assetCreateDropBusy.value
}

function assetOrderCardClass(kind, asset) {
  const id = assetId(asset)
  return [
    'card',
    'asset-card',
    canReorderAsset(kind) && 'is-asset-order-card',
    assetOrderDrag.value.kind === kind && assetOrderDrag.value.id === id && 'is-dragging',
    assetOrderDropHint.value.kind === kind && assetOrderDropHint.value.id === id && assetOrderDropHint.value.position === 'before' && 'drop-before',
    assetOrderDropHint.value.kind === kind && assetOrderDropHint.value.id === id && assetOrderDropHint.value.position === 'after' && 'drop-after',
  ]
}

function getAssetDropPosition(event) {
  const target = event?.currentTarget
  if (!target || typeof target.getBoundingClientRect !== 'function') return 'after'
  const rect = target.getBoundingClientRect()
  return (event.clientX - rect.left) < (rect.width / 2) ? 'before' : 'after'
}

function reorderAssetList(list, draggedId, targetId, position) {
  if (!draggedId || !targetId || draggedId === targetId) return list
  const draggedIndex = list.findIndex(item => assetId(item) === draggedId)
  const targetIndex = list.findIndex(item => assetId(item) === targetId)
  if (draggedIndex < 0 || targetIndex < 0) return list

  const next = list.slice()
  const [dragged] = next.splice(draggedIndex, 1)
  let insertIndex = targetIndex
  if (draggedIndex < targetIndex) insertIndex -= 1
  if (position === 'after') insertIndex += 1
  insertIndex = Math.max(0, Math.min(insertIndex, next.length))
  next.splice(insertIndex, 0, dragged)
  return next
}

function resetAssetOrderDragState() {
  assetOrderDrag.value = { kind: '', id: 0 }
  assetOrderDropHint.value = { kind: '', id: 0, position: '' }
}

function onAssetOrderDragStart(kind, asset, event) {
  const id = assetId(asset)
  if (!canReorderAsset(kind) || !id) {
    event?.preventDefault()
    return
  }
  assetOrderDrag.value = { kind, id }
  assetOrderDropHint.value = { kind: '', id: 0, position: '' }
  if (event?.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(ASSET_ORDER_DRAG_MIME, `${kind}:${id}`)
    event.dataTransfer.setData('text/plain', String(id))
  }
}

function onAssetOrderDragOver(kind, asset, event) {
  const id = assetId(asset)
  if (!canReorderAsset(kind) || assetOrderDrag.value.kind !== kind || !assetOrderDrag.value.id || assetOrderDrag.value.id === id) return
  event.preventDefault()
  event.stopPropagation()
  const position = getAssetDropPosition(event)
  assetOrderDropHint.value = { kind, id, position }
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
}

function onAssetOrderDragLeave(kind, asset, event) {
  const id = assetId(asset)
  if (assetOrderDropHint.value.kind !== kind || assetOrderDropHint.value.id !== id) return
  const currentTarget = event?.currentTarget
  const relatedTarget = event?.relatedTarget
  if (currentTarget && relatedTarget && currentTarget.contains(relatedTarget)) return
  assetOrderDropHint.value = { kind: '', id: 0, position: '' }
}

function onAssetOrderDrop(kind, asset, event) {
  const targetId = assetId(asset)
  if (!canReorderAsset(kind) || assetOrderDrag.value.kind !== kind || !assetOrderDrag.value.id || assetOrderDrag.value.id === targetId) return
  event.preventDefault()
  event.stopPropagation()
  const baseList = orderedAssets(kind, currentAssetOrderBaseList(kind))
  const nextList = reorderAssetList(baseList, assetOrderDrag.value.id, targetId, getAssetDropPosition(event))
  const changed = nextList.some((item, index) => assetId(item) !== assetId(baseList[index]))
  if (changed) saveAssetDisplayOrder(kind, nextList.map(assetId))
  resetAssetOrderDragState()
}

function buildCustomAssetPayload(kind, nameHint = '') {
  const name = compactRefText(nameHint)
  const basePayload = {
    drama_id: dramaId,
    episode_id: epId.value,
    is_custom: true,
    is_global: false,
    auto_name: !name,
  }
  if (kind === 'character') {
    return {
      ...basePayload,
      ...(name ? { name } : {}),
      role: '自定义角色',
      description: '',
      image_prompt: '',
    }
  }
  if (kind === 'scene') {
    return {
      ...basePayload,
      ...(name ? { location: name } : {}),
      time: '',
      prompt: '',
    }
  }
  return {
    ...basePayload,
    ...(name ? { name } : {}),
    type: '自定义道具',
    description: '',
    prompt: '',
  }
}

async function createCustomAsset(kind, options = {}) {
  if (isHistoricalGovernanceView.value) return null
  const label = customAssetLabels[kind] || '资产'
  try {
    const payload = buildCustomAssetPayload(kind, options.nameHint || '')
    const created = kind === 'character'
      ? await characterAPI.create(payload)
      : kind === 'scene'
        ? await sceneAPI.create(payload)
        : await propAPI.create(payload)
    if (!options.silent) toast.success(`已添加自定义${label}`)
    await refresh()
    const target = findCreatedCustomAsset(kind, created)
    if (options.openEditor !== false) openAssetEditor(kind, target)
    return target
  } catch (error) {
    toast.error(error.message || `添加${label}失败`)
    return null
  }
}

async function createCustomCharacter() {
  await createCustomAsset('character')
}

async function createCustomScene() {
  await createCustomAsset('scene')
}

async function createCustomProp() {
  await createCustomAsset('prop')
}

function setAssetCreateDropEffect(event, enabled = true) {
  if (!event?.dataTransfer) return
  event.dataTransfer.dropEffect = enabled && !assetCreateDropBusy.value ? 'copy' : 'none'
}

function resetAssetCreateDropState() {
  assetCreateDropActiveKind.value = ''
  assetCreateDropDepth.value = 0
}

function hasFileDragPayload(event) {
  const dataTransfer = event?.dataTransfer
  if (!dataTransfer) return false
  const types = Array.from(dataTransfer.types || [])
  if (types.includes('Files')) return true
  return Array.from(dataTransfer.items || []).some(item => item?.kind === 'file')
}

function canCreateAssetFromDrop(kind, event) {
  return !isHistoricalGovernanceView.value
    && ['character', 'scene', 'prop'].includes(kind)
    && !assetCreateDropBusy.value
    && hasFileDragPayload(event)
}

function onAssetCreateDragEnter(kind, event) {
  const enabled = canCreateAssetFromDrop(kind, event)
  setAssetCreateDropEffect(event, enabled)
  if (!enabled) return
  if (assetCreateDropActiveKind.value !== kind) {
    assetCreateDropActiveKind.value = kind
    assetCreateDropDepth.value = 0
  }
  assetCreateDropDepth.value += 1
}

function onAssetCreateDragOver(kind, event) {
  const enabled = canCreateAssetFromDrop(kind, event)
  setAssetCreateDropEffect(event, enabled)
  if (enabled) assetCreateDropActiveKind.value = kind
}

function onAssetCreateDragLeave(kind) {
  if (assetCreateDropActiveKind.value !== kind) return
  assetCreateDropDepth.value = Math.max(0, assetCreateDropDepth.value - 1)
  if (assetCreateDropDepth.value === 0) resetAssetCreateDropState()
}

async function onAssetCreateDrop(kind, event) {
  resetAssetCreateDropState()
  if (!canCreateAssetFromDrop(kind, event)) return
  const files = Array.from(event?.dataTransfer?.files || [])
  const file = files.find(isAcceptedAssetEditorImage)
  if (!file) {
    toast.warning('请拖入 PNG / JPG / WebP / GIF 图片')
    return
  }
  const label = customAssetLabels[kind] || '资产'
  assetCreateDropBusy.value = true
  try {
    const target = await createCustomAsset(kind, {
      nameHint: cleanDroppedAssetName(file),
      openEditor: true,
      silent: true,
    })
    if (!target) return
    await uploadAssetEditorFile(file, { successMessage: `已添加自定义${label}` })
  } finally {
    assetCreateDropBusy.value = false
  }
}

function guardLiveStoryboardAction(action) {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return undefined
  }
  return action()
}

function openImageViewer(src, title = '') {
  if (!src) return
  imageViewer.value = { open: true, src, title }
}

function previewPromptReferenceAsset(asset) {
  const src = assetImageSrc(asset?.imageUrl || '')
  if (!src) return
  openImageViewer(src, asset?.refName || '参考图')
}

function closeImageViewer() {
  imageViewer.value = { open: false, src: '', title: '' }
}

function handleImageViewerKeydown(event) {
  if (event.key !== 'Escape') return
  if (promptEditor.value.open) {
    void closePromptEditor()
    return
  }
  if (assetEditor.value.open) {
    closeAssetEditor()
    return
  }
  if (imageViewer.value.open) closeImageViewer()
}

onMounted(() => {
  window.addEventListener('keydown', handleImageViewerKeydown)
  restoreWorkbenchViewState()
  void (async () => {
    await refreshWorkbenchData()
    persistWorkbenchViewState()
  })()
  void loadConfigs()
  void loadPromptTemplates()
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleImageViewerKeydown)
  clearSegmentArrangementPoll()
})

function isNarratorCharacter(char) {
  const text = `${char?.name || ''} ${char?.role || ''}`.toLowerCase()
  return text.includes('旁白') || text.includes('narrator') || text.includes('画外音')
}

const visualChars = computed(() => chars.value.filter(item => !isNarratorCharacter(item)))
const assetScopeFilter = ref('all')
const assetScopeOptions = [
  { label: '全部', value: 'all' },
  { label: '通用', value: 'global' },
  { label: '本集', value: 'episode' },
]

function isGlobalAsset(asset) {
  return !!(asset?.is_global || asset?.isGlobal)
}

function assetPendingConflicts(asset) {
  return Array.isArray(asset?.pending_conflicts)
    ? asset.pending_conflicts
    : Array.isArray(asset?.pendingConflicts)
      ? asset.pendingConflicts
      : []
}

function hasPendingAssetConflict(asset) {
  return !!(asset?.has_pending_conflict ?? asset?.hasPendingConflict) && assetPendingConflicts(asset).length > 0
}

function pendingAssetKey(kind, asset) {
  return `${kind}:${Number(asset?.id || 0)}`
}

function isPendingAssetAction(kind, asset) {
  return pendingAssetActionKey.value === pendingAssetKey(kind, asset)
}

function pendingAssetFirstConflict(asset) {
  return assetPendingConflicts(asset)[0] || null
}

function pendingAssetLabel(asset) {
  const conflict = pendingAssetFirstConflict(asset)
  const candidateName = String(conflict?.candidate_name || conflict?.candidateName || '').trim()
  return candidateName ? `待定: ${candidateName}` : '待定'
}

function filterAssetsByScope(list) {
  if (assetScopeFilter.value === 'global') return list.filter(item => isGlobalAsset(item))
  if (assetScopeFilter.value === 'episode') return list.filter(item => !isGlobalAsset(item))
  return list
}

const scopedVisualChars = computed(() => filterAssetsByScope(orderedAssets('character', visualChars.value)))
const scopedScenes = computed(() => filterAssetsByScope(orderedAssets('scene', scenes.value)))
const scopedProps = computed(() => filterAssetsByScope(orderedAssets('prop', propsList.value)))
const isAssetProductionTab = computed(() => ['chars', 'scenes', 'props'].includes(prodTab.value))
const assetStageMissingImageCount = computed(() =>
  Math.max(visualCharTotal.value - charImgCount.value, 0)
  + Math.max(scenes.value.length - sceneImgCount.value, 0)
  + Math.max(propsList.value.length - propAssetImgCount.value, 0),
)
const assetStageReusableCount = computed(() =>
  visualChars.value.filter(isGlobalAsset).length
  + scenes.value.filter(isGlobalAsset).length
  + propsList.value.filter(isGlobalAsset).length,
)
const assetStageSuggestionCount = computed(() =>
  assetScopeCandidates.value.filter(item => !isCandidateAssetGlobal(item)).length,
)
const assetStageReadyText = computed(() => {
  if (!hasExtractedAssets.value) return '等待资产提取'
  if (assetStageMissingImageCount.value > 0) return `${assetStageMissingImageCount.value} 个待补图`
  if (assetStageSuggestionCount.value > 0) return `${assetStageSuggestionCount.value} 条复用建议`
  return '可进入分镜'
})
const assetStageSummaryCards = computed(() => [
  {
    key: 'chars',
    tab: 'chars',
    label: '角色',
    value: `${charImgCount.value}/${visualCharTotal.value}`,
    detail: visualCharTotal.value ? '已生成形象' : '暂无需出镜角色',
    warning: visualCharTotal.value > charImgCount.value,
  },
  {
    key: 'scenes',
    tab: 'scenes',
    label: '场景',
    value: `${sceneImgCount.value}/${scenes.value.length}`,
    detail: scenes.value.length ? '已生成场景图' : '暂无场景',
    warning: scenes.value.length > sceneImgCount.value,
  },
  {
    key: 'props',
    tab: 'props',
    label: '道具',
    value: `${propAssetImgCount.value}/${propsList.value.length}`,
    detail: propsList.value.length ? '已生成道具图' : '暂无道具',
    warning: propsList.value.length > propAssetImgCount.value,
  },
  {
    key: 'reuse',
    tab: 'chars',
    label: '复用',
    value: String(assetStageReusableCount.value),
    detail: assetStageReusableCount.value ? '通用资产可复用' : '暂无通用资产',
    warning: assetStageSuggestionCount.value > 0,
  },
])
const activeAssetScopeKind = computed(() => {
  if (prodTab.value === 'chars') return 'character'
  if (prodTab.value === 'scenes') return 'scene'
  if (prodTab.value === 'props') return 'prop'
  return ''
})
const activeAssetScopeKindLabel = computed(() => {
  const map = { character: '角色', scene: '场景', prop: '道具' }
  return map[activeAssetScopeKind.value] || '资产'
})
const activeAssetScopeCandidates = computed(() => {
  const kind = activeAssetScopeKind.value
  if (!kind) return []
  return assetScopeCandidates.value
    .filter(item => item.kind === kind)
    .filter(item => !isCandidateAssetGlobal(item))
})
const shouldShowAssetScopeSuggestions = computed(() => {
  return !!activeAssetScopeKind.value
    && (assetScopeCandidatesLoading.value || !!assetScopeCandidatesError.value || activeAssetScopeCandidates.value.length > 0)
})
const customRefFileInput = ref(null)
const customRefUploading = ref(false)
const customRefGenerating = ref(false)
const promptReferenceFileInput = ref(null)
const promptReferenceUploading = ref(false)
const segmentStoryboardPromptReferenceFileInput = ref(null)
const segmentStoryboardPromptReferenceUploading = ref(false)
const segmentPromptReferenceFileInput = ref(null)
const segmentPromptReferenceUploading = ref(false)
const shotRepairPromptReferenceFileInput = ref(null)
const shotRepairPromptReferenceUploading = ref(false)
const shotRepairFrameFileInput = ref(null)
const shotRepairFrameUploadTarget = ref({ storyboardId: null, customRepairShotId: null, field: '' })
const shotRepairFrameUploadingKey = ref('')
const selectedCustomRefSources = ref([])
const customRefDraft = ref({
  name: '',
  prompt: '',
})
const pendingAssetActionKey = ref('')

async function loadAssetScopeCandidates() {
  if (!dramaId) return
  assetScopeCandidatesLoading.value = true
  assetScopeCandidatesError.value = ''
  try {
    const result = await assetGovernanceAPI.scopeCandidates({ drama_id: dramaId, min_episode_count: 2 })
    assetScopeCandidates.value = Array.isArray(result?.candidates) ? result.candidates : []
  } catch (error) {
    assetScopeCandidatesError.value = error.message || '资产范围建议加载失败'
  } finally {
    assetScopeCandidatesLoading.value = false
  }
}

function assetScopeCandidateAsset(candidate) {
  const map = {
    character: projectChars.value,
    scene: projectScenes.value,
    prop: projectProps.value,
  }
  return (map[candidate?.kind] || []).find(item => item.id === candidate.id) || null
}

function assetScopeCandidateKey(candidate) {
  return `${candidate?.kind || ''}:${candidate?.id || ''}`
}

function canMergeScopeCandidate(candidate) {
  return candidate?.reason === 'duplicate_exact_name'
    && Array.isArray(candidate?.duplicate_ids)
    && candidate.duplicate_ids.length > 0
}

function isCandidateAssetGlobal(candidate) {
  const asset = assetScopeCandidateAsset(candidate)
  return asset ? isGlobalAsset(asset) : true
}

function assetScopeCandidateReasonText(candidate) {
  if (candidate?.reason === 'duplicate_exact_name') {
    const count = Array.isArray(candidate.duplicate_ids) ? candidate.duplicate_ids.length + 1 : 2
    return `同名重复 ${count} 个`
  }
  return '跨集出现'
}

function assetScopeCandidateEpisodeText(candidate) {
  const numbers = Array.isArray(candidate?.episode_numbers) ? candidate.episode_numbers.filter(Boolean) : []
  if (!numbers.length) return ''
  return `第 ${numbers.join('、')} 集`
}

async function promoteScopeCandidate(candidate) {
  if (isHistoricalGovernanceView.value) return
  const asset = assetScopeCandidateAsset(candidate)
  if (!asset) {
    toast.warning('请刷新后再处理这条范围建议')
    return
  }
  await updateAssetScope(candidate.kind, asset, true)
}

async function mergeScopeCandidate(candidate) {
  if (isHistoricalGovernanceView.value) return
  const asset = assetScopeCandidateAsset(candidate)
  const sourceLegacyIds = Array.isArray(candidate?.duplicate_ids)
    ? candidate.duplicate_ids.map(Number).filter(id => Number.isFinite(id) && id > 0 && id !== Number(candidate.id))
    : []
  if (!asset || !sourceLegacyIds.length) {
    toast.warning('请刷新后再处理这条范围建议')
    return
  }

  const confirmed = await dialogConfirm({
    title: '确认合并同一形象？',
    message: `只允许合并同一个可复用形象/空间/物件版本。同名但年龄、状态、造型、场景状态或道具外观不同的资产不要合并。确认「${candidate.name || '该资产'}」和这些重复项确实是同一生产资产版本吗？`,
    confirmLabel: '确认合并',
    cancelLabel: '先不合并',
  })
  if (!confirmed) return

  const key = assetScopeCandidateKey(candidate)
  assetScopeCandidateMerging.value = key
  try {
    await assetGovernanceAPI.mergeScopeCandidate({
      drama_id: dramaId,
      kind: candidate.kind,
      target_legacy_id: candidate.id,
      source_legacy_ids: sourceLegacyIds,
      promote_to_global: true,
      confirm_same_visual_asset: true,
    })
    toast.success('已合并同一资产版本，并设为通用资产')
    await refreshWorkbenchData()
  } catch (e) {
    toast.error(e.message || '重复资产合并失败')
  } finally {
    assetScopeCandidateMerging.value = ''
  }
}

function mergePromptScopedReference(refAsset) {
  if (!refAsset?.id) return
  const normalized = {
    ...refAsset,
    kind: refAsset.kind || refAsset.source_type || refAsset.sourceType || 'prompt_reference',
    source_type: refAsset.source_type || refAsset.sourceType || refAsset.kind || 'prompt_reference',
  }
  promptScopedCustomRefs.value = [
    ...promptScopedCustomRefs.value.filter(item => `${promptReferenceKind(item)}:${Number(item?.id || 0)}` !== `${promptReferenceKind(normalized)}:${Number(normalized.id || 0)}`),
    normalized,
  ]
}

function promptReferenceKind(refAsset) {
  return String(refAsset?.kind || refAsset?.source_type || refAsset?.sourceType || '') === 'prompt_reference'
    ? 'prompt_reference'
    : 'custom_reference'
}

async function savePromptReferenceAsAsset(asset, targetKind) {
  if (isHistoricalGovernanceView.value) return
  const assetId = Number(asset?.entityId || 0)
  if (!assetId || !['custom_reference', 'prompt_reference'].includes(asset?.kind)) return
  const labelMap = { character: '角色', scene: '场景', prop: '道具' }
  const label = labelMap[targetKind] || '资产'
  const name = String(asset?.refName || '').trim()
  const isPromptReference = asset.kind === 'prompt_reference'
  const confirmed = await dialogConfirm({
    title: `保存为${label}资产？`,
    message: isPromptReference
      ? `这会把「${name || '参考图'}」从一次性 Prompt 参考转成当前集正式${label}资产，之后可以在角色/场景/道具流程里生成和 @ 复用。原 prompt 参考图不会删除。`
      : `这会把「${name || '参考图'}」保存成当前集正式${label}资产，之后可以在角色/场景/道具流程里生成和 @ 复用。原参考图记录不会删除。`,
    confirmLabel: `保存为${label}`,
    cancelLabel: '取消',
  })
  if (!confirmed) return
  try {
    const api = asset.kind === 'prompt_reference' ? promptReferenceAPI : customReferenceAPI
    await api.saveAsProductionAsset(assetId, {
      target_kind: targetKind,
      name,
      episode_id: epId.value,
    })
    toast.success(`已保存为${label}资产`)
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error.message || `保存为${label}资产失败`)
  }
}

function normalizeAssetImagePath(value) {
  const raw = String(value || '').trim()
  return raw.startsWith('/') ? raw.slice(1) : raw
}

function assetImageSrc(value) {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (/^(https?:|data:|blob:)/i.test(raw)) return raw
  return raw.startsWith('/') ? raw : `/${raw}`
}

function looksLikeGeneratedProductionPrompt(value) {
  const text = String(value || '').trim()
  if (!text) return false
  return text.includes('生产动作：')
    || text.includes('【本环节 Skill 规则】')
    || text.includes('## Skill:')
}

function userFacingAssetPrompt(value) {
  const text = String(value || '').trim()
  return looksLikeGeneratedProductionPrompt(text) ? '' : text
}

function firstUserFacingAssetPrompt(...values) {
  for (const value of values) {
    const text = userFacingAssetPrompt(value)
    if (text) return text
  }
  return ''
}

function visibleImageTaskHistory(kind, id) {
  return imageTaskHistory(kind, id).filter(task => !!getImageTaskUrl(task))
}

function selectedImageTask(kind, entity) {
  const selectedId = getSelectedImageGenId(entity)
  if (!selectedId) return null
  return imageTaskHistory(kind, entity?.id || 0).find(task => getImageTaskId(task) === selectedId) || null
}

function getAssetImage(kind, entity) {
  if (!entity) return ''
  const selectedId = getSelectedImageGenId(entity)
  const selectedPath = selectedId ? getImageTaskUrl(selectedImageTask(kind, entity)) : ''
  const currentPath = normalizeAssetImagePath(entity.local_path || entity.localPath || entity.image_url || entity.imageUrl || '')
  return normalizeAssetImagePath(resolveTerminalMediaPath({
    currentPath,
    selectedGenerationId: selectedId,
    selectedPath,
    latestCompletedPath: latestCompletedImageTaskUrl(kind, entity.id),
    preferSelected: true,
  }))
}

function getCustomRefImage(refAsset) {
  const selectedId = getCustomRefImageGenId(refAsset)
  const kind = promptReferenceKind(refAsset)
  const selectedPath = selectedId
    ? getImageTaskUrl(selectedImageTask(kind, {
      ...refAsset,
      selected_image_gen_id: refAsset?.image_gen_id,
      selectedImageGenId: refAsset?.imageGenId,
    }))
    : ''
  const currentPath = normalizeAssetImagePath(refAsset?.local_path || refAsset?.localPath || refAsset?.url || '')
  return normalizeAssetImagePath(resolveTerminalMediaPath({
    currentPath,
    selectedGenerationId: selectedId,
    selectedPath,
    latestCompletedPath: latestCompletedImageTaskUrl(kind, refAsset?.id),
    preferSelected: true,
  }))
}

function getCustomRefImageGenId(refAsset) {
  return Number(refAsset?.image_gen_id || refAsset?.imageGenId || 0) || 0
}

function assetImageFailureDisplay(kind, id) {
  const raw = String(assetImageFailureMessage(kind, id) || '').trim()
  if (!raw) return ''
  const providerCode = raw.match(/"code"\s*:\s*"([^"]+)"/)?.[1]
  if (providerCode === 'InputTextSensitiveContentDetected') {
    return '最新生成失败：提示词可能触发图片服务内容安全。请减少裸露、闯入、暧昧或暴力等敏感描述后重试；当前已有图片会继续保留。'
  }
  if (/分镜拆解失败，不能继续媒体生产/.test(raw)) {
    return '旧任务被分镜状态误拦，当前已可直接重试资产图生成。'
  }
  const status = raw.match(/API error\s+(\d{3})/i)?.[1]
  const providerMessage = raw.match(/"message"\s*:\s*"([^"]+)"/)?.[1]
  if (status && !providerMessage) return `图片服务返回 ${status}，可重试或检查图片模型配置`
  const readable = (providerMessage || raw).replace(/\s+/g, ' ').trim()
  const compacted = readable.length > 140 ? `${readable.slice(0, 137)}...` : readable
  return compacted.startsWith('生成失败') ? compacted : `生成失败：${compacted}`
}

function assetImageFooterStatus(kind, id, imageUrl) {
  if (assetImageFailureMessage(kind, id)) return imageUrl ? '最新失败，当前图保留' : '失败，可重试'
  return assetImageStatusDetail(kind, id, imageUrl)
}

function characterImageFailureVisible(character) {
  const id = Number(character?.id || 0)
  if (!id || !assetImageFailureMessage('character', id)) return false
  return !isPendingCharImage(id)
}

function sceneImageFailureVisible(scene) {
  const id = Number(scene?.id || 0)
  if (!id || !assetImageFailureMessage('scene', id)) return false
  return !isPendingSceneImage(id)
}

function propImageFailureVisible(prop) {
  const id = Number(prop?.id || 0)
  if (!id || !assetImageFailureMessage('prop', id)) return false
  return !isPendingPropImage(id)
}

function assetGenerateButtonLabel(kind, id, pending, imageUrl, canceling = false) {
  if (canceling) return '停止中'
  if (pending) return '停止生成'
  if (assetImageFailureMessage(kind, id)) return imageUrl ? '重试生成' : '重试'
  return '生成'
}

function pushReferenceSource(list, seen, key, label, url) {
  const cleanUrl = normalizeAssetImagePath(url)
  if (!cleanUrl || seen.has(cleanUrl)) return
  seen.add(cleanUrl)
  list.push({ key, label, url: cleanUrl })
}

const customReferenceSources = computed(() => {
  const list = []
  const seen = new Set()
  for (const char of projectChars.value) {
    pushReferenceSource(list, seen, `char:${char.id}`, char.name || '角色', getAssetImage('character', char))
  }
  for (const scene of projectScenes.value) {
    pushReferenceSource(list, seen, `scene:${scene.id}`, sceneReferenceName(scene) || '场景', getAssetImage('scene', scene))
  }
  for (const prop of projectProps.value) {
    pushReferenceSource(list, seen, `prop:${prop.id}`, prop.name || '道具', getAssetImage('prop', prop))
  }
  for (const refAsset of customRefs.value) {
    pushReferenceSource(list, seen, `ref:${refAsset.id}`, refAsset.name || '参考', getCustomRefImage(refAsset))
  }
  return list
})

function toggleCustomRefSource(url) {
  const cleanUrl = normalizeAssetImagePath(url)
  if (!cleanUrl) return
  if (selectedCustomRefSources.value.includes(cleanUrl)) {
    selectedCustomRefSources.value = selectedCustomRefSources.value.filter(item => item !== cleanUrl)
    return
  }
  if (selectedCustomRefSources.value.length >= 6) {
    toast.warning('最多选择 6 张参考图')
    return
  }
  selectedCustomRefSources.value = [...selectedCustomRefSources.value, cleanUrl]
}

function clearCustomRefSources() {
  selectedCustomRefSources.value = []
}

function triggerCustomRefUpload() {
  customRefFileInput.value?.click?.()
}

function triggerPromptReferenceUpload() {
  if (isHistoricalGovernanceView.value || promptReferenceUploading.value) return
  promptReferenceFileInput.value?.click?.()
}

async function triggerSegmentPromptReferenceUpload() {
  if (isHistoricalGovernanceView.value || segmentPromptReferenceUploading.value) return
  if (!await ensureStoryboardLockedForProduction('添加片段参考图')) return
  segmentPromptReferenceFileInput.value?.click?.()
}

async function triggerSegmentStoryboardPromptReferenceUpload() {
  if (isHistoricalGovernanceView.value || segmentStoryboardPromptReferenceUploading.value) return
  if (!await ensureStoryboardLockedForProduction('添加片段故事板参考图')) return
  segmentStoryboardPromptReferenceFileInput.value?.click?.()
}

function appendPromptReferenceName(refName) {
  const name = compactRefText(refName)
  if (!name || promptEditor.value.kind !== 'video') return
  const token = `@${name}`
  if (String(promptEditor.value.prompt || '').includes(token)) return
  promptEditor.value.prompt = [String(promptEditor.value.prompt || '').trim(), `参考：${token}`]
    .filter(Boolean)
    .join('\n')
}

function appendSegmentPromptReferenceName(refName) {
  const name = compactRefText(refName)
  if (!name || !segmentPromptEditor.value.open) return
  const token = `@${name}`
  if (String(segmentPromptEditor.value.prompt || '').includes(token)) return
  segmentPromptEditor.value.prompt = [String(segmentPromptEditor.value.prompt || '').trim(), `参考：${token}`]
    .filter(Boolean)
    .join('\n')
}

function appendSegmentStoryboardPromptReferenceName(refName) {
  const name = compactRefText(refName)
  if (!name || !segmentStoryboardPromptEditor.value.open) return
  const token = `@${name}`
  if (String(segmentStoryboardPromptEditor.value.prompt || '').includes(token)) return
  segmentStoryboardPromptEditor.value.prompt = [String(segmentStoryboardPromptEditor.value.prompt || '').trim(), `参考：${token}`]
    .filter(Boolean)
    .join('\n')
}

async function uploadPromptReference(event) {
  if (isHistoricalGovernanceView.value) return
  const input = event?.target
  const file = input?.files?.[0]
  if (!file) return
  const storyboardId = Number(promptEditorTarget.value?.id || promptEditor.value.targetId || selectedSb.value?.id || 0)
  promptReferenceUploading.value = true
  try {
    const form = new FormData()
    form.append('file', file)
    const uploaded = await uploadAPI.image(form)
    const fallbackName = file.name.replace(/\.[^.]+$/, '') || '参考图'
    const created = await promptReferenceAPI.create({
      drama_id: dramaId,
      episode_id: epId.value,
      storyboard_id: storyboardId || undefined,
      type: 'image',
      name: fallbackName,
      description: `镜头视频参考：${fallbackName}`,
      local_path: uploaded.path,
      url: uploaded.path,
    })
    mergePromptScopedReference(created)
    appendPromptReferenceName(created?.name || fallbackName)
    toast.success('参考图已添加到当前镜头')
    await refresh()
  } catch (error) {
    toast.error(error.message || '添加参考图失败')
  } finally {
    promptReferenceUploading.value = false
    if (input) input.value = ''
  }
}

async function uploadSegmentPromptReference(event) {
  if (isHistoricalGovernanceView.value) return
  const input = event?.target
  const file = input?.files?.[0]
  if (!file) return
  const segmentId = Number(segmentPromptEditor.value.segmentId || 0)
  const segment = findSegmentById(segmentId)
  if (!segmentId || !segment || isSegmentDraft(segment)) {
    toast.warning('请先打开一个片段 Prompt')
    return
  }
  if (!await ensureStoryboardLockedForProduction('添加片段参考图')) return
  segmentPromptReferenceUploading.value = true
  try {
    const form = new FormData()
    form.append('file', file)
    const uploaded = await uploadAPI.image(form)
    const fallbackName = file.name.replace(/\.[^.]+$/, '') || '参考图'
    const created = await promptReferenceAPI.create({
      drama_id: dramaId,
      episode_id: epId.value,
      segment_id: segmentId,
      type: 'image',
      name: fallbackName,
      description: `片段视频参考：${fallbackName}`,
      local_path: uploaded.path,
      url: uploaded.path,
    })
    mergePromptScopedReference(created)
    appendSegmentPromptReferenceName(created?.name || fallbackName)
    toast.success('参考图已添加到当前片段')
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error.message || '添加片段参考图失败')
  } finally {
    segmentPromptReferenceUploading.value = false
    if (input) input.value = ''
  }
}

async function uploadSegmentStoryboardPromptReference(event) {
  if (isHistoricalGovernanceView.value) return
  const input = event?.target
  const file = input?.files?.[0]
  if (!file) return
  const segmentId = Number(segmentStoryboardPromptEditor.value.segmentId || 0)
  const segment = findSegmentById(segmentId)
  if (!segmentId || !segment || isSegmentDraft(segment)) {
    toast.warning('请先打开一个片段故事板 Prompt')
    return
  }
  if (!await ensureStoryboardLockedForProduction('添加片段故事板参考图')) return
  segmentStoryboardPromptReferenceUploading.value = true
  try {
    const form = new FormData()
    form.append('file', file)
    const uploaded = await uploadAPI.image(form)
    const fallbackName = file.name.replace(/\.[^.]+$/, '') || '参考图'
    const created = await promptReferenceAPI.create({
      drama_id: dramaId,
      episode_id: epId.value,
      segment_id: segmentId,
      type: 'image',
      name: fallbackName,
      description: `片段故事板参考：${fallbackName}`,
      local_path: uploaded.path,
      url: uploaded.path,
    })
    mergePromptScopedReference(created)
    appendSegmentStoryboardPromptReferenceName(created?.name || fallbackName)
    toast.success('参考图已添加到当前片段')
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error.message || '添加片段故事板参考图失败')
  } finally {
    segmentStoryboardPromptReferenceUploading.value = false
    if (input) input.value = ''
  }
}

async function uploadCustomReference(event) {
  if (isHistoricalGovernanceView.value) return
  const input = event?.target
  const file = input?.files?.[0]
  if (!file) return
  customRefUploading.value = true
  try {
    const form = new FormData()
    form.append('file', file)
    const uploaded = await uploadAPI.image(form)
    await customReferenceAPI.create({
      drama_id: dramaId,
      episode_id: epId.value,
      category: 'custom_reference',
      type: 'image',
      name: customRefDraft.value.name.trim() || file.name.replace(/\.[^.]+$/, '') || '自定义参考',
      description: customRefDraft.value.prompt.trim(),
      local_path: uploaded.path,
      url: uploaded.path,
    })
    toast.success('自定义参考已上传')
    customRefDraft.value.name = ''
    await refresh()
  } catch (error) {
    toast.error(error.message || '上传自定义参考失败')
  } finally {
    customRefUploading.value = false
    if (input) input.value = ''
  }
}

async function createCustomReferenceShell() {
  const name = customRefDraft.value.name.trim() || '自定义参考'
  return await customReferenceAPI.create({
    drama_id: dramaId,
    episode_id: epId.value,
    category: 'custom_reference',
    type: 'image',
    name,
    description: customRefDraft.value.prompt.trim(),
  })
}

function customReferenceScopePayload(refAsset) {
  const episodeId = Number(refAsset?.episode_id || refAsset?.episodeId || epId.value || 0)
  const storyboardId = Number(refAsset?.storyboard_id || refAsset?.storyboardId || 0)
  const segmentId = Number(refAsset?.segment_id || refAsset?.segmentId || 0)
  const customRepairShotId = Number(refAsset?.custom_repair_shot_id || refAsset?.customRepairShotId || 0)
  return {
    episode_id: episodeId || undefined,
    storyboard_id: storyboardId || undefined,
    segment_id: segmentId || undefined,
    custom_repair_shot_id: customRepairShotId || undefined,
  }
}

function customReferenceAPIFor(refAsset) {
  return promptReferenceKind(refAsset) === 'prompt_reference' ? promptReferenceAPI : customReferenceAPI
}

async function generateCustomReference() {
  if (isHistoricalGovernanceView.value || customRefGenerating.value) return
  const prompt = customRefDraft.value.prompt.trim()
  if (!prompt) {
    toast.warning('请先填写生成 Prompt')
    return
  }
  if (!await confirmExternalAiCall('生成自定义参考图')) return
  customRefGenerating.value = true
  try {
    const asset = await createCustomReferenceShell()
    await customReferenceAPI.generateImage(asset.id, {
      ...customReferenceScopePayload(asset),
      prompt,
      size: imageSize.value,
      quality: imageQualityForRequest.value,
      config_id: activeImageConfigId.value,
      reference_images: selectedCustomRefSources.value,
    })
    toast.success('自定义参考生成中')
    customRefDraft.value.name = ''
    customRefDraft.value.prompt = ''
    selectedCustomRefSources.value = []
    await refresh()
  } catch (error) {
    toast.error(error.message || '自定义参考生成失败')
  } finally {
    customRefGenerating.value = false
  }
}

async function regenerateCustomReference(refAsset) {
  if (isHistoricalGovernanceView.value || customRefGenerating.value) return
  const prompt = customRefDraft.value.prompt.trim()
  if (!prompt) {
    toast.warning('请先在上方填写生成 Prompt')
    return
  }
  if (!await confirmExternalAiCall('重生成自定义参考图', `将重新提交「${refAsset?.name || '自定义参考'}」的图片生成任务。`)) return
  customRefGenerating.value = true
  try {
    await customReferenceAPIFor(refAsset).generateImage(refAsset.id, {
      prompt,
      size: imageSize.value,
      quality: imageQualityForRequest.value,
      config_id: activeImageConfigId.value,
      reference_images: selectedCustomRefSources.value,
    })
    toast.success('自定义参考重生成中')
    await refresh()
  } catch (error) {
    toast.error(error.message || '自定义参考重生成失败')
  } finally {
    customRefGenerating.value = false
  }
}

async function updateCustomReference(refAsset, patch) {
  if (isHistoricalGovernanceView.value) return
  const name = patch.name !== undefined ? compactRefText(patch.name) : undefined
  if (name !== undefined && (!name || name === refAsset.name)) return
  const previous = { ...refAsset }
  if (name !== undefined) refAsset.name = name
  try {
    await customReferenceAPIFor(refAsset).update(refAsset.id, name !== undefined ? { name } : patch)
  } catch (error) {
    Object.assign(refAsset, previous)
    toast.error(error.message || '自定义参考更新失败')
  }
}

function stageAssetDisplayName(kind, item) {
  if (kind === 'scene') return item?.location || item?.name || '场景'
  if (kind === 'prop') return item?.name || '道具'
  return item?.name || '角色'
}

function stageAssetKindLabel(kind) {
  if (kind === 'scene') return '场景'
  if (kind === 'prop') return '道具'
  return '角色'
}

async function resolvePendingAssetConflict(kind, asset, action) {
  if (isHistoricalGovernanceView.value || !asset?.id || !epId.value) return
  const conflict = pendingAssetFirstConflict(asset)
  if (!conflict) {
    toast.warning('这张资产卡当前没有待定冲突')
    return
  }
  const label = stageAssetKindLabel(kind)
  const assetName = stageAssetDisplayName(kind, asset)
  const candidateName = String(conflict?.candidate_name || conflict?.candidateName || '').trim()
  const message = action === 'keep_existing'
    ? `确认把「${candidateName || assetName}」当作已有${label}「${assetName}」的别名继续使用吗？`
    : `确认把「${candidateName || assetName}」拆成新的${label}资产卡吗？系统会保留已有内容，不会自动重跑分镜或视频。`
  const confirmLabel = action === 'keep_existing' ? '仍然用已有资产' : '拆成新资产'
  const confirmed = await dialogConfirm({
    title: `${confirmLabel}？`,
    message,
    detail: action === 'keep_existing'
      ? '确认后会清掉当前集待定，并把这个近名记录为已有资产的别名。'
      : '确认后会创建一张新资产卡；如果旧资产已经被现有分镜引用，系统会保留旧引用，避免下游突然断掉。',
    confirmLabel,
    cancelLabel: '取消',
  })
  if (!confirmed) return

  const key = pendingAssetKey(kind, asset)
  pendingAssetActionKey.value = key
  try {
    const result = await assetGovernanceAPI.resolvePendingConflict(epId.value, {
      drama_id: dramaId,
      kind,
      legacy_id: Number(asset.id),
      candidate_name: candidateName,
      action,
    })
    if (action === 'keep_existing') {
      toast.success('已按已有资产处理，并清除当前集待定')
    } else if (result?.retained_existing_binding) {
      toast.success('已拆成新资产；已有分镜仍保留旧资产引用，避免下游断链')
    } else {
      toast.success('已拆成新资产')
    }
    await refreshWorkbenchData()
  } catch (error) {
    toast.error(error?.message || `${confirmLabel}失败`)
  } finally {
    pendingAssetActionKey.value = ''
  }
}

async function removeStageAsset(kind, item) {
  if (isHistoricalGovernanceView.value || !item?.id) return
  const label = stageAssetKindLabel(kind)
  const name = stageAssetDisplayName(kind, item)
  const confirmed = await dialogConfirm({
    title: `移除${label}？`,
    message: `只会从当前集移除「${name}」关联，不会删除全剧资产，也不会删除已经生成或上传的图片文件。`,
    confirmLabel: '确认移除',
    cancelLabel: '取消',
    destructive: true,
  })
  if (!confirmed) return
  try {
    if (kind === 'character') await characterAPI.unlinkFromEpisode(item.id, epId.value)
    else if (kind === 'scene') await sceneAPI.unlinkFromEpisode(item.id, epId.value)
    else if (kind === 'prop') await propAPI.unlinkFromEpisode(item.id, epId.value)
    else return
    toast.success(`${label}已移除`)
    await refresh()
  } catch (error) {
    toast.error(error.message || `${label}移除失败`)
  }
}

async function removeCustomReference(refAsset) {
  if (isHistoricalGovernanceView.value) return
  const confirmed = await dialogConfirm({
    title: '移除自定义参考？',
    message: `只会从当前项目移除「${refAsset?.name || '自定义参考'}」记录，不会删除已经生成或上传的图片文件。`,
    confirmLabel: '确认移除',
    cancelLabel: '取消',
    destructive: true,
  })
  if (!confirmed) return
  try {
    await customReferenceAPIFor(refAsset).delete(refAsset.id)
    toast.success('自定义参考已移除')
    await refresh()
  } catch (error) {
    toast.error(error.message || '移除自定义参考失败')
  }
}

function customRefLatestTask(refAsset) {
  return imageTaskHistory(promptReferenceKind(refAsset), refAsset.id)[0] || null
}

function isCustomRefPending(refAsset) {
  return isGenerationPending(getImageTaskStatus(customRefLatestTask(refAsset)))
}

function customRefStatusText(refAsset) {
  if (getCustomRefImage(refAsset)) return '已保存'
  if (isCustomRefPending(refAsset)) return '生成中'
  if (isGenerationFailed(getImageTaskStatus(customRefLatestTask(refAsset)))) return '失败'
  return '待生成'
}

function customRefBadgeClass(refAsset) {
  if (getCustomRefImage(refAsset)) return 'is-ready'
  if (isCustomRefPending(refAsset)) return 'is-pending'
  if (isGenerationFailed(getImageTaskStatus(customRefLatestTask(refAsset)))) return 'is-failed'
  return ''
}

function canUseCustomRefHistoryTask(task, refAsset) {
  return canSelectImageHistoryTask(task) && getImageTaskId(task) !== getCustomRefImageGenId(refAsset)
}

function customRefHistoryActionTitle(task, refAsset) {
  const title = getImageHistoryTaskTitle(task)
  if (!isHistoricalGovernanceView.value && canUseCustomRefHistoryTask(task, refAsset)) {
    return `${title} · 点击切换为当前参考图`
  }
  if (getImageTaskId(task) === getCustomRefImageGenId(refAsset)) {
    return `${title} · 当前使用版本`
  }
  return title
}

function applyCustomRefHistory(refAsset, task) {
  if (!refAsset || !canApplyImageHistoryTask(task)) return
  const generationId = getImageTaskId(task)
  const imagePath = normalizeAssetImagePath(getImageTaskUrl(task))
  refAsset.image_gen_id = generationId
  refAsset.imageGenId = generationId
  refAsset.local_path = imagePath
  refAsset.localPath = imagePath
  refAsset.url = imagePath
}

async function previewAndSelectCustomRefHistory(refAsset, task) {
  const shouldPersist = !isHistoricalGovernanceView.value && canUseCustomRefHistoryTask(task, refAsset)
  applyCustomRefHistory(refAsset, task)
  if (!shouldPersist) return
  await selectCustomRefHistory(refAsset, task)
}

async function selectCustomRefHistory(refAsset, task) {
  const id = getImageTaskId(task)
  if (!id) return
  try {
    await customReferenceAPIFor(refAsset).applyGeneration(refAsset.id, id, customReferenceScopePayload(refAsset))
    toast.success(`已切换自定义参考 #${id}`)
    await refresh()
  } catch (error) {
    toast.error(error.message || '切换自定义参考失败')
    await refresh()
  }
}

const assetEditor = ref({
  open: false,
  kind: '',
  targetId: 0,
})
const assetEditorDraft = ref({
  name: '',
  role: '',
  time: '',
  type: '',
  description: '',
  prompt: '',
  isGlobal: false,
})
const assetEditorFileInput = ref(null)
const assetEditorUploading = ref(false)
const assetEditorDragActive = ref(false)
const assetEditorDragDepth = ref(0)
const assetEditorGenerating = ref(false)
const assetEditorSaving = ref(false)
const assetImageCancelingKeys = ref([])
const assetEditorVersionLabelDraft = ref('')
const assetEditorVersionLabelSaving = ref(false)

const assetEditorTarget = computed(() => {
  if (assetEditor.value.kind === 'character') return chars.value.find(item => item.id === assetEditor.value.targetId) || null
  if (assetEditor.value.kind === 'scene') return scenes.value.find(item => item.id === assetEditor.value.targetId) || null
  if (assetEditor.value.kind === 'prop') return propsList.value.find(item => item.id === assetEditor.value.targetId) || null
  if (assetEditor.value.kind === 'custom_reference') return customRefs.value.find(item => item.id === assetEditor.value.targetId) || null
  return null
})

const assetEditorKindLabel = computed(() => {
  const map = { character: '角色', scene: '场景', prop: '道具', custom_reference: '自定义参考' }
  return map[assetEditor.value.kind] || '资产'
})

const assetEditorTitle = computed(() => {
  const target = assetEditorTarget.value
  const name = assetEditor.value.kind === 'scene'
    ? target?.location
    : target?.name
  return `编辑${assetEditorKindLabel.value}${name ? ` · ${name}` : ''}`
})

const assetEditorCanSwitchScope = computed(() => ['character', 'scene', 'prop'].includes(assetEditor.value.kind))
const assetEditorDescriptionLabel = computed(() => {
  if (assetEditor.value.kind === 'character') return '角色描述'
  if (assetEditor.value.kind === 'scene') return '场景描述'
  if (assetEditor.value.kind === 'prop') return '外观 / 用途'
  return '参考说明'
})
const assetEditorVoiceLabel = computed(() => {
  const target = assetEditorTarget.value
  const voice = target?.voice_style || target?.voiceStyle
  const provider = target?.voice_provider || target?.voiceProvider
  return voice ? `当前音色：${voice}${provider ? ` (${provider})` : ''}` : '尚未分配音色'
})
const assetEditorImage = computed(() => {
  const target = assetEditorTarget.value
  if (!target) return ''
  if (assetEditor.value.kind === 'custom_reference') return getCustomRefImage(target)
  return getAssetImage(assetEditor.value.kind, target)
})
const assetEditorHistory = computed(() => {
  const target = assetEditorTarget.value
  if (!target?.id) return []
  if (assetEditor.value.kind === 'custom_reference') return visibleImageTaskHistory('custom_reference', target.id)
  return visibleImageTaskHistory(assetEditor.value.kind, target.id)
})
const assetEditorSelectedImageGenId = computed(() => {
  const target = assetEditorTarget.value
  if (!target) return 0
  return assetEditor.value.kind === 'custom_reference'
    ? getCustomRefImageGenId(target)
    : getSelectedImageGenId(target)
})
const assetEditorSelectedTask = computed(() => {
  const history = assetEditorHistory.value
  if (!history.length) return null
  const selectedId = assetEditorSelectedImageGenId.value
  return (selectedId ? history.find(task => getImageTaskId(task) === selectedId) : null) || history[0] || null
})
const assetEditorGenerationPrompt = computed(() => (
  assetEditorDraft.value.prompt
    || assetEditorDraft.value.description
    || assetEditorDraft.value.name
    || ''
).trim())
const assetEditorImagePending = computed(() => {
  const targetId = Number(assetEditorTarget.value?.id || 0)
  if (!targetId) return false
  if (assetEditor.value.kind === 'character') return isPendingCharImage(targetId)
  if (assetEditor.value.kind === 'scene') return isPendingSceneImage(targetId)
  if (assetEditor.value.kind === 'prop') return isPendingPropImage(targetId)
  return isGenerationPending(getImageTaskStatus(assetEditorSelectedTask.value))
})
const assetEditorCancelingImage = computed(() => isCancelingAssetImage(assetEditor.value.kind, assetEditorTarget.value?.id))
const assetEditorGenerateBusy = computed(() => assetEditorGenerating.value)

watch(
  () => [assetEditor.value.open, assetEditor.value.kind, assetEditor.value.targetId, getImageTaskId(assetEditorSelectedTask.value)],
  () => {
    assetEditorVersionLabelDraft.value = getImageTaskLabel(assetEditorSelectedTask.value)
  },
  { immediate: true },
)

function openAssetEditor(kind, target) {
  if (!target) return
  const sceneFallback = [target.location, target.time].filter(Boolean).join('；')
  const sceneDescription = firstUserFacingAssetPrompt(target.description, target.prompt, sceneFallback, target.location)
  const scenePrompt = firstUserFacingAssetPrompt(target.prompt, target.description, sceneFallback, target.location)
  assetEditor.value = { open: true, kind, targetId: target.id }
  assetEditorDraft.value = {
    name: kind === 'scene' ? (target.location || '') : (target.name || ''),
    role: target.role || '',
    time: target.time || '',
    type: target.type || '',
    description: kind === 'scene'
      ? sceneDescription
      : (target.description || ''),
    prompt: kind === 'character'
      ? (target.image_prompt || target.imagePrompt || [target.appearance, target.description, target.personality].filter(Boolean).join('；'))
      : kind === 'scene'
        ? scenePrompt
      : kind === 'prop'
          ? (target.prompt || target.description || '')
          : (target.description || ''),
    isGlobal: isGlobalAsset(target),
  }
}

function closeAssetEditor() {
  assetEditor.value = { open: false, kind: '', targetId: 0 }
  resetAssetEditorDragState()
}

function setAssetImagePending(kind, id, pending) {
  const target = Number(id || 0)
  if (!target) return
  const setPending = (listRef) => {
    if (pending) {
      if (!listRef.value.includes(target)) listRef.value.push(target)
    } else {
      listRef.value = listRef.value.filter(item => item !== target)
    }
  }
  if (kind === 'character') setPending(pendingCharImageIds)
  else if (kind === 'scene') setPending(pendingSceneImageIds)
  else if (kind === 'prop') setPending(pendingPropImageIds)
}

function assetImageActionKey(kind, id) {
  return `${kind || 'asset'}:${Number(id || 0)}`
}

function pendingAssetImageTask(kind, id) {
  const target = Number(id || 0)
  if (!target) return null
  return imageTaskHistory(kind, target)
    .find(task => isGenerationPending(getImageTaskStatus(task))) || null
}

function isCancelingAssetImage(kind, id) {
  return assetImageCancelingKeys.value.includes(assetImageActionKey(kind, id))
}

function setCancelingAssetImage(kind, id, canceling) {
  const key = assetImageActionKey(kind, id)
  if (canceling) {
    if (!assetImageCancelingKeys.value.includes(key)) assetImageCancelingKeys.value.push(key)
    return
  }
  assetImageCancelingKeys.value = assetImageCancelingKeys.value.filter(item => item !== key)
}

async function cancelAssetImage(kind, id) {
  const target = Number(id || 0)
  const task = pendingAssetImageTask(kind, target)
  const generationId = getImageTaskId(task)
  if (!target || !generationId || isCancelingAssetImage(kind, target)) return
  setCancelingAssetImage(kind, target, true)
  try {
    await imageAPI.cancel(generationId)
    setAssetImagePending(kind, target, false)
    toast.success('已停止图片生成')
    await refresh()
  } catch (error) {
    toast.error(error.message || '停止图片生成失败')
    await refresh()
  } finally {
    setCancelingAssetImage(kind, target, false)
  }
}

function pollAssetEditorImageGeneration(kind, id) {
  const target = Number(id || 0)
  if (!target || !['character', 'scene', 'prop'].includes(kind)) return
  startPagePolling(async () => {
    await refresh()
    if (assetEditor.value.open && assetEditor.value.kind === kind && Number(assetEditor.value.targetId) === target) {
      return !assetEditorImagePending.value
    }
    if (kind === 'character') return !isPendingCharImage(target)
    if (kind === 'scene') return !isPendingSceneImage(target)
    if (kind === 'prop') return !isPendingPropImage(target)
    return true
  }, { attempts: 24, delay: 5000 })
}

function buildAssetEditorPayload(imagePath = '') {
  const kind = assetEditor.value.kind
  const payload = {}
  if (kind === 'character') {
    payload.name = compactRefText(assetEditorDraft.value.name)
    payload.role = assetEditorDraft.value.role
    payload.description = assetEditorDraft.value.description
    payload.image_prompt = assetEditorDraft.value.prompt
    payload.is_global = assetEditorDraft.value.isGlobal
    if (imagePath) {
      payload.image_url = imagePath
      payload.local_path = imagePath
    }
  } else if (kind === 'scene') {
    payload.location = compactRefText(assetEditorDraft.value.name)
    payload.time = assetEditorDraft.value.time
    payload.description = assetEditorDraft.value.description
    payload.prompt = assetEditorDraft.value.prompt || assetEditorDraft.value.description
    payload.is_global = assetEditorDraft.value.isGlobal
    if (imagePath) {
      payload.image_url = imagePath
      payload.local_path = imagePath
    }
  } else if (kind === 'prop') {
    payload.name = compactRefText(assetEditorDraft.value.name)
    payload.type = assetEditorDraft.value.type
    payload.description = assetEditorDraft.value.description
    payload.prompt = assetEditorDraft.value.prompt || assetEditorDraft.value.description
    payload.is_global = assetEditorDraft.value.isGlobal
    if (imagePath) {
      payload.image_url = imagePath
      payload.local_path = imagePath
    }
  } else {
    payload.name = compactRefText(assetEditorDraft.value.name)
    payload.description = assetEditorDraft.value.description || assetEditorDraft.value.prompt
    if (imagePath) {
      payload.url = imagePath
      payload.local_path = imagePath
    }
  }
  return payload
}

async function saveAssetEditor(imagePath = '', options = {}) {
  if (isHistoricalGovernanceView.value || !assetEditorTarget.value) return false
  assetEditorSaving.value = true
  try {
    const id = assetEditorTarget.value.id
    const payload = buildAssetEditorPayload(imagePath)
    if (assetEditor.value.kind === 'character') await characterAPI.update(id, payload)
    else if (assetEditor.value.kind === 'scene') await sceneAPI.update(id, payload)
    else if (assetEditor.value.kind === 'prop') await propAPI.update(id, payload)
    else await customReferenceAPI.update(id, payload)
    if (!options.silent) toast.success('资产已保存')
    if (!options.skipRefresh) await refresh()
    return true
  } catch (error) {
    toast.error(error.message || '资产保存失败')
    return false
  } finally {
    assetEditorSaving.value = false
  }
}

function triggerAssetEditorUpload() {
  assetEditorFileInput.value?.click?.()
}

function isAcceptedAssetEditorImage(file) {
  if (!file) return false
  const type = String(file.type || '').toLowerCase()
  if (['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'].includes(type)) return true
  return /\.(png|jpe?g|webp|gif)$/i.test(String(file.name || ''))
}

function updateAssetEditorDropEffect(event, enabled = true) {
  if (!event?.dataTransfer) return
  event.dataTransfer.dropEffect = enabled && !assetEditorUploading.value ? 'copy' : 'none'
}

function resetAssetEditorDragState() {
  assetEditorDragDepth.value = 0
  assetEditorDragActive.value = false
}

function onAssetEditorDragEnter(event) {
  const enabled = !isHistoricalGovernanceView.value && !!assetEditorTarget.value
  updateAssetEditorDropEffect(event, enabled)
  if (!enabled) return
  assetEditorDragDepth.value += 1
  assetEditorDragActive.value = true
}

function onAssetEditorDragOver(event) {
  const enabled = !isHistoricalGovernanceView.value && !!assetEditorTarget.value
  updateAssetEditorDropEffect(event, enabled)
  if (enabled) assetEditorDragActive.value = true
}

function onAssetEditorDragLeave() {
  assetEditorDragDepth.value = Math.max(0, assetEditorDragDepth.value - 1)
  if (assetEditorDragDepth.value === 0) assetEditorDragActive.value = false
}

async function onAssetEditorDrop(event) {
  resetAssetEditorDragState()
  if (isHistoricalGovernanceView.value || !assetEditorTarget.value || assetEditorUploading.value) return
  const files = Array.from(event?.dataTransfer?.files || [])
  const file = files.find(isAcceptedAssetEditorImage)
  if (!file) {
    toast.warning('请拖入 PNG / JPG / WebP / GIF 图片')
    return
  }
  await uploadAssetEditorFile(file)
}

async function uploadAssetEditorFile(file, options = {}) {
  if (isHistoricalGovernanceView.value || !assetEditorTarget.value || assetEditorUploading.value) return false
  if (!isAcceptedAssetEditorImage(file)) {
    toast.warning('请上传 PNG / JPG / WebP / GIF 图片')
    return false
  }
  assetEditorUploading.value = true
  try {
    const form = new FormData()
    form.append('file', file)
    const uploaded = await uploadAPI.image(form)
    const saved = await saveAssetEditor(uploaded.path, { silent: true })
    if (saved) toast.success(options.successMessage || '资产图片已上传')
    return !!saved
  } catch (error) {
    toast.error(error.message || '资产图片上传失败')
    return false
  } finally {
    assetEditorUploading.value = false
  }
}

async function uploadAssetEditorImage(event) {
  const input = event?.target
  const file = input?.files?.[0]
  if (!file) return
  try {
    await uploadAssetEditorFile(file)
  } finally {
    if (input) input.value = ''
  }
}

async function cancelAssetEditorImageGeneration() {
  if (isHistoricalGovernanceView.value || !assetEditorTarget.value || !assetEditorImagePending.value) return
  await cancelAssetImage(assetEditor.value.kind, assetEditorTarget.value.id)
}

async function generateAssetEditorImage() {
  if (isHistoricalGovernanceView.value || !assetEditorTarget.value || assetEditorGenerateBusy.value || assetEditorImagePending.value) return
  if (!assetEditorGenerationPrompt.value) return
  if (!await confirmExternalAiCall(`生成${assetEditorKindLabel.value}图片`)) return
  const saved = await saveAssetEditor('', { silent: true, skipRefresh: true })
  if (!saved) return
  assetEditorGenerating.value = true
  const kind = assetEditor.value.kind
  const id = assetEditorTarget.value.id
  setAssetImagePending(kind, id, true)
  try {
    if (kind === 'character') {
      await characterAPI.generateImage(id, epId.value, undefined, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value)
    } else if (kind === 'scene') {
      await sceneAPI.generateImage(id, epId.value, undefined, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value)
    } else if (kind === 'prop') {
      await propAPI.generateImage(id, epId.value, undefined, imageSize.value, activeImageConfigId.value, imageQualityForRequest.value)
    } else {
      await customReferenceAPI.generateImage(id, {
        ...customReferenceScopePayload(assetEditorTarget.value),
        size: imageSize.value,
        quality: imageQualityForRequest.value,
        config_id: activeImageConfigId.value,
        reference_images: selectedCustomRefSources.value,
      })
    }
    toast.success('资产图片生成中')
    await refresh()
    pollAssetEditorImageGeneration(kind, id)
  } catch (error) {
    setAssetImagePending(kind, id, false)
    toast.error(error.message || '资产图片生成失败')
  } finally {
    assetEditorGenerating.value = false
  }
}

async function saveAssetEditorVersionLabel() {
  if (isHistoricalGovernanceView.value || assetEditorVersionLabelSaving.value) return
  const task = assetEditorSelectedTask.value
  const id = getImageTaskId(task)
  if (!id) return
  const nextLabel = assetEditorVersionLabelDraft.value.trim().slice(0, 80)
  if (nextLabel === getImageTaskLabel(task)) return
  assetEditorVersionLabelSaving.value = true
  try {
    const updated = await imageAPI.update(id, { label: nextLabel || null })
    const savedLabel = String(updated?.label || '').trim()
    if (task) task.label = savedLabel
    assetEditorVersionLabelDraft.value = savedLabel
    toast.success(nextLabel ? '图片版本名已保存' : '图片版本名已清空')
    await refresh()
  } catch (error) {
    assetEditorVersionLabelDraft.value = getImageTaskLabel(task)
    toast.error(error.message || '图片版本名保存失败')
  } finally {
    assetEditorVersionLabelSaving.value = false
  }
}

function canUseAssetEditorHistoryTask(task) {
  return canSelectImageHistoryTask(task) && getImageTaskId(task) !== assetEditorSelectedImageGenId.value
}

function assetEditorHistoryActionTitle(task) {
  const title = getImageHistoryTaskTitle(task)
  if (!isHistoricalGovernanceView.value && canUseAssetEditorHistoryTask(task)) {
    return `${title} · 点击切换为当前图`
  }
  if (getImageTaskId(task) === assetEditorSelectedImageGenId.value) {
    return `${title} · 当前使用版本`
  }
  return title
}

async function previewAndSelectAssetEditorHistory(task) {
  const shouldPersist = !isHistoricalGovernanceView.value && canUseAssetEditorHistoryTask(task)
  const target = assetEditorTarget.value
  if (assetEditor.value.kind === 'custom_reference') {
    applyCustomRefHistory(target, task)
  } else {
    applyImageHistoryToEntity(target, task)
  }
  if (!shouldPersist) return
  await selectAssetEditorHistory(task)
}

async function selectAssetEditorHistory(task) {
  const target = assetEditorTarget.value
  if (!target) return
  if (assetEditor.value.kind === 'custom_reference') {
    await selectCustomRefHistory(target, task)
  } else {
    await selectImageHistory(task)
  }
}

// Production step helpers
function prodStepDone(id) {
  if (id === 'chars') return hasExtractedAssets.value && (visualCharTotal.value === 0 || charImgCount.value === visualCharTotal.value)
  if (id === 'scenes') return hasExtractedAssets.value && (scenes.value.length === 0 || sceneImgCount.value === scenes.value.length)
  if (id === 'props') return hasExtractedAssets.value && (propsList.value.length === 0 || propAssetImgCount.value === propsList.value.length)
  if (id === 'refs') return customRefs.value.length === 0 || customRefImgCount.value === customRefs.value.length
  if (id === 'dubbing') return dubbingDone.value
  if (id === 'sound') return sbs.value.length > 0
  if (id === 'shots') return segments.value.length > 0
  if (id === 'videos') return segmentReviewDone.value || videosDone.value
  if (id === 'shotVideos') return videosDone.value
  if (id === 'shotRepair') return videosDone.value
  if (id === 'compose') return composeDone.value
  return false
}
const canExport = computed(() => !mediaProductionBlocked.value && !!sbs.value.length && composedCount.value === sbs.value.length && missingCustomShotVideoCount.value === 0)
const exportReadyHint = computed(() => {
  if (mediaProductionBlocked.value) return mediaProductionBlockedReason.value
  if (!sbs.value.length) return '请先完成分镜和制作流程'
  if (canExport.value) return `将 ${composedCount.value} 个合成镜头和 ${customShotVideoCount.value} 个自定义镜头拼接为完整视频`
  if (missingStoryboardVideoCount.value > 0) return `片段视频可用于审片和查漏补缺；合成导出还需要单镜头视频，当前 ${storyboardVideoCount.value}/${sbs.value.length} 个镜头已有视频`
  if (missingCustomShotVideoCount.value > 0) return `还有 ${missingCustomShotVideoCount.value} 个自定义镜头未生成视频，生成后会追加参与最终拼接`
  return `需全部镜头完成配音字幕合成后才能拼接，当前 ${composedCount.value}/${sbs.value.length} 已合成`
})
function isExportingStage(stage) {
  return exportingStage.value === stage
}

function saveDownloadedBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename || 'huobao_assets.zip'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

async function downloadStageAssets(stage) {
  if (!epId.value || exportingStage.value) return
  if (!ensureMediaProductionAllowed()) return
  exportingStage.value = stage
  try {
    const result = await exportAPI.stageAssets(epId.value, stage, currentStoryboardVersionId.value)
    saveDownloadedBlob(result.blob, result.filename)
    toast.success(`已导出 ${result.fileCount || 0} 个素材`)
  } catch (error) {
    toast.error(error.message || '导出失败')
  } finally {
    exportingStage.value = ''
  }
}

const latestStoryboardVersionNumber = computed(() => {
  const latest = storyboardVersions.value[storyboardVersions.value.length - 1]
  return Number(latest?.version_number || latest?.versionNumber || 0) || null
})
const primaryActionLabel = computed(() => {
  if (isHistoricalGovernanceView.value) return '切到最新版本'
  if (mergeUrl.value) return '查看成片'
  if (canExport.value) return '进入导出'
  return sbs.value.length ? '继续制作' : '开始制作'
})

function resolveVideoContinueTab() {
  if (!segments.value.length) return 'shots'
  if (!segmentReviewDone.value) return 'videos'
  if (!videosDone.value) return 'shotVideos'
  if (!dubbingStageDone.value) return 'dubbing'
  if (!composeDone.value) return 'compose'
  return 'compose'
}

function firstIncompleteAssetTab() {
  if (visualCharTotal.value > 0 && charImgCount.value < visualCharTotal.value) return 'chars'
  if (scenes.value.length > 0 && sceneImgCount.value < scenes.value.length) return 'scenes'
  if (propsList.value.length > 0 && propAssetImgCount.value < propsList.value.length) return 'props'
  return ''
}

function openAssetWorkspace() {
  panel.value = 'production'
  prodTab.value = firstIncompleteAssetTab() || 'chars'
}

function openVideoWorkspace() {
  panel.value = 'production'
  prodTab.value = resolveVideoContinueTab()
}

function goToSegmentGrouping() {
  panel.value = 'script'
  setScriptStepManually(4)
  storyboardViewMode.value = 'grouping'
}

function openScriptContinueStage() {
  panel.value = 'script'
  if (!rawContent.value) {
    setScriptStepManually(0)
    return
  }
  if (!scriptContent.value) {
    setScriptStepManually(1)
    return
  }
  if (!hasExtractedAssets.value) {
    setScriptStepManually(2)
    return
  }
  setScriptStepManually(4)
}

async function openContinueStage() {
  if (isHistoricalGovernanceView.value) {
    const latestVersionNumber = latestStoryboardVersionNumber.value
    if (latestVersionNumber) {
      await switchStoryboardVersion(latestVersionNumber)
      return
    }
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (mergeUrl.value || canExport.value) {
    panel.value = 'export'
    return
  }
  const missingAssetTab = firstIncompleteAssetTab()
  if (missingAssetTab) {
    panel.value = 'production'
    prodTab.value = missingAssetTab
    return
  }
  if (sbs.value.length) {
    panel.value = 'production'
    prodTab.value = resolveVideoContinueTab()
    return
  }
  if (hasExtractedAssets.value || visualCharTotal.value || scenes.value.length || propsList.value.length) {
    openScriptContinueStage()
    return
  }
  openScriptContinueStage()
}

async function goNextProd() {
  if (nextMainProdTab.value) {
    await switchProdTab(nextMainProdTab.value.id)
    return
  }
  panel.value = 'export'
}

function goPrevProd() {
  if (prevMainProdTab.value) prodTab.value = prevMainProdTab.value.id
}

const charImgCount = computed(() => visualChars.value.filter(c => getAssetImage('character', c)).length)
const sceneImgCount = computed(() => scenes.value.filter(s => getAssetImage('scene', s)).length)
const propAssetImgCount = computed(() => propsList.value.filter(p => getAssetImage('prop', p)).length)
const customRefImgCount = computed(() => customRefs.value.filter(refAsset => getCustomRefImage(refAsset)).length)
const ttsEligibleCount = computed(() => sbs.value.filter(s => hasDialogue(s)).length)
const ttsGeneratedCount = computed(() => sbs.value.filter(s => hasDialogue(s) && hasTTS(s)).length)
const soundDesignedCount = computed(() => sbs.value.filter(sb => hasSoundDesign(sb)).length)
const shotImgCount = computed(() => sbs.value.filter(s => hasStoryboardImage(s)).length)
const visualCharTotal = computed(() => visualChars.value.length)

function storyboardDisplayNumber(sb, index = -1) {
  const currentIndex = Number.isInteger(index) && index >= 0
    ? index
    : sbs.value.findIndex(item => Number(item.id) === Number(sb?.id))
  const number = currentIndex >= 0
    ? currentIndex + 1
    : Number(sb?.storyboard_number || sb?.storyboardNumber || sb?.id || 0)
  return String(number || 0).padStart(2, '0')
}

function storyboardContextTitle(sb, index = -1) {
  const title = String(sb?.title || '').trim() || '未命名分镜'
  return `镜头 #${storyboardDisplayNumber(sb, index)} · ${title}`
}

function storyboardImageViewerTitle(sb, index = -1) {
  return `${storyboardContextTitle(sb, index)} 故事板图`
}

const hasExtractedAssets = computed(() => chars.value.length > 0 || scenes.value.length > 0 || propsList.value.length > 0)
const voiceAssignmentDone = computed(() => hasExtractedAssets.value && (chars.value.length === 0 || charsVoiced.value === chars.value.length))
const dubbingDone = computed(() => sbs.value.length > 0 && ttsEligibleCount.value > 0 && ttsGeneratedCount.value === ttsEligibleCount.value)
const dubbingStageDone = computed(() => sbs.value.length > 0 && (ttsEligibleCount.value === 0 || dubbingDone.value))
const shotFramesDone = computed(() => sbs.value.length > 0 && shotImgCount.value === sbs.value.length)
const segmentVideoCount = computed(() => segments.value.filter(hasSegmentVideo).length)
const segmentReviewDone = computed(() => segments.value.length > 0 && segmentVideoCount.value === segments.value.length)
const customShotItems = computed(() => customRepairShots.value.map(decorateCustomRepairShot))
const finalShotItems = computed(() => [...sbs.value, ...customShotItems.value])
const customShotVideoCount = computed(() => customShotItems.value.filter(hasFinalShotVideo).length)
const storyboardVideoCount = computed(() => sbs.value.filter(hasVid).length)
const finalShotCount = computed(() => finalShotItems.value.length)
const finalShotVideoCount = computed(() => finalShotItems.value.filter(hasFinalShotVideo).length)
const missingStoryboardVideoCount = computed(() => Math.max(0, sbs.value.length - storyboardVideoCount.value))
const missingCustomShotVideoCount = computed(() => Math.max(0, customShotItems.value.length - customShotVideoCount.value))
const missingFinalShotVideoCount = computed(() => Math.max(0, finalShotCount.value - finalShotVideoCount.value))
const videosDone = computed(() => sbs.value.length > 0 && storyboardVideoCount.value === sbs.value.length && missingCustomShotVideoCount.value === 0)
const composeDone = computed(() => storyboardVideoCount.value === sbs.value.length && composedCount.value === sbs.value.length)
const dubbingStageSatisfied = computed(() => (!!sbs.value.length && !!scriptContent.value) || dubbingStageDone.value || shotFramesDone.value || videosDone.value || composeDone.value || !!mergeUrl.value)

const prodTabDefs = computed(() => [
  { id: 'chars', label: '角色形象', icon: Users, badge: visualCharTotal.value ? `${charImgCount.value}/${visualCharTotal.value}` : '' },
  { id: 'scenes', label: '场景图片', icon: MapPin, badge: scenes.value.length ? `${sceneImgCount.value}/${scenes.value.length}` : '' },
  { id: 'props', label: '道具图片', icon: Package, badge: propsList.value.length ? `${propAssetImgCount.value}/${propsList.value.length}` : '' },
  { id: 'shots', label: '片段准备', icon: ImageIcon, badge: segments.value.length ? String(segments.value.length) : '' },
  { id: 'videos', label: '片段审片', icon: Video, badge: segments.value.length ? `${segmentVideoCount.value}/${segments.value.length}` : '' },
  {
    id: 'shotVideos',
    label: '单镜头',
    icon: Clapperboard,
    badge: finalShotCount.value
      ? `${finalShotVideoCount.value}/${finalShotCount.value}`
      : '',
  },
  { id: 'sound', label: '声音规划', icon: Volume2, badge: soundDesignedCount.value ? `${soundDesignedCount.value}/${sbs.value.length}` : '' },
  { id: 'dubbing', label: '配音生成', icon: Mic2, badge: '' },
  { id: 'compose', label: '合成', icon: Layers, badge: composedCount.value ? `${composedCount.value}/${sbs.value.length}` : '' },
])
watch(prodTab, (value) => {
  if (value === 'refs') prodTab.value = 'videos'
  if (value === 'shotRepair') {
    prodTab.value = 'shotVideos'
  }
}, { immediate: true })

watch([panel, prodTab, epId, currentStoryboardVersionId], () => {
  persistWorkbenchViewState()
  if (!isRefreshingWorkbenchData.value) {
    void loadVisibleWorkbenchData()
  }
})
const mainProdTabDefs = computed(() => prodTabDefs.value)
const mainProdTabIndex = computed(() => mainProdTabDefs.value.findIndex(item => item.id === prodTab.value))
const prevMainProdTab = computed(() => {
  if (prodTab.value === 'sound') return mainProdTabDefs.value[mainProdTabDefs.value.length - 1] || null
  const index = mainProdTabIndex.value
  return index > 0 ? mainProdTabDefs.value[index - 1] : null
})
const nextMainProdTab = computed(() => {
  const index = mainProdTabIndex.value
  return index >= 0 && index < mainProdTabDefs.value.length - 1 ? mainProdTabDefs.value[index + 1] : null
})
const requiresStoryboardForProdTab = computed(() => !['chars', 'scenes', 'props'].includes(prodTab.value))

const productionGuardReason = computed(() => {
  if (!hasUsableScriptSource.value) return '请先完成原始内容或 AI 改写，制作区才有可用输入。'
  if (requiresStoryboardForProdTab.value && !sbs.value.length) return '请先完成分镜拆解，再进入片段、视频、声音或合成。'
  return ''
})

const primaryActionHint = computed(() => {
  if (isHistoricalGovernanceView.value) return '当前是历史分镜版本，点击切回最新版本。'
  if (mergeUrl.value) return '已有整集成片，点击查看导出结果。'
  if (canExport.value) return exportReadyHint.value
  const missingAssetTab = firstIncompleteAssetTab()
  if (missingAssetTab === 'chars') return `还有 ${Math.max(0, visualCharTotal.value - charImgCount.value)} 个角色形象待生成。`
  if (missingAssetTab === 'scenes') return `还有 ${Math.max(0, scenes.value.length - sceneImgCount.value)} 个场景图片待生成。`
  if (missingAssetTab === 'props') return `还有 ${Math.max(0, propsList.value.length - propAssetImgCount.value)} 个道具图片待生成。`
  if (!sbs.value.length) return '从剧本、资产或分镜阶段继续。'
  return '进入当前还没完成的制作步骤。'
})

const storyboardLockDisabledReason = computed(() => (
  currentStoryboardVersionLocked.value
    ? ''
    : '请先锁定当前分镜版本；锁定后才能保存片段分组、生成片段视频或生成单镜头。'
))

const segmentArrangementReady = computed(() => (
  currentStoryboardVersionLocked.value
  && segments.value.length > 0
  && segments.value.every(item => !isSegmentDraft(item))
))

const segmentStoryContextProgressText = computed(() => {
  const total = Number(segmentArrangementState.value?.segment_count ?? segments.value.length ?? 0)
  const ready = Number(segmentArrangementState.value?.story_context_count ?? segments.value.filter(item => !!segmentStoryContext(item)).length ?? 0)
  if (!total) return ''
  return `${ready}/${total}`
})
const hasMissingSegmentStoryContexts = computed(() => missingSegmentStoryContextItems().length > 0)

const segmentContextBulkProgressText = computed(() => {
  const total = Number(segmentContextBulkProgress.value?.total || 0)
  if (!total) return ''
  const done = Math.min(total, Math.max(0, Number(segmentContextBulkProgress.value?.done || 0)))
  return `${done}/${total}`
})

const segmentArrangementNotice = computed(() => {
  if (segmentContextBulkRefreshing.value) {
    const current = String(segmentContextBulkProgress.value?.current || '').trim()
    const progress = segmentContextBulkProgressText.value
    return [
      progress ? `正在补齐片段剧情说明（${progress}）` : '正在补齐片段剧情说明',
      current ? `当前：${current}` : '',
      '完成后会自动进入下一步。',
    ].filter(Boolean).join('，')
  }
  if (!currentStoryboardVersionLocked.value || !segments.value.length) return ''
  if (segmentArrangementPending.value) {
    return '片段分组正在保存，请稍后。'
  }
  if (segmentArrangementState.value?.status === 'failed') {
    return segmentArrangementState.value?.error || '片段分组保存失败，请重试。'
  }
  if (segmentArrangementReady.value && segments.value.some(item => !segmentStoryContext(item))) {
    return `有片段剧情说明待生成（${segmentStoryContextProgressText.value || '未完成'}）。进入片段审片或后续制作前会统一补齐。`
  }
  return ''
})

const segmentArrangementNoticeClass = computed(() => (
  segmentArrangementState.value?.status === 'failed' ? 'is-error' : 'is-processing'
))

const segmentEmptyDescription = computed(() => {
  if (!sbs.value.length) return '先完成镜头拆解，再回来准备片段生产。'
  if (!currentStoryboardVersionLocked.value) {
    return '正式片段分组在“镜头拆解 / 片段分组”里完成；保存时会先锁定当前分镜版本。'
  }
  return '正式片段分组在“镜头拆解 / 片段分组”里完成；保存后这里会用于补上下文、生成片段图和片段视频。'
})

const segmentVideoEmptyDescription = computed(() => {
  if (!sbs.value.length) return '先完成镜头拆解，再进入片段准备。'
  if (!currentStoryboardVersionLocked.value) return '先到“镜头拆解 / 片段分组”保存正式分组，再生成片段视频。'
  return '先到“镜头拆解 / 片段分组”保存正式分组，再回来生成片段视频。'
})

const segmentArrangementButtonLabel = computed(() => {
  if (segmentArrangementPending.value) return '片段分组保存中'
  if (!currentStoryboardVersionLocked.value) return '锁定并生成默认分组'
  return segmentArrangementReady.value ? '重新生成默认分组' : '生成默认分组'
})

const segmentArrangementDisabledReason = computed(() => {
  if (segmentsLoading.value) return '片段分组处理中，请稍后。'
  if (segmentArrangementPending.value) return '片段分组处理中。即使刷新页面，也会继续跟踪当前版本的分组结果。'
  if (!sbs.value.length) return '请先完成分镜拆解。'
  if (segmentArrangementReady.value) return '当前分镜版本的片段分组已经保存。正式调整请回到“镜头拆解 / 片段分组”。'
  return currentStoryboardVersionLocked.value
    ? '生成或更新当前分镜版本的默认片段分组。'
    : '会先锁定当前分镜版本，再生成默认片段分组。'
})

const batchSegmentVideosDisabledReason = computed(() => {
  if (!segments.value.length) return '请先保存片段分组。'
  if (!currentStoryboardVersionLocked.value) return storyboardLockDisabledReason.value
  if (!segmentArrangementReady.value) return '请先保存片段分组。'
  if (!lockedVideoConfigId.value) return '当前集缺少视频模型配置，请先在项目或设置里补齐。'
  return '提交当前片段的视频生成任务；缺少剧情说明时会先自动补齐。'
})

function segmentVideoDisabledReason(segment) {
  if (isSegmentDraft(segment)) return '预览片段不能直接生成视频，请先保存片段分组。'
  if (!currentStoryboardVersionLocked.value) return storyboardLockDisabledReason.value
  if (isPendingSegmentVideo(segment?.id)) return pendingVideoDisabledReasonForTask(segmentVideoHistory(segment?.id)[0], '片段视频')
  if (!lockedVideoConfigId.value) return '当前集缺少视频模型配置，请先在项目或设置里补齐。'
  if (!segmentStoryContext(segment)) return '这个片段的剧情说明会在生成前自动补齐。'
  return ''
}

function segmentPromptEditDisabledReason(segment) {
  if (isSegmentDraft(segment)) return '预览片段不能直接编辑视频 Prompt，请先保存片段分组。'
  if (!currentStoryboardVersionLocked.value) return storyboardLockDisabledReason.value
  return ''
}

const batchShotVideosDisabledReason = computed(() => {
  if (mediaProductionBlocked.value) return mediaProductionBlockedReason.value
  if (!finalShotCount.value) return '请先完成分镜拆解或添加自定义镜头。'
  if (!currentStoryboardVersionLocked.value) return storyboardLockDisabledReason.value
  if (!lockedVideoConfigId.value) return '当前集缺少视频模型配置，请先在项目或设置里补齐。'
  return '提交当前最终镜头列表的视频生成任务。'
})

function singleShotVideoDisabledReason(sb) {
  if (mediaProductionBlocked.value) return mediaProductionBlockedReason.value
  if (!currentStoryboardVersionLocked.value) return storyboardLockDisabledReason.value
  if (isPendingVideo(sb?.id)) return pendingVideoDisabledReasonForTask(videoTaskLatest(Number(sb?.id || 0)), '单镜头视频')
  if (!lockedVideoConfigId.value) return '当前集缺少视频模型配置，请先在项目或设置里补齐。'
  return ''
}

function shotRepairDisabledReason(sb) {
  if (mediaProductionBlocked.value) return mediaProductionBlockedReason.value
  if (!currentStoryboardVersionLocked.value) return storyboardLockDisabledReason.value
  if (isPendingRepairVideo(sb)) return pendingVideoDisabledReasonForTask(finalShotVideoHistory(sb)[0], '单镜头视频')
  if (!lockedVideoConfigId.value) return '当前集缺少视频模型配置，请先在项目或设置里补齐。'
  return ''
}

function composeShotDisabledReason(sb) {
  if (mediaProductionBlocked.value) return mediaProductionBlockedReason.value
  if (isPendingCompose(sb?.id)) return '这个镜头正在合成中，刷新后会继续恢复状态。'
  if (!(sb?.video_url || sb?.videoUrl)) return '请先生成或选择这个镜头的单镜头视频。'
  return ''
}

const scriptNextDisabledReason = computed(() => {
  if (isSavingRaw.value || isSavingScript.value) return '正在保存，请稍后。'
  if (canGoNext.value) return ''
  if (scriptStep.value === 0) return '请先填写原始内容。'
  if (scriptStep.value === 1) return '请先保存或生成 AI 改写文本。'
  if (scriptStep.value === 2) return '请先提取或添加角色、场景、道具。'
  if (scriptStep.value === 4) return '请先完成分镜拆解。'
  return ''
})

const productionNextDisabledReason = computed(() => {
  if (segmentContextBulkRefreshing.value) return '正在生成片段剧情说明，请稍后。'
  if (nextMainProdTab.value || canExport.value) return ''
  return exportReadyHint.value
})

const bottomActionDisabledReason = computed(() => {
  if (panel.value === 'script') return scriptNextDisabledReason.value
  if (panel.value === 'production' && segmentContextBulkRefreshing.value) return productionNextDisabledReason.value
  if (panel.value === 'production' && !nextMainProdTab.value && !canExport.value) return productionNextDisabledReason.value
  return ''
})

const sidebarSections = computed(() => ([
  {
    id: 'script',
    label: '剧本',
    items: [
      { key: 'script:raw', label: '原始内容', desc: '', icon: FileText, done: !!rawContent.value },
      { key: 'script:rewrite', label: 'AI 改写', desc: '', icon: FileText, done: !!scriptContent.value },
    ],
  },
  {
    id: 'assets',
    label: '资产',
    items: [
      { key: 'script:extract', label: '提取', desc: '', icon: Users, done: hasExtractedAssets.value },
      { key: 'prod:chars', label: '角色形象', desc: '', icon: Users, done: prodStepDone('chars') },
      { key: 'prod:scenes', label: '场景图片', desc: '', icon: MapPin, done: prodStepDone('scenes') },
      { key: 'prod:props', label: '道具图片', desc: '', icon: Package, done: prodStepDone('props') },
    ],
  },
	  {
	    id: 'storyboard',
	    label: '分镜',
	    items: [
	      { key: 'script:storyboard', label: '镜头拆解', desc: '', icon: Clapperboard, done: !!sbs.value.length },
	      { key: 'prod:shots', label: '片段准备', desc: '补上下文和素材', icon: ImageIcon, done: prodStepDone('shots') },
	    ],
	  },
	  {
	    id: 'video',
	    label: '视频',
	    items: [
	      { key: 'prod:videos', label: '片段审片', desc: '', icon: Video, done: prodStepDone('videos') },
	      { key: 'prod:shotVideos', label: '单镜头', desc: customShotItems.value.length ? `最终素材 / 自定义 ${customShotItems.value.length}` : '最终素材', icon: Clapperboard, done: prodStepDone('shotVideos') },
	    ],
	  },
	  {
	    id: 'audio',
	    label: '声音',
	    items: [
	      { key: 'script:voice', label: '音色分配', desc: '可跳过', icon: Mic2, done: voiceAssignmentDone.value },
	      { key: 'prod:sound', label: '声音规划', desc: '可选规划', icon: Volume2, done: prodStepDone('sound') },
	      { key: 'prod:dubbing', label: '配音生成', desc: '可跳过', icon: Mic2, done: prodStepDone('dubbing') },
	    ],
	  },
	  {
	    id: 'compose',
	    label: '合成',
	    items: [
	      { key: 'prod:compose', label: '视频配音合成', desc: '规划中', icon: Layers, done: prodStepDone('compose') },
	    ],
	  },
  {
    id: 'export',
    label: '导出',
    items: [
      { key: 'export:merge', label: '拼接导出', desc: '', icon: Download, done: !!mergeUrl.value },
    ],
  },
]))

const activeMainStage = computed(() => {
  if (panel.value === 'export') return 'export'
	  if (panel.value === 'production') {
	    if (prodTab.value === 'shots') return 'storyboard'
	    if (['chars', 'scenes', 'props', 'refs'].includes(prodTab.value)) return 'assets'
	    if (['dubbing', 'sound'].includes(prodTab.value)) return 'audio'
	    if (prodTab.value === 'compose') return 'compose'
	    return 'video'
	  }
  if (scriptStep.value <= 1) return 'script'
  if (scriptStep.value === 2) return 'assets'
	  if (scriptStep.value === 3) return 'audio'
	  return 'storyboard'
	})

const activeSubSteps = computed(() => {
  if (activeMainStage.value === 'script') {
    return [
      { key: 'script:raw', label: '原始内容', done: !!rawContent.value },
      { key: 'script:rewrite', label: 'AI 改写', done: !!scriptContent.value },
    ]
  }
  if (activeMainStage.value === 'assets') {
    return [
      { key: 'script:extract', label: '提取角色/场景/道具', done: hasExtractedAssets.value },
      { key: 'prod:chars', label: '角色形象', done: prodStepDone('chars') },
      { key: 'prod:scenes', label: '场景图片', done: prodStepDone('scenes') },
      { key: 'prod:props', label: '道具图片', done: prodStepDone('props') },
    ]
  }
  if (activeMainStage.value === 'storyboard') {
    return [
	      { key: 'script:storyboard', label: '镜头拆解', done: !!sbs.value.length },
	      { key: 'prod:shots', label: '片段准备', done: prodStepDone('shots') },
	    ]
	  }
		  if (activeMainStage.value === 'video') {
			    return [
			      { key: 'prod:videos', label: '片段审片', done: prodStepDone('videos') },
			      { key: 'prod:shotVideos', label: '单镜头', done: prodStepDone('shotVideos') },
			    ]
			  }
	  if (activeMainStage.value === 'audio') {
	    return [
	      { key: 'script:voice', label: '音色分配', done: voiceAssignmentDone.value },
	      { key: 'prod:sound', label: '声音规划', done: prodStepDone('sound') },
	      { key: 'prod:dubbing', label: '配音生成', done: prodStepDone('dubbing') },
	    ]
	  }
	  if (activeMainStage.value === 'compose') {
	    return [
	      { key: 'prod:compose', label: '视频配音合成', done: prodStepDone('compose') },
	    ]
	  }
  return [
    { key: 'export:merge', label: '拼接导出', done: !!mergeUrl.value },
  ]
})

const activeSubStepKey = computed(() => {
  if (panel.value === 'script') {
    if (scriptStep.value === 0) return 'script:raw'
    if (scriptStep.value === 1) return 'script:rewrite'
    if (scriptStep.value === 2) return 'script:extract'
    if (scriptStep.value === 3) return 'script:voice'
    return 'script:storyboard'
  }
  if (panel.value === 'production') return `prod:${prodTab.value}`
  return 'export:merge'
})

const sidebarJumpSteps = computed(() => {
  const sections = sidebarSections.value || []
  const section = sections.find((item) => item.items.some(step => step.key === activeSubStepKey.value))
  return section?.items || []
})

const bubbleSteps = computed(() => {
  if (activeMainStage.value === 'script') {
    return [
      { key: 'script:raw', label: '原始内容', done: !!rawContent.value },
      { key: 'script:rewrite', label: 'AI 改写', done: !!scriptContent.value },
    ]
  }
  if (activeMainStage.value === 'assets') {
    return [
      { key: 'script:extract', label: '提取', done: hasExtractedAssets.value },
      { key: 'prod:chars', label: '角色形象', done: prodStepDone('chars') },
      { key: 'prod:scenes', label: '场景图片', done: prodStepDone('scenes') },
      { key: 'prod:props', label: '道具图片', done: prodStepDone('props') },
    ]
  }
	  if (activeMainStage.value === 'storyboard') {
	    return [
	      { key: 'script:storyboard', label: '镜头', done: !!sbs.value.length },
	      { key: 'prod:shots', label: '片段准备', done: prodStepDone('shots') },
	    ]
	  }
	  if (activeMainStage.value === 'video') {
	    return [
	      { key: 'prod:videos', label: '片段审片', done: prodStepDone('videos') },
	      { key: 'prod:shotVideos', label: '单镜头', done: prodStepDone('shotVideos') },
	    ]
	  }
	  if (activeMainStage.value === 'audio') {
	    return [
	      { key: 'script:voice', label: '音色', done: voiceAssignmentDone.value },
	      { key: 'prod:sound', label: '声音', done: prodStepDone('sound') },
	      { key: 'prod:dubbing', label: '配音', done: prodStepDone('dubbing') },
	    ]
	  }
	  if (activeMainStage.value === 'compose') {
	    return [
	      { key: 'prod:compose', label: '合成', done: prodStepDone('compose') },
	    ]
	  }
  return []
})

const activeBubbleKey = computed(() => {
  if (panel.value === 'script') return activeSubStepKey.value
  if (panel.value === 'production') return `prod:${prodTab.value}`
  return ''
})

const showBottomBubble = computed(() => panel.value === 'script' || panel.value === 'production')

async function goSubStep(key) {
  if (key.startsWith('script:')) {
    panel.value = 'script'
    const stepMap = {
      'script:raw': 0,
      'script:rewrite': 1,
      'script:extract': 2,
      'script:voice': 3,
      'script:storyboard': 4,
    }
    setScriptStepManually(stepMap[key] ?? 0)
    return
  }
  if (key.startsWith('prod:')) {
    panel.value = 'production'
    const nextProdTab = key.replace('prod:', '')
    if (nextProdTab === 'shotRepair') {
      await switchProdTab('shotVideos')
      return
    }
    await switchProdTab(nextProdTab)
    return
  }
  panel.value = 'export'
}

const pipelineProgress = computed(() => {
  const stages = Array.isArray(governance.value?.stages) ? governance.value.stages : []
  if (stages.length) {
    return stages.filter(stage => ['completed', 'skipped'].includes(String(stage.status || ''))).length
  }

  let p = 0
  if (rawContent.value) p++
  if (scriptContent.value) p++
  if (hasExtractedAssets.value) p++
  if (voiceAssignmentDone.value) p++
  if (sbs.value.length) p++
  if (dubbingDone.value) p++
  if (segments.value.length) p++
  if (videosDone.value) p++
  if (composeDone.value) p++
  if (mergeUrl.value) p++
  return p
})

const pipelineTotalStages = computed(() => {
  const stages = Array.isArray(governance.value?.stages) ? governance.value.stages : []
  return stages.length || 10
})

const currentStageLabel = computed(() => {
  if (activeMainStage.value === 'script') return '剧本阶段'
	  if (activeMainStage.value === 'assets') return '资产阶段'
	  if (activeMainStage.value === 'storyboard') return '分镜阶段'
	  if (activeMainStage.value === 'video') return '视频阶段'
	  if (activeMainStage.value === 'audio') return '声音阶段'
	  if (activeMainStage.value === 'compose') return '合成阶段'
	  return mergeUrl.value ? '导出阶段 · 成片已生成' : '导出阶段 · 等待拼接'
	})

const currentSubStageLabel = computed(() => {
  const steps = activeSubSteps.value || []
  const current = steps.find(step => step.key === activeSubStepKey.value)
  return current?.label || currentStageLabel.value
})

function updateCharVoice(charId, voiceId) {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  characterAPI.update(charId, { voice_style: voiceId, voice_provider: lockedAudioProvider.value || undefined })
  const c = chars.value.find(ch => ch.id === charId)
  if (c) {
    c.voice_style = voiceId
    c.voiceStyle = voiceId
    c.voice_provider = lockedAudioProvider.value || ''
    c.voiceProvider = lockedAudioProvider.value || ''
    c.voice_sample_url = ''
    c.voiceSampleUrl = ''
  }
}

async function updateCharacterReferenceName(char, value) {
  if (isHistoricalGovernanceView.value) return
  const nextName = compactRefText(value)
  const previous = char.name
  if (!nextName || nextName === previous) return
  char.name = nextName
  try {
    await characterAPI.update(char.id, { name: nextName })
    const projectChar = projectChars.value.find(item => item.id === char.id)
    if (projectChar) projectChar.name = nextName
    void loadAssetScopeCandidates()
  } catch (e) {
    char.name = previous
    toast.error(e.message)
  }
}

async function updateSceneReferenceName(scene, value) {
  if (isHistoricalGovernanceView.value) return
  const nextName = compactRefText(value)
  const previous = scene.location
  if (!nextName || nextName === previous) return
  scene.location = nextName
  try {
    await sceneAPI.update(scene.id, { location: nextName })
    const projectScene = projectScenes.value.find(item => item.id === scene.id)
    if (projectScene) projectScene.location = nextName
    void loadAssetScopeCandidates()
  } catch (e) {
    scene.location = previous
    toast.error(e.message)
  }
}

async function updatePropReferenceName(prop, value) {
  if (isHistoricalGovernanceView.value) return
  const nextName = compactRefText(value)
  const previous = prop.name
  if (!nextName || nextName === previous) return
  prop.name = nextName
  try {
    await propAPI.update(prop.id, { name: nextName })
    const projectProp = projectProps.value.find(item => item.id === prop.id)
    if (projectProp) projectProp.name = nextName
    void loadAssetScopeCandidates()
  } catch (e) {
    prop.name = previous
    toast.error(e.message)
  }
}

async function updateAssetScope(kind, asset, isGlobal) {
  if (isHistoricalGovernanceView.value) return
  const previous = isGlobalAsset(asset)
  asset.is_global = isGlobal
  asset.isGlobal = isGlobal
  const apiMap = {
    character: characterAPI,
    scene: sceneAPI,
    prop: propAPI,
  }
  const projectMap = {
    character: projectChars,
    scene: projectScenes,
    prop: projectProps,
  }
  try {
    await apiMap[kind].update(asset.id, { is_global: isGlobal })
    const projectAsset = projectMap[kind].value.find(item => item.id === asset.id)
    if (projectAsset) {
      projectAsset.is_global = isGlobal
      projectAsset.isGlobal = isGlobal
    }
    toast.success(isGlobal ? '已设为通用资产' : '已设为本集资产')
    await loadAssetScopeCandidates()
  } catch (e) {
    asset.is_global = previous
    asset.isGlobal = previous
    toast.error(e.message || '资产范围更新失败')
  }
}

function getVoiceProfile(voiceId) {
  return voiceProfiles.value.find(v => v.id === voiceId) || null
}

const totalDuration = computed(() => sbs.value.reduce((s, sb) => s + (sb.duration || 10), 0))

const draggingShotId = ref(null)
const shotDropHint = ref({ id: null, position: null })
const isSavingShotOrder = ref(false)
const shotFieldUndo = ref(null)
const shotTypes = [
  '大远景', '远景', '全景', '中景', '中近景', '近景', '特写', '大特写',
  '双人镜头', '三人镜头', '群像', '背影', '侧面', '正面', '俯视', '仰视',
  '过肩', '主观视角', '航拍', '运动镜头',
]
const shotAngles = ['平视', '仰视', '俯视', '侧拍', '背拍', '斜侧', '主观视角', '过肩']
const shotMovements = ['固定', '推镜', '拉镜', '摇镜', '移镜', '跟拍', '升降', '手持', '环绕']

function shotText(value) {
  return String(value || '').trim()
}

function storyboardDurationValue(sb) {
  const value = Math.round(Number(sb?.duration || sb?.durationSeconds || 10))
  return Number.isFinite(value) && value > 0 ? value : 10
}

function storyboardTitle(sb, index) {
  return shotText(sb?.title) || `镜头 ${index + 1}`
}

function storyboardSummary(sb) {
  return shotText(sb?.description)
    || shotText(sb?.action)
    || shotText(sb?.result)
    || shotText(sb?.image_prompt || sb?.imagePrompt)
    || '暂无画面描述'
}

function storyboardSceneId(sb) {
  return Number(sb?.scene_id || sb?.sceneId || 0)
}

function storyboardSceneKey(sb) {
  const sceneId = storyboardSceneId(sb)
  if (sceneId) return `scene:${sceneId}`
  const location = shotText(sb?.location)
  const time = shotText(sb?.time)
  if (location || time) return `text:${location}:${time}`
  return ''
}

function storyboardSceneDisplay(sb) {
  const sceneId = storyboardSceneId(sb)
  if (sceneId) return getSceneName(sb)
  const location = shotText(sb?.location)
  const time = shotText(sb?.time)
  if (location && time) return `${location} · ${time}`
  return location || time || '未绑定场景'
}

function storyboardSceneMissing(sb) {
  return !storyboardSceneKey(sb)
}

function storyboardShotTypeLabel(sb) {
  return shotText(sb?.shot_type || sb?.shotType) || '未设置'
}

const storyboardOverviewRows = computed(() => sbs.value.map((sb, index) => ({
  id: sb.id,
  storyboard: sb,
  number: String(index + 1).padStart(2, '0'),
  title: storyboardTitle(sb, index),
  summary: storyboardSummary(sb),
  scene: storyboardSceneDisplay(sb),
  sceneMissing: storyboardSceneMissing(sb),
  characters: getStoryboardCharacterNames(sb),
  shotType: storyboardShotTypeLabel(sb),
  duration: storyboardDurationValue(sb),
})))

function storyboardId(sb) {
  return Number(sb?.id || 0)
}

function orderedStoryboardIds() {
  return sbs.value.map(storyboardId).filter(Boolean)
}

function storyboardIndexById() {
  return new Map(orderedStoryboardIds().map((id, index) => [id, index]))
}

function normalizeSegmentGroupingGroups(groups) {
  const orderedIds = orderedStoryboardIds()
  if (!orderedIds.length) return []
  const orderMap = storyboardIndexById()
  const allowed = new Set(orderedIds)
  const seen = new Set()
  const normalized = []
  for (const group of groups || []) {
    const ids = (group || [])
      .map(Number)
      .filter(id => allowed.has(id) && !seen.has(id))
      .sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0))
    if (!ids.length) continue
    ids.forEach(id => seen.add(id))
    normalized.push(ids)
  }
  const flat = normalized.flat()
  if (flat.length !== orderedIds.length) return []
  if (flat.some((id, index) => id !== orderedIds[index])) return []
  return normalized
}

function segmentGroupsFromSegments() {
  const groups = segments.value.map(segment => getSegmentStoryboards(segment).map(storyboardId).filter(Boolean))
  return normalizeSegmentGroupingGroups(groups)
}

function buildInitialSegmentGroupingGroups() {
  const fromSegments = segmentGroupsFromSegments()
  if (fromSegments.length) return fromSegments
  const ids = orderedStoryboardIds()
  return ids.length ? [ids] : []
}

function segmentGroupingGroupsEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  return a.every((group, index) => (
    Array.isArray(group)
    && Array.isArray(b[index])
    && group.length === b[index].length
    && group.every((id, idIndex) => Number(id) === Number(b[index][idIndex]))
  ))
}

function cloneSegmentGroupingGroups(groups = segmentGroupingDraftGroups.value) {
  return (groups || []).map(group => (group || []).map(id => Number(id)).filter(Boolean))
}

function pushSegmentGroupingUndoSnapshot() {
  const current = cloneSegmentGroupingGroups()
  if (!current.length) return
  const stack = segmentGroupingUndoStack.value
  const last = stack[stack.length - 1]
  if (last && segmentGroupingGroupsEqual(last, current)) return
  segmentGroupingUndoStack.value = [...stack.slice(-(SEGMENT_GROUPING_UNDO_LIMIT - 1)), current]
}

function buildDefaultSegmentGroupingGroups() {
  const ids = orderedStoryboardIds()
  if (!ids.length) return []
  const maxDuration = Math.max(1, Number(segmentGroupingDurationMax.value || SEGMENT_GROUPING_BACKEND_MAX_SECONDS))
  const minDuration = Math.min(
    maxDuration,
    Math.max(Number(segmentVideoDurationMin.value || 1), SEGMENT_GROUPING_DEFAULT_MIN_SECONDS),
  )
  const rows = sbs.value.map(sb => ({
    id: storyboardId(sb),
    duration: storyboardDurationValue(sb),
  })).filter(row => row.id)
  const groups = []
  let current = []
  let currentDuration = 0
  for (const row of rows) {
    const duration = Math.max(1, Number(row.duration || 0) || 1)
    if (current.length && currentDuration + duration > maxDuration) {
      groups.push(current)
      current = []
      currentDuration = 0
    }
    current.push(row)
    currentDuration += duration
  }
  if (current.length) groups.push(current)

  const tail = groups[groups.length - 1]
  const prev = groups[groups.length - 2]
  const durationOf = group => (group || []).reduce((sum, item) => sum + Math.max(1, Number(item.duration || 0) || 1), 0)
  const tailDuration = durationOf(tail)
  if (prev && tail && tailDuration < minDuration) {
    const prevDuration = durationOf(prev)
    if (prevDuration + tailDuration <= maxDuration) {
      prev.push(...tail)
      groups.pop()
    } else if (prev.length > 1) {
      const moved = prev[prev.length - 1]
      const movedDuration = Math.max(1, Number(moved.duration || 0) || 1)
      if (prevDuration - movedDuration >= minDuration && tailDuration + movedDuration <= maxDuration) {
        prev.pop()
        tail.unshift(moved)
      }
    }
  }

  return groups.map(group => group.map(item => item.id))
}

function resetSegmentGroupingDraft(force = false) {
  if (!force && segmentGroupingDirty.value) return
  segmentGroupingDraftGroups.value = buildInitialSegmentGroupingGroups()
  segmentGroupingSelection.value = { anchorId: 0, endId: 0 }
  segmentGroupingUndoStack.value = []
  segmentGroupingDirty.value = false
}

const canResetSegmentGroupingToDefault = computed(() => (
  !!sbs.value.length
  && !isHistoricalGovernanceView.value
  && !segmentsLoading.value
  && !segmentArrangementPending.value
))

function resetSegmentGroupingToDefault() {
  if (!canResetSegmentGroupingToDefault.value) return
  const nextGroups = buildDefaultSegmentGroupingGroups()
  if (!nextGroups.length) return
  if (segmentGroupingGroupsEqual(nextGroups, segmentGroupingDraftGroups.value)) return
  pushSegmentGroupingUndoSnapshot()
  segmentGroupingDraftGroups.value = nextGroups
  segmentGroupingSelection.value = { anchorId: 0, endId: 0 }
  segmentGroupingDirty.value = !segmentGroupingGroupsEqual(nextGroups, buildInitialSegmentGroupingGroups())
}

const canUndoSegmentGroupingChange = computed(() => (
  segmentGroupingUndoStack.value.length > 0
  && !segmentsLoading.value
  && !segmentArrangementPending.value
))

const segmentGroupingUndoTitle = computed(() => (
  canUndoSegmentGroupingChange.value
    ? `撤销上一步分组修改，最多保留 ${SEGMENT_GROUPING_UNDO_LIMIT} 步`
    : '还没有可撤销的分组修改'
))

function undoSegmentGroupingChange() {
  if (!canUndoSegmentGroupingChange.value) return
  const stack = segmentGroupingUndoStack.value
  const previous = stack[stack.length - 1]
  segmentGroupingUndoStack.value = stack.slice(0, -1)
  segmentGroupingDraftGroups.value = cloneSegmentGroupingGroups(previous)
  segmentGroupingSelection.value = { anchorId: 0, endId: 0 }
  segmentGroupingDirty.value = !segmentGroupingGroupsEqual(segmentGroupingDraftGroups.value, buildInitialSegmentGroupingGroups())
}

function segmentGroupingBoundarySet() {
  const boundaries = new Set()
  let cursor = 0
  for (const group of segmentGroupingDraftGroups.value || []) {
    cursor += group.length
    if (cursor > 0 && cursor < sbs.value.length) boundaries.add(cursor - 1)
  }
  return boundaries
}

function buildSegmentGroupingGroupsFromBoundaries(boundaries) {
  const ids = orderedStoryboardIds()
  if (!ids.length) return []
  const groups = []
  let start = 0
  ids.forEach((id, index) => {
    if (boundaries.has(index)) {
      groups.push(ids.slice(start, index + 1))
      start = index + 1
    }
  })
  if (start < ids.length) groups.push(ids.slice(start))
  return groups
}

function setSegmentGroupingGroupsFromBoundaries(boundaries) {
  const nextGroups = buildSegmentGroupingGroupsFromBoundaries(boundaries)
  if (segmentGroupingGroupsEqual(nextGroups, segmentGroupingDraftGroups.value)) return
  pushSegmentGroupingUndoSnapshot()
  segmentGroupingDraftGroups.value = nextGroups
  segmentGroupingDirty.value = true
}

function segmentGroupingSelectedRange() {
  const anchorId = Number(segmentGroupingSelection.value.anchorId || 0)
  const endId = Number(segmentGroupingSelection.value.endId || 0)
  if (!anchorId || !endId) return null
  const indexMap = storyboardIndexById()
  const startIndex = indexMap.get(anchorId)
  const endIndex = indexMap.get(endId)
  if (!Number.isInteger(startIndex) || !Number.isInteger(endIndex)) return null
  return {
    start: Math.min(startIndex, endIndex),
    end: Math.max(startIndex, endIndex),
  }
}

const hasSegmentGroupingSelection = computed(() => !!segmentGroupingSelectedRange())
const canApplySegmentGroupingSelection = computed(() => (
  hasSegmentGroupingSelection.value
  && !isHistoricalGovernanceView.value
  && !segmentsLoading.value
  && !segmentArrangementPending.value
))

function clearSegmentGroupingSelection() {
  segmentGroupingSelection.value = { anchorId: 0, endId: 0 }
}

function selectSegmentGroupingShot(sb) {
  const id = storyboardId(sb)
  if (!id) return
  const current = segmentGroupingSelection.value
  if (!current.anchorId || (current.anchorId && current.endId && current.anchorId !== current.endId)) {
    segmentGroupingSelection.value = { anchorId: id, endId: id }
    return
  }
  segmentGroupingSelection.value = { anchorId: current.anchorId, endId: id }
}

function setSegmentGroupingSelectionAsGroup() {
  if (!canApplySegmentGroupingSelection.value) return
  const range = segmentGroupingSelectedRange()
  if (!range) return
  const boundaries = segmentGroupingBoundarySet()
  for (let index = range.start; index < range.end; index += 1) {
    boundaries.delete(index)
  }
  if (range.start > 0) boundaries.add(range.start - 1)
  if (range.end < sbs.value.length - 1) boundaries.add(range.end)
  setSegmentGroupingGroupsFromBoundaries(boundaries)
}

function segmentGroupingShotGroupIndex(storyboardIdValue) {
  const id = Number(storyboardIdValue || 0)
  return segmentGroupingDraftGroups.value.findIndex(group => group.includes(id))
}

const segmentGroupingGroups = computed(() => {
  const byId = new Map(sbs.value.map((sb, index) => [storyboardId(sb), { sb, index }]))
  return (segmentGroupingDraftGroups.value || []).map((ids, index) => {
    const shots = ids
      .map(id => byId.get(Number(id)))
      .filter(Boolean)
      .map(({ sb, index: shotIndex }) => ({
        id: storyboardId(sb),
        number: String(shotIndex + 1).padStart(2, '0'),
        title: storyboardTitle(sb, shotIndex),
        summary: storyboardSummary(sb),
        duration: storyboardDurationValue(sb),
        shotType: storyboardShotTypeLabel(sb),
      }))
    const duration = shots.reduce((sum, shot) => sum + shot.duration, 0)
    const first = shots[0]
    const last = shots[shots.length - 1]
    let warning = ''
    if (duration > segmentGroupingDurationMax.value) warning = `超过 ${segmentGroupingDurationMax.value}s`
    else if (duration < segmentVideoDurationMin.value) warning = `低于 ${segmentVideoDurationMin.value}s`
    return {
      key: ids.join('-') || String(index),
      index,
      tone: ['a', 'b', 'c', 'd', 'e', 'f'][index % 6],
      ids,
      shots,
      duration,
      warning,
      rangeLabel: first && last ? `#${first.number}-#${last.number}` : '空片段',
      summary: shots.map(shot => shot.title || shot.summary).filter(Boolean).slice(0, 3).join(' / ') || '暂无描述',
    }
  })
})

const segmentGroupingDurationMax = computed(() => Math.min(
  segmentVideoDurationMax.value,
  SEGMENT_GROUPING_BACKEND_MAX_SECONDS,
))

const segmentGroupingDurationMaxLabel = computed(() => (
  segmentVideoDurationMax.value > SEGMENT_GROUPING_BACKEND_MAX_SECONDS
    ? `${segmentGroupingDurationMax.value}s（当前后端片段保存上限）`
    : `${segmentGroupingDurationMax.value}s`
))

const segmentGroupingShotRows = computed(() => {
  const range = segmentGroupingSelectedRange()
  const groups = segmentGroupingGroups.value
  return sbs.value.map((sb, index) => {
    const id = storyboardId(sb)
    const groupIndex = Math.max(0, segmentGroupingShotGroupIndex(id))
    const group = groups[groupIndex]
    const tone = ['a', 'b', 'c', 'd', 'e', 'f'][groupIndex % 6]
    const selected = range ? index >= range.start && index <= range.end : false
    return {
      id,
      storyboard: sb,
      number: String(index + 1).padStart(2, '0'),
      title: storyboardTitle(sb, index),
      summary: storyboardSummary(sb),
      duration: storyboardDurationValue(sb),
      shotType: storyboardShotTypeLabel(sb),
      scene: storyboardSceneDisplay(sb),
      sceneMissing: storyboardSceneMissing(sb),
      characters: getStoryboardCharacterNames(sb),
      groupIndex,
      groupLabel: `P${groupIndex + 1}`,
      groupWarning: group?.warning || '',
      tone,
      selected,
      anchor: id === Number(segmentGroupingSelection.value.anchorId || 0) || id === Number(segmentGroupingSelection.value.endId || 0),
    }
  })
})

const segmentGroupingSelectionText = computed(() => {
  const range = segmentGroupingSelectedRange()
  if (!range) return '未选择镜头'
  const count = range.end - range.start + 1
  if (count === 1) return `已选 #${String(range.start + 1).padStart(2, '0')} · 1 镜头`
  return `已选择 #${String(range.start + 1).padStart(2, '0')}-#${String(range.end + 1).padStart(2, '0')} · ${count} 镜头`
})

const segmentGroupingSelectionCount = computed(() => {
  const range = segmentGroupingSelectedRange()
  return range ? range.end - range.start + 1 : 0
})

const segmentGroupingPrimaryActionLabel = computed(() => (
  segmentGroupingSelectionCount.value === 1 ? '单独成片段' : '组成片段'
))

const segmentGroupingValidationMessage = computed(() => {
  if (!sbs.value.length) return '请先完成分镜拆解。'
  if (!segmentGroupingDraftGroups.value.length) return '当前还没有片段分组。'
  const normalized = normalizeSegmentGroupingGroups(segmentGroupingDraftGroups.value)
  if (!normalized.length) return '片段分组必须覆盖所有镜头，且不能跳选或重叠。'
  const underMin = segmentGroupingGroups.value.find(group => group.duration < segmentVideoDurationMin.value)
  if (underMin) return `片段 #${String(underMin.index + 1).padStart(2, '0')} 只有 ${underMin.duration}s，低于当前视频模型最短 ${segmentVideoDurationMin.value}s，不能保存。`
  const overMax = segmentGroupingGroups.value.find(group => group.duration > segmentGroupingDurationMax.value)
  if (overMax) return `片段 #${String(overMax.index + 1).padStart(2, '0')} 为 ${overMax.duration}s，超过 ${segmentGroupingDurationMaxLabel.value}，不能保存。`
  return ''
})

const segmentGroupingExistingOutputCount = computed(() => segments.value.filter(segment => (
  !isSegmentDraft(segment)
  && (hasSegmentVideo(segment) || hasSegmentStoryboardImage(segment))
)).length)

const segmentGroupingExistingOutputText = computed(() => {
  const count = segmentGroupingExistingOutputCount.value
  if (!count) return ''
  return `当前已有 ${count} 个片段带故事板图或视频。改变分组后，变化过的片段会生成新记录，旧产物不会自动迁移。`
})

const segmentGroupingSaveDisabledReason = computed(() => {
  if (isHistoricalGovernanceView.value) return '历史分镜版本为只读。'
  if (segmentsLoading.value || segmentArrangementPending.value) return '片段分组保存中，请稍后。'
  if (!segmentGroupingDirty.value) return '当前分组没有变化。'
  if (!currentStoryboardVersionLocked.value) return '保存时会先锁定当前镜头拆解版本。'
  return '保存当前片段分组。'
})

const segmentGroupingNotice = computed(() => {
  if (segmentGroupingValidationMessage.value) return segmentGroupingValidationMessage.value
  if (segmentGroupingDirty.value) return '当前片段分组还没有保存。保存后会进入片段生产页使用。'
  if (segmentArrangementReady.value) return '当前显示的是已保存片段分组。'
  return '当前显示的是片段分组草稿。'
})

async function saveSegmentGroupingDraft() {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (segmentGroupingValidationMessage.value) {
    toast.error(segmentGroupingValidationMessage.value)
    return
  }
  if (!segmentGroupingDirty.value) {
    toast.info('当前片段分组没有变化')
    return
  }
  if (segmentGroupingExistingOutputCount.value) {
    const confirmed = await dialogConfirm({
      title: '保存新的片段分组？',
      message: '当前已有片段故事板图或视频。保存新分组后，变化过的片段会重新作为当前片段进入生产链路。',
      detail: '旧片段产物不会自动替换到新片段里；如果只是修某几个镜头，后续会走“局部返修”而不是重新编排。',
      confirmLabel: '保存新分组',
      cancelLabel: '先不保存',
      destructive: true,
    })
    if (!confirmed) return
  }
  if (!await ensureStoryboardLockedForProduction('保存片段分组')) return
  segmentsLoading.value = true
  setSegmentArrangementPendingFlag(true)
  scheduleSegmentArrangementPoll()
  try {
    const result = await segmentAPI.rearrange({
      episode_id: epId.value,
      storyboard_version_id: currentStoryboardVersionId.value,
      groups: segmentGroupingDraftGroups.value.map(storyboardIds => ({ storyboard_ids: storyboardIds })),
    })
    applySegmentMutationResult(result, '片段分组已保存')
    segmentGroupingDirty.value = false
    resetSegmentGroupingDraft(true)
    if (segmentsHaveReadyArrangement(segments.value)) {
      setSegmentArrangementPendingFlag(false)
      clearSegmentArrangementPoll()
    }
    await loadSegmentArrangementState()
    await loadSegmentStoryboardHistory()
    await loadSegmentVideoHistory()
  } catch (error) {
    setSegmentArrangementPendingFlag(false)
    clearSegmentArrangementPoll()
    toast.error(error.message || '片段分组保存失败')
  } finally {
    segmentsLoading.value = false
  }
}

watch(
  () => [
    currentStoryboardVersionId.value,
    sbs.value.map(item => storyboardId(item)).join(','),
    segments.value.map(segment => getSegmentStoryboards(segment).map(item => storyboardId(item)).join(',')).join('|'),
  ].join('::'),
  () => resetSegmentGroupingDraft(false),
  { immediate: true },
)

function openStoryboardDetail(sb) {
  selectedSb.value = sb
  storyboardViewMode.value = 'detail'
}

function updateField(sb, field, value) {
  if (!ensureStoryboardFieldWritable(field)) return
  const current = sb[field] ?? sb[toCamel(field)]
  if (current === value) return
  shotFieldUndo.value = {
    storyboardId: sb.id,
    field,
    previous: current ?? null,
  }
  sb[field] = value
  const camelField = toCamel(field)
  if (camelField !== field) sb[camelField] = value
  storyboardAPI.update(sb.id, { [field]: value })
}

async function undoLastShotFieldEdit() {
  const undo = shotFieldUndo.value
  if (!undo || !ensureStoryboardUnlockedForEdit()) return
  const sb = sbs.value.find(item => item.id === undo.storyboardId)
  if (!sb) {
    shotFieldUndo.value = null
    return
  }
  const value = undo.previous
  sb[undo.field] = value
  const camelField = toCamel(undo.field)
  if (camelField !== undo.field) sb[camelField] = value
  shotFieldUndo.value = null
  try {
    await storyboardAPI.update(sb.id, { [undo.field]: value })
    toast.success('已撤销上一处镜头编辑')
  } catch (e) {
    await refresh()
    toast.error(e.message || '撤销失败')
  }
}

function updateShotDuration(sb, event) {
  if (!ensureStoryboardUnlockedForEdit()) return
  const value = Math.round(Number(event?.target?.value || 0))
  if (!Number.isFinite(value)) return
  if (value < shotDurationMin.value || value > shotDurationMax.value) {
    toast.error(`分镜创作时长必须在 ${shotDurationMin.value}-${shotDurationMax.value}s`)
    if (event?.target) event.target.value = sb.duration || 10
    return
  }
  updateField(sb, 'duration', value)
}

function toCamel(field) {
  return field.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
}

function getStoryboardCharacterIds(sb) {
  return sb?.character_ids || sb?.characterIds || []
}

function getStoryboardCharacterNames(sb) {
  const ids = getStoryboardCharacterIds(sb)
  return chars.value.filter(char => ids.includes(char.id)).map(char => char.name)
}

function getStoryboardPropIds(sb) {
  return sb?.prop_ids || sb?.propIds || []
}

function getStoryboardPropNames(sb) {
  const ids = getStoryboardPropIds(sb)
  return propsList.value.filter(prop => ids.includes(prop.id)).map(prop => prop.name)
}

function sortSelectedFirst(items, selectedIds) {
  const selected = new Set(selectedIds || [])
  return [...items].sort((a, b) => {
    const aSelected = selected.has(a.id) ? 1 : 0
    const bSelected = selected.has(b.id) ? 1 : 0
    if (aSelected !== bSelected) return bSelected - aSelected
    return 0
  })
}

function storyboardCharactersForBinding(sb) {
  return sortSelectedFirst(chars.value, getStoryboardCharacterIds(sb))
}

function storyboardPropsForBinding(sb) {
  return sortSelectedFirst(propsList.value, getStoryboardPropIds(sb))
}

function isStoryboardPropSelected(sb, propId) {
  return getStoryboardPropIds(sb).includes(propId)
}

function toggleStoryboardProp(sb, propId) {
  if (!ensureStoryboardUnlockedForEdit()) return
  const currentIds = getStoryboardPropIds(sb)
  const nextIds = currentIds.includes(propId)
    ? currentIds.filter(id => id !== propId)
    : [...currentIds, propId]
  updateField(sb, 'prop_ids', nextIds)
}

function isStoryboardCharacterSelected(sb, charId) {
  return getStoryboardCharacterIds(sb).includes(charId)
}

function toggleStoryboardCharacter(sb, charId) {
  if (!ensureStoryboardUnlockedForEdit()) return
  const currentIds = getStoryboardCharacterIds(sb)
  const nextIds = currentIds.includes(charId)
    ? currentIds.filter(id => id !== charId)
    : [...currentIds, charId]
  updateField(sb, 'character_ids', nextIds)
}

function getSceneName(sb) {
  const sceneId = sb?.scene_id || sb?.sceneId
  if (!sceneId) return '未绑定场景'
  const scene = scenes.value.find(s => s.id === sceneId)
  return scene ? `${scene.location} · ${scene.time || '未设时间'}` : `场景 #${sceneId}`
}

async function deleteShot(sb) {
  if (!ensureStoryboardUnlockedForEdit()) return
  const confirmed = await dialogConfirm({
    title: '删除这个镜头？',
    message: '只会从当前分镜版本移除这个镜头；已生成的图片和视频历史记录会保留。删除后剩余镜头会自动重排，当前整集成片需要重新拼接。',
    confirmLabel: '确认删除',
    cancelLabel: '取消',
    destructive: true,
  })
  if (!confirmed) return
  const idx = sbs.value.indexOf(sb)
  await storyboardAPI.del(sb.id)
  await refresh()
  if (sbs.value.length) selectedSb.value = sbs.value[Math.min(idx, sbs.value.length - 1)]
  else selectedSb.value = null
}

function resetShotDragState() {
  draggingShotId.value = null
  shotDropHint.value = { id: null, position: null }
}

function applyStoryboardNumbers(list) {
  list.forEach((item, index) => {
    item.storyboard_number = index + 1
    item.storyboardNumber = index + 1
  })
}

function getShotDropPosition(event) {
  const target = event.currentTarget
  if (!target || typeof target.getBoundingClientRect !== 'function') return 'after'
  const rect = target.getBoundingClientRect()
  return (event.clientY - rect.top) < (rect.height / 2) ? 'before' : 'after'
}

function reorderShotList(list, draggedId, targetId, position) {
  if (!draggedId || !targetId) return list
  const draggedIndex = list.findIndex(item => item.id === draggedId)
  const targetIndex = list.findIndex(item => item.id === targetId)
  if (draggedIndex < 0 || targetIndex < 0) return list

  const next = list.slice()
  const [dragged] = next.splice(draggedIndex, 1)
  let insertIndex = targetIndex
  if (draggedIndex < targetIndex) insertIndex -= 1
  if (position === 'after') insertIndex += 1
  insertIndex = Math.max(0, Math.min(insertIndex, next.length))
  next.splice(insertIndex, 0, dragged)
  return next
}

async function persistShotOrder(nextShots) {
  if (!ensureStoryboardUnlockedForEdit()) return
  sbs.value = nextShots
  applyStoryboardNumbers(sbs.value)
  if (selectedSb.value) {
    selectedSb.value = sbs.value.find(item => item.id === selectedSb.value.id) || sbs.value[0] || null
  }
  isSavingShotOrder.value = true
  resetShotDragState()
  try {
    await storyboardAPI.reorder(nextShots.map(item => item.id))
    await refresh()
    toast.success('镜头顺序已更新')
  } catch (e) {
    await refresh()
    toast.error(e.message || '镜头顺序保存失败')
  } finally {
    isSavingShotOrder.value = false
  }
}

function onShotDragStart(sb, event) {
  if (isSavingShotOrder.value || isHistoricalGovernanceView.value || currentStoryboardVersionLocked.value) {
    event.preventDefault()
    return
  }
  draggingShotId.value = sb.id
  shotDropHint.value = { id: null, position: null }
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(sb.id))
  }
}

function onShotDragOver(sb, event) {
  if (!draggingShotId.value || draggingShotId.value === sb.id || isSavingShotOrder.value || isHistoricalGovernanceView.value || currentStoryboardVersionLocked.value) return
  event.preventDefault()
  const position = getShotDropPosition(event)
  shotDropHint.value = { id: sb.id, position }
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
}

async function onShotDrop(sb, event) {
  event.preventDefault()
  if (!draggingShotId.value || draggingShotId.value === sb.id || isSavingShotOrder.value || !ensureStoryboardUnlockedForEdit()) {
    resetShotDragState()
    return
  }
  const position = getShotDropPosition(event)
  const nextShots = reorderShotList(sbs.value, draggingShotId.value, sb.id, position)
  const changed = nextShots.some((item, index) => item.id !== sbs.value[index]?.id)
  if (!changed) {
    resetShotDragState()
    return
  }
  await persistShotOrder(nextShots)
}

async function batchGenSamples() {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (!ensureAudioGenerationAllowed()) return
  const pending = chars.value.filter(c => (c.voice_style || c.voiceStyle) && !(c.voice_sample_url || c.voiceSampleUrl))
  if (!pending.length) {
    toast.info(charsVoiced.value ? '所有角色的试听文件已生成' : '请先分配音色')
    return
  }
  if (!await confirmExternalAiCall('批量生成角色试听', `将提交 ${pending.length} 个角色试听生成任务。`)) return
  const results = await Promise.allSettled(pending.map(c => characterAPI.voiceSample(c.id, epId.value)))
  const retainedCount = results.filter(r => r.status === 'fulfilled' && r.value?.retained_history_only).length
  const okCount = results.filter(r => r.status === 'fulfilled' && !r.value?.retained_history_only).length
  const failCount = results.length - okCount - retainedCount
  if (okCount) toast.success(`已生成 ${okCount} 份试听文件`)
  if (retainedCount) toast.info(`${retainedCount} 份试听已生成但未替换当前音色`)
  if (failCount) toast.error(`${failCount} 份试听文件生成失败`)
  await refresh()
}
async function genSample(id) {
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (!ensureAudioGenerationAllowed()) return
  if (!await confirmExternalAiCall('生成角色试听')) return
  try {
    const result = await characterAPI.voiceSample(id, epId.value)
    if (result?.retained_history_only) {
      toast.info(result.reason || '试听已生成但未替换当前音色')
    } else {
      toast.success('试听已生成')
    }
    refresh()
  } catch (e) { toast.error(e.message) }
}
async function addShot() {
  if (!ensureStoryboardUnlockedForEdit()) return
  if (!currentStoryboardVersionId.value) {
    toast.error('请先创建分镜版本')
    return
  }
  await storyboardAPI.create({
    episode_id: epId.value,
    storyboard_version_id: currentStoryboardVersionId.value,
    storyboard_number: sbs.value.length + 1,
    title: `镜头${sbs.value.length + 1}`,
    duration: 10,
  })
  refresh()
}
async function refineStoryboard(sb) {
  if (!ensureStoryboardUnlockedForEdit()) return
  const instruction = await dialogPrompt({
    title: '微调这个镜头',
    message: '写下你希望 AI 如何调整这个镜头的描述。',
    placeholder: '例如：动作更紧张，镜头更近，突出女主的迟疑。',
    confirmLabel: '开始微调',
    cancelLabel: '取消',
  })
  if (!instruction?.trim()) return
  if (!ensureUsableTextConfig()) return
  if (!await confirmExternalAiCall('AI 微调镜头')) return
  runAgent(
    'storyboard_refiner',
    `请只修改 storyboard_id=${sb.id} 的镜头，不要改其他镜头。用户要求：${instruction.trim()}`,
    dramaId,
    epId.value,
    refresh,
    { payload: currentStoryboardVersionId.value ? { storyboard_version_id: currentStoryboardVersionId.value } : undefined },
  )
}

const IGNORE_TTS_SPEAKERS = /^(环境音|环境声|音效|效果音|sfx|sound ?effect|bgm|背景音|背景音乐|ambient)$/i
const IGNORE_TTS_TEXT = /^(无|无对白|无台词|无旁白|无需配音|无需对白|none|null|n\/a|na|环境音|环境声|音效|效果音|纯音效|纯环境音|只有环境音|仅环境音|背景音|背景音乐|bgm|sfx|ambient)$/i

function getDialogueSpeakerRaw(sb) {
  const dialogue = sb?.dialogue?.trim() || ''
  const match = dialogue.match(/^(.+?)[:：]/)
  return match ? match[1].replace(/[（(].+?[)）]/g, '').trim() : ''
}

function getDialogueText(sb) {
  const dialogue = sb?.dialogue?.trim() || ''
  return dialogue ? dialogue.replace(/^.+?[:：]\s*/, '').trim() : ''
}

function getBgmPrompt(sb) {
  return sb?.bgm_prompt || sb?.bgmPrompt || ''
}

function getSoundEffectPrompt(sb) {
  return sb?.sound_effect || sb?.soundEffect || ''
}

function hasSoundDesign(sb) {
  return !!(getBgmPrompt(sb).trim() || getSoundEffectPrompt(sb).trim())
}

function isTTSIgnorable(sb) {
  const speaker = getDialogueSpeakerRaw(sb)
  const text = getDialogueText(sb)
  if (!sb?.dialogue?.trim()) return true
  if (speaker && IGNORE_TTS_SPEAKERS.test(speaker)) return true
  if (!text) return true
  if (IGNORE_TTS_TEXT.test(text)) return true
  return false
}

function hasDialogue(sb) { return !isTTSIgnorable(sb) }
function hasTTS(sb) { return !!(sb?.tts_audio_url || sb?.ttsAudioUrl) }
function getTTSUrl(sb) { return sb?.tts_audio_url || sb?.ttsAudioUrl || '' }
function getDialogueSpeaker(sb) {
  const speaker = getDialogueSpeakerRaw(sb)
  if (!speaker) return '旁白'
  return speaker
}
async function genShotTTS(sb) {
  if (!ensureAudioGenerationAllowed()) return
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (!await ensureStoryboardLockedForProduction('生成镜头配音')) return
  if (!await confirmExternalAiCall('生成镜头配音', `将提交镜头 #${sb.storyboard_number || sb.storyboardNumber || sb.id} 的配音生成任务。`)) return
  try {
    const result = await storyboardAPI.generateTTS(sb.id)
    if (result?.retained_history_only) {
      toast.info(result.reason || `镜头 #${sb.storyboard_number || sb.storyboardNumber || sb.id} 配音已生成但未替换当前配音`)
    } else {
      toast.success(`镜头 #${sb.storyboard_number || sb.storyboardNumber || sb.id} 配音已生成`)
    }
    await refresh()
  } catch (e) { toast.error(e.message) }
}
async function batchShotTTS() {
  if (!ensureAudioGenerationAllowed()) return
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (!await ensureStoryboardLockedForProduction('批量生成镜头配音')) return
  const pending = sbs.value.filter(sb => hasDialogue(sb) && !hasTTS(sb))
  if (!pending.length) {
    toast.info(ttsEligibleCount.value ? '所有镜头配音已生成' : '当前没有可生成的对白或旁白')
    return
  }
  if (!await confirmExternalAiCall('批量生成镜头配音', `将提交 ${pending.length} 条镜头配音生成任务。`)) return
  const results = await Promise.allSettled(pending.map(sb => storyboardAPI.generateTTS(sb.id)))
  const retainedCount = results.filter(r => r.status === 'fulfilled' && r.value?.retained_history_only).length
  const okCount = results.filter(r => r.status === 'fulfilled' && !r.value?.retained_history_only).length
  const failCount = results.length - okCount - retainedCount
  if (okCount) toast.success(`已生成 ${okCount} 条镜头配音`)
  if (retainedCount) toast.info(`${retainedCount} 条镜头配音已生成但未替换当前配音`)
  if (failCount) toast.error(`${failCount} 条镜头配音生成失败`)
  await refresh()
}

async function doCompose(sb) {
  if (!ensureMediaProductionAllowed()) return
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (!await ensureStoryboardLockedForProduction('配音字幕合成')) return
  try {
    delete failedComposeMessages.value[sb.id]
    if (!isPendingCompose(sb.id)) pendingComposeIds.value.push(sb.id)
    await composeAPI.shot(sb.id)
    toast.success('合成完成')
    pendingComposeIds.value = pendingComposeIds.value.filter(item => item !== sb.id)
    await refresh()
    composeHistoryByStoryboardId.value = {
      ...composeHistoryByStoryboardId.value,
      [String(sb.id)]: await loadComposeHistoryForStoryboard(sb.id),
    }
  } catch (e) {
    pendingComposeIds.value = pendingComposeIds.value.filter(item => item !== sb.id)
    failedComposeMessages.value = {
      ...failedComposeMessages.value,
      [sb.id]: e.message,
    }
    toast.error(e.message)
  }
}
async function batchCompose() {
  if (!ensureMediaProductionAllowed()) return
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (!await ensureStoryboardLockedForProduction('批量配音字幕合成')) return
  await composeAPI.all(epId.value, currentStoryboardVersionId.value)
  pendingComposeIds.value = [...new Set(sbs.value.filter(sb => !!sb.video_url || !!sb.videoUrl).map(sb => sb.id))]
  toast.success('批量合成已开始')
  pollComposeStatus()
}
async function doMerge() {
  if (!ensureMediaProductionAllowed()) return
  if (isHistoricalGovernanceView.value) {
    toast.warning('历史分镜版本为只读，请切回当前版本后再操作')
    return
  }
  if (!await ensureStoryboardLockedForProduction('整集拼接')) return
  await mergeAPI.merge(epId.value, currentStoryboardVersionId.value); toast.success('拼接中...')
  await loadMergeHistory()
  startPagePolling(async () => {
    try {
      const nextMergeData = await mergeAPI.status(epId.value, currentStoryboardVersionId.value)
      if (!isPagePollingActive()) return true
      mergeData.value = nextMergeData
    } catch {}
    if (isGenerationCompleted(mergeData.value?.status) || isGenerationFailed(mergeData.value?.status)) {
      isGenerationCompleted(mergeData.value?.status) ? toast.success('拼接完成') : toast.error('拼接失败')
      await loadMergeHistory()
      return true
    }
    return false
  }, { attempts: 120, delay: 3000 })
}

async function pollComposeStatus() {
  await pollPageTask(async () => {
    try {
      const res = await composeAPI.status(epId.value, currentStoryboardVersionId.value)
      if (!isPagePollingActive()) return true
      await refresh()
      await loadComposeHistories()
      if (!isPagePollingActive()) return true
      const items = Array.isArray(res?.items) ? res.items : []
      const processingIds = items.filter(item => isGenerationPending(item.status)).map(item => item.id)
      pendingComposeIds.value = processingIds

      const failedItems = items.filter(item => isGenerationFailed(item.status))
      if (failedItems.length) {
        const next = { ...failedComposeMessages.value }
        failedItems.forEach((item) => {
          next[item.id] = item.error_msg || item.errorMsg || '配音字幕合成失败'
        })
        failedComposeMessages.value = next
      }

      if (!processingIds.length) {
        if (failedItems.length) toast.error(`有 ${failedItems.length} 个镜头配音字幕合成失败`)
        else toast.success('批量合成完成')
        return true
      }
    } catch {}
    return false
  }, { attempts: 120, delay: 3000 })
}
</script>

<style scoped>
/* ===== Studio Layout ===== */
.studio {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  padding: 14px;
  gap: 12px;
  background:
    radial-gradient(circle at top left, rgba(255,255,255,0.7), transparent 28%),
    linear-gradient(180deg, rgba(255,255,255,0.22), rgba(255,255,255,0)),
    var(--bg-base);
}

.studio-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
  padding: 8px 12px;
  border-radius: 18px;
  background: rgba(252, 253, 255, 0.84);
  border: 1px solid rgba(27, 41, 64, 0.08);
  box-shadow: 0 14px 36px rgba(20, 32, 54, 0.07), 0 3px 10px rgba(20, 32, 54, 0.04);
  backdrop-filter: blur(16px);
}

.studio-topbar-main,
.main {
  background: rgba(252, 253, 255, 0.84);
  border: 1px solid rgba(27, 41, 64, 0.08);
  box-shadow: 0 18px 48px rgba(20, 32, 54, 0.08), 0 4px 14px rgba(20, 32, 54, 0.05);
  backdrop-filter: blur(16px);
}

.studio-topbar-main {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
  background: transparent;
  min-width: 0;
}

.topbar-back {
  width: auto;
  min-width: 76px;
  padding: 0 8px;
  height: 28px;
  border-radius: 999px;
  white-space: nowrap;
  font-size: 12px;
}

.studio-identity {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.studio-overline {
  display: none;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-2);
}

.studio-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.studio-title {
  font-size: 15.5px;
  line-height: 1;
  letter-spacing: 0;
  white-space: nowrap;
}

.studio-episode-chip {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  background: rgba(19, 51, 121, 0.08);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 700;
}

.studio-meta-row {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
  min-width: 0;
}

.studio-meta-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  background: rgba(18, 25, 42, 0.05);
  color: var(--text-1);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}

.studio-meta-pill.is-stage {
  background: rgba(19, 51, 121, 0.08);
  color: var(--accent-text);
}
.studio-meta-pill.is-progress {
  background: rgba(45, 122, 69, 0.08);
  color: var(--success);
}
.studio-meta-pill.is-warning {
  background: rgba(184, 120, 20, 0.08);
  color: var(--warning);
}
.studio-meta-pill.is-error {
  background: rgba(196, 71, 71, 0.08);
  color: var(--error);
}
.studio-meta-inline {
  font-size: 11px;
  color: var(--text-2);
  font-weight: 600;
  white-space: nowrap;
}

.studio-topbar-side {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.studio-actions {
  display: flex;
  gap: 6px;
}
.studio-actions-secondary {
  align-items: center;
}
.studio-actions-primary .btn {
  min-width: 120px;
  justify-content: center;
}
.studio-topbar .btn {
  height: 30px;
  padding: 0 10px;
  font-size: 12px;
  white-space: nowrap;
}
.studio-action-trigger {
  min-width: 92px;
  justify-content: center;
}
.menu-btn {
  width: 100%;
  justify-content: flex-start;
}
.version-menu-btn {
  height: auto;
  align-items: flex-start;
  flex-direction: column;
  gap: 3px;
  padding: 9px 10px;
}
.version-menu-btn span {
  font-weight: 700;
  color: var(--text);
}
.version-menu-btn small {
  font-size: 11px;
  line-height: 1.35;
  color: var(--text-2);
}
.menu-btn.danger {
  color: var(--error);
}
.menu-btn.danger:hover {
  background: var(--error-bg);
  color: var(--error);
}

.studio-body {
  display: grid;
  grid-template-columns: 244px minmax(0, 1fr);
  gap: 10px;
  min-height: 0;
  flex: 1;
}

/* ===== Sidebar ===== */
.back-btn {
  width: 40px; height: 40px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  border: 1px solid rgba(27, 41, 64, 0.1); border-radius: 14px;
  background: rgba(255,255,255,0.8); color: var(--text-2);
  cursor: pointer; transition: all 0.15s;
  box-shadow: var(--shadow-xs);
}
.back-btn:hover { background: #fff; color: var(--text-0); }

/* ===== Main Content ===== */
.main { flex: 1; display: flex; flex-direction: column; overflow: hidden; min-width: 0; min-height: 0; border-radius: 30px; }
.content-panel { flex: 1; display: flex; flex-direction: column; overflow: hidden; position: relative; min-height: 0; }
.stage-subnav {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid rgba(27, 41, 64, 0.08);
  background: linear-gradient(180deg, rgba(255,255,255,0.86), rgba(255,255,255,0.52));
  overflow-x: auto;
  flex-shrink: 0;
}
.stage-subnav-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid rgba(27, 41, 64, 0.08);
  background: rgba(255,255,255,0.7);
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.15s ease;
}
.stage-subnav-item:hover {
  background: #fff;
  color: var(--text-0);
}
.stage-subnav-item.active {
  background: rgba(19, 51, 121, 0.08);
  border-color: rgba(19, 51, 121, 0.12);
  color: #1e3f8a;
}
.stage-subnav-item.done {
  color: var(--text-1);
}
.stage-subnav-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--success);
  box-shadow: 0 0 0 4px rgba(45, 122, 69, 0.1);
}
.workbench-state-notice {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 12px 14px;
  border-bottom: 1px solid rgba(27, 41, 64, 0.08);
  border-left: 3px solid transparent;
  background: rgba(255,255,255,0.66);
  color: var(--text-2);
  font-size: 13.5px;
  line-height: 1.6;
}
.workbench-state-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.workbench-state-notice strong {
  color: var(--text-0);
  font-weight: 800;
}
.workbench-state-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}
.workbench-state-notice.is-info {
  background: rgba(76,125,255,0.08);
  border-left-color: var(--accent);
}
.workbench-state-notice.is-warning {
  background: var(--warning-bg);
  border-left-color: var(--warning);
}
.workbench-state-notice.is-error {
  background: var(--error-bg);
  border-left-color: var(--error);
}
.workbench-state-notice.is-error strong {
  color: var(--error);
}
.workbench-state-notice.is-success strong {
  color: var(--success);
}

/* Toolbar */
.step-toolbar {
  display: flex; align-items: center; gap: 10px;
  padding: 11px 14px; border-bottom: 1px solid rgba(27, 41, 64, 0.08);
  background: linear-gradient(180deg, rgba(255,255,255,0.8), rgba(255,255,255,0.42)); flex-shrink: 0;
}
.prod-toolbar { background: linear-gradient(180deg, rgba(255,255,255,0.8), rgba(255,255,255,0.42)); }
.toolbar-left { display: flex; align-items: center; gap: 8px; flex: 1; }
.toolbar-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.step-indicator { display: flex; align-items: center; gap: 8px; }
.step-num {
  width: 26px; height: 26px; border-radius: 10px;
  display: inline-flex; align-items: center; justify-content: center;
  background: rgba(19, 51, 121, 0.08);
  font-family: var(--font-mono); font-size: 10px; font-weight: 800; color: var(--accent-text); letter-spacing: 0.05em;
}
.step-name { font-size: 13px; font-weight: 700; color: var(--text-1); font-family: var(--font-display); }
.char-count { font-size: 12px; color: var(--text-2); font-family: var(--font-mono); }

/* Editor Area */
.step-editor { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.fill-textarea {
  flex: 1; border: none; border-radius: 0; padding: 26px 28px;
  font-size: 13.5px; line-height: 1.9; resize: none; outline: none;
  font-family: var(--font-body); background: linear-gradient(180deg, rgba(255,255,255,0.28), rgba(255,255,255,0.12)); color: var(--text-0);
}
.fill-textarea:focus { box-shadow: none; }

/* Step Empty State */
.step-empty {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  flex: 1; min-height: 300px; gap: 10px; padding: 46px;
  animation: fadeIn 0.3s var(--ease-out);
}
.empty-visual {
  width: 72px; height: 72px; border-radius: 22px;
  background: rgba(255,255,255,0.8); color: var(--accent);
  border: 1px solid rgba(27, 41, 64, 0.08);
  box-shadow: var(--shadow-sm);
  display: flex; align-items: center; justify-content: center;
  margin-bottom: 8px;
}
.empty-title { font-size: 22px; font-weight: 700; font-family: var(--font-display); color: var(--text-0); }
.empty-desc { font-size: 13px; color: var(--text-2); max-width: 420px; text-align: center; line-height: 1.8; }
.empty-error {
  max-width: 480px;
  padding: 10px 14px;
  border-radius: 14px;
  background: rgba(239, 68, 68, 0.1);
  color: var(--error);
  font-size: 12px;
  line-height: 1.7;
  text-align: center;
}
.step-empty-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: center; }

/* Step Loading */
.step-loading {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  flex: 1; gap: 12px;
}
.loading-text { font-size: 13px; color: var(--text-2); }

/* Step Navigator Bubble */
.step-bubble {
  position: static;
  display: flex; align-items: center; gap: 12px;
  padding: 10px 14px 12px;
  background: linear-gradient(180deg, rgba(255,255,255,0.22), rgba(255,255,255,0.58));
  border-top: 1px solid rgba(27, 41, 64, 0.08);
  margin-top: auto;
}
.bubble-btn {
  display: flex; align-items: center; gap: 6px;
  padding: 8px 12px; border-radius: 999px; font-size: 11.5px; font-weight: 500;
  border: 1px solid rgba(27, 41, 64, 0.08); background: rgba(255,255,255,0.84); color: var(--text-2); cursor: pointer;
  transition: all 0.15s; white-space: nowrap;
}
.bubble-btn:hover:not(:disabled) { background: #fff; color: var(--text-0); }
.bubble-btn:disabled { opacity: 0.3; cursor: not-allowed; }
.bubble-btn.primary { margin-left: auto; background: var(--accent-gradient); color: #fff; box-shadow: 0 6px 16px rgba(125, 159, 255, 0.22); border-color: transparent; }
.bubble-btn.primary:hover:not(:disabled) { filter: brightness(1.08); }
.bubble-btn.primary:disabled { filter: none; box-shadow: none; opacity: 0.5; }
.bubble-disabled-reason {
  max-width: 360px;
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.5;
}
.bubble-dots { display: flex; gap: 7px; padding: 0 4px; }
.bubble-dot {
  width: 8px; height: 8px; border-radius: 50%;
  background: rgba(143, 160, 184, 0.4); cursor: pointer; transition: all 0.15s;
  border: none;
}
.bubble-dot.done { background: var(--success); }
.bubble-dot.current { background: var(--accent-dark); transform: scale(1.2); box-shadow: 0 0 0 2px rgba(143, 183, 255, 0.16); }

/* Extract grid */
.extract-stage { flex: 1; min-height: 0; overflow: hidden; padding: 12px 16px; display: grid; grid-template-columns: 280px minmax(0, 1fr) minmax(0, 1fr); gap: 12px; align-items: stretch; }
.extract-summary { padding: 16px; display: flex; flex-direction: column; gap: 14px; align-self: stretch; position: sticky; top: 0; max-height: 100%; }
.extract-summary-kicker { font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--text-2); }
.extract-summary-title { font-size: 20px; line-height: 1.05; font-family: var(--font-display); color: var(--text-0); }
.extract-summary-desc { font-size: 12px; color: var(--text-2); line-height: 1.7; }
.extract-summary-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.extract-summary-stat { padding: 10px 12px; border-radius: 14px; background: rgba(19, 51, 121, 0.05); border: 1px solid rgba(19, 51, 121, 0.08); display: flex; flex-direction: column; gap: 4px; }
.extract-summary-stat span { font-size: 11px; color: var(--text-2); text-transform: uppercase; letter-spacing: 0.08em; }
.extract-summary-stat strong { font-size: 18px; color: var(--text-0); font-family: var(--font-display); }
.extract-summary-note { padding: 10px 12px; border-radius: 14px; background: rgba(255,255,255,0.56); border: 1px solid rgba(27, 41, 64, 0.08); font-size: 11px; line-height: 1.7; color: var(--text-2); }
.extract-card { overflow: hidden; min-height: 0; display: flex; flex-direction: column; }
.extract-card-head {
  display: flex; align-items: center; gap: 8px;
  padding: 11px 14px; font-size: 12px; font-weight: 600;
  border-bottom: 1px solid var(--border); background: var(--bg-1);
  color: var(--text-1);
}
.extract-list { padding: 8px 14px; flex: 1; min-height: 0; overflow-y: auto; }
.extract-row { display: flex; align-items: center; gap: 10px; padding: 7px 0; }
.extract-row + .extract-row { border-top: 1px solid var(--border); }
.char-avatar {
  width: 30px; height: 30px; border-radius: 50%;
  background: var(--accent-bg); color: var(--accent-text);
  display: flex; align-items: center; justify-content: center;
  font-size: 12px; font-weight: 700; flex-shrink: 0;
}
.scene-icon {
  width: 30px; height: 30px; border-radius: 6px;
  background: var(--bg-2); border: 1px solid var(--border);
  display: flex; align-items: center; justify-content: center;
  color: var(--text-2); flex-shrink: 0;
}
.extract-info { min-width: 0; }
.extract-name-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.extract-name { font-size: 13px; font-weight: 600; }
.extract-meta { font-size: 12px; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.extract-meta.wrap { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }

/* Voice grid */
.voice-stage { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 16px; display: grid; grid-template-columns: 280px minmax(0, 1fr); gap: 12px; }
.voice-stage-panel {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  align-self: start;
  position: sticky;
  top: 0;
  min-height: 0;
  max-height: calc(100vh - 210px);
  overflow: hidden;
}
.voice-stage-kicker { font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--text-2); }
.voice-stage-title { font-size: 20px; line-height: 1.05; font-family: var(--font-display); color: var(--text-0); }
.voice-stage-desc { font-size: 12px; color: var(--text-2); line-height: 1.7; }
.voice-stage-stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.voice-stage-stat { padding: 10px 12px; border-radius: 14px; background: rgba(19, 51, 121, 0.05); border: 1px solid rgba(19, 51, 121, 0.08); display: flex; flex-direction: column; gap: 3px; }
.voice-stage-stat-label { font-size: 11px; color: var(--text-2); text-transform: uppercase; letter-spacing: 0.08em; }
.voice-stage-stat strong { font-size: 18px; color: var(--text-0); font-family: var(--font-display); }
.voice-library-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-2);
}
.voice-library {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  overflow-y: auto;
  padding-right: 4px;
}
.voice-library-item { padding: 10px 12px; border-radius: 14px; background: rgba(255,255,255,0.56); border: 1px solid rgba(27, 41, 64, 0.08); display: flex; flex-direction: column; gap: 4px; }
.voice-library-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.voice-library-name { font-size: 13px; font-weight: 700; color: var(--text-0); }
.voice-library-traits { font-size: 11px; color: var(--text-1); }
.voice-library-fit { font-size: 11px; color: var(--text-2); line-height: 1.5; }

.voice-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 12px; align-content: start; }
.voice-card { padding: 16px; display: flex; flex-direction: column; gap: 12px; border-radius: 22px; min-height: 0; }
.voice-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.voice-char { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; }
.voice-name { min-width: 0; flex: 1; }
.voice-name-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.voice-card-copy { min-height: 58px; }
.voice-card-text { font-size: 12px; line-height: 1.7; color: var(--text-2); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.voice-select-block { display: flex; flex-direction: column; gap: 6px; }
.voice-block-label { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--text-2); }
.voice-profile-card { padding: 12px; border-radius: 16px; background: linear-gradient(135deg, rgba(19, 51, 121, 0.08), rgba(255,255,255,0.78)); border: 1px solid rgba(19, 51, 121, 0.1); display: flex; flex-direction: column; gap: 4px; }
.voice-profile-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.voice-profile-name { font-size: 13px; font-weight: 700; color: var(--accent-text); }
.voice-profile-traits { font-size: 11px; color: var(--text-1); }
.voice-profile-fit { font-size: 10px; color: var(--text-2); line-height: 1.5; }
.voice-actions-row { display: flex; align-items: center; gap: 8px; }
.voice-player audio { width: 100%; height: 30px; border-radius: var(--radius); }
.char-avatar.lg { width: 38px; height: 38px; font-size: 16px; }

/* Storyboard overview */
.storyboard-view-toggle {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 30px;
  padding: 2px;
  border: 1px solid rgba(143, 183, 255, 0.18);
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.74);
}
.storyboard-view-toggle-btn {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: rgba(203, 213, 225, 0.76);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
.storyboard-view-toggle-btn:hover {
  color: rgba(248, 250, 252, 0.94);
}
.storyboard-view-toggle-btn.active {
  color: rgba(219, 234, 254, 0.98);
  background: rgba(96, 165, 250, 0.2);
}
.storyboard-overview {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background:
    linear-gradient(180deg, rgba(14, 20, 32, 0.96), rgba(8, 12, 18, 0.94)),
    rgba(8, 12, 18, 0.92);
  overflow: hidden;
}
.storyboard-overview-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.13);
  background: rgba(15, 23, 42, 0.86);
}
.storyboard-overview-title {
  color: rgba(248, 250, 252, 0.96);
  font-size: 15px;
  font-weight: 800;
}
.storyboard-overview-sub {
  margin-top: 3px;
  color: rgba(203, 213, 225, 0.72);
  font-size: 12px;
  line-height: 1.5;
}
.storyboard-overview-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.storyboard-table-shell {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 12px 14px 18px;
}
.storyboard-table {
  width: 100%;
  min-width: 860px;
  border-collapse: separate;
  border-spacing: 0 8px;
  background: transparent;
  border: 0;
  border-radius: 0;
  table-layout: fixed;
}
.storyboard-table th,
.storyboard-table td {
  padding: 13px 14px;
  border-bottom: 0;
  color: rgba(226, 232, 240, 0.88);
  font-size: 12px;
  text-align: left;
  vertical-align: top;
}
.storyboard-table th {
  background: rgba(8, 12, 18, 0.98);
  color: rgba(148, 163, 184, 0.86);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
}
.storyboard-table th:first-child {
  border-top-left-radius: 12px;
  border-bottom-left-radius: 12px;
}
.storyboard-table th:last-child {
  border-top-right-radius: 12px;
  border-bottom-right-radius: 12px;
}
.storyboard-table tbody tr:last-child td {
  border-bottom: 0;
}
.storyboard-table-row {
  cursor: pointer;
  transition: background 0.15s ease, box-shadow 0.15s ease;
}
.storyboard-table-row:nth-child(even) {
  background: transparent;
}
.storyboard-table-row:hover {
  background: transparent;
}
.storyboard-table-row.active {
  box-shadow: inset 3px 0 0 rgba(147, 197, 253, 0.95);
}
.storyboard-table-row td {
  background: rgba(15, 23, 42, 0.72);
  border-top: 1px solid rgba(148, 163, 184, 0.12);
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
}
.storyboard-table-row td:first-child {
  border-left: 1px solid rgba(148, 163, 184, 0.12);
  border-top-left-radius: 12px;
  border-bottom-left-radius: 12px;
}
.storyboard-table-row td:last-child {
  border-right: 1px solid rgba(148, 163, 184, 0.12);
  border-top-right-radius: 12px;
  border-bottom-right-radius: 12px;
}
.storyboard-table-row:hover td {
  background: rgba(30, 41, 59, 0.9);
  border-color: rgba(147, 197, 253, 0.22);
}
.storyboard-table-row.active td {
  background: rgba(30, 64, 112, 0.5);
}
.storyboard-table .col-shot-num {
  width: 78px;
}
.storyboard-table .col-shot-duration {
  width: 72px;
}
.storyboard-table .col-shot-type {
  width: 86px;
}
.storyboard-table .col-shot-context {
  width: 290px;
}
.storyboard-table-num,
.storyboard-table-chip {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  height: 24px;
  padding: 0 7px;
  border-radius: 8px;
  background: rgba(96, 165, 250, 0.13);
  color: rgba(191, 219, 254, 0.96);
  font-size: 11px;
  font-weight: 800;
  white-space: nowrap;
}
.storyboard-table-chip.is-muted {
  background: rgba(148, 163, 184, 0.12);
  color: rgba(203, 213, 225, 0.82);
}
.storyboard-table-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.storyboard-table-main strong,
.storyboard-table-text {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.storyboard-table-main strong {
  color: rgba(248, 250, 252, 0.95);
  font-size: 13px;
}
.storyboard-table-summary {
  display: block;
  min-width: 0;
  overflow: visible;
  color: rgba(226, 232, 240, 0.88);
  font-size: 13px;
  line-height: 1.7;
  white-space: normal;
  word-break: break-word;
}
.storyboard-table-text {
  color: rgba(203, 213, 225, 0.72);
  font-size: 12px;
}
.storyboard-table-text.is-missing {
  color: rgba(251, 191, 36, 0.95);
  font-weight: 800;
}
.storyboard-context-cell {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.storyboard-context-row {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  align-items: baseline;
  gap: 7px;
  min-width: 0;
}
.storyboard-context-label {
  color: rgba(148, 163, 184, 0.82);
  font-size: 10.5px;
  font-weight: 800;
}

/* Storyboard grouping */
.storyboard-grouping {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background:
    linear-gradient(180deg, rgba(14, 20, 32, 0.96), rgba(8, 12, 18, 0.95)),
    rgba(8, 12, 18, 0.92);
  overflow: hidden;
}
.storyboard-grouping-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.13);
  background: rgba(15, 23, 42, 0.86);
}
.storyboard-grouping-notice {
  padding: 9px 16px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
  background: rgba(59, 130, 246, 0.12);
  color: rgba(191, 219, 254, 0.95);
  font-size: 12px;
  line-height: 1.5;
}
.storyboard-grouping-notice.is-error {
  background: rgba(180, 83, 9, 0.18);
  color: rgba(253, 230, 138, 0.98);
}
.storyboard-grouping-body {
  flex: 1;
  min-height: 0;
  display: flex;
  padding: 12px 14px 18px;
  overflow: hidden;
}
.storyboard-grouping-table-card {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, 0.14);
  background: rgba(15, 23, 42, 0.74);
  border-radius: 12px;
}
.segment-grouping-table-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
}
.segment-grouping-table-head strong {
  display: block;
  color: rgba(248, 250, 252, 0.95);
  font-size: 13px;
}
.segment-grouping-table-head span {
  display: block;
  margin-top: 3px;
  color: rgba(203, 213, 225, 0.68);
  font-size: 12px;
  line-height: 1.5;
}
.segment-grouping-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: flex-end;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.segment-grouping-toolbar > span {
  color: rgba(203, 213, 225, 0.76);
  font-size: 12px;
}
.segment-grouping-output-warning {
  margin: 10px 12px 0;
  padding: 9px 11px;
  border: 1px solid rgba(251, 191, 36, 0.28);
  border-radius: 10px;
  background: rgba(69, 26, 3, 0.26);
  color: rgba(253, 230, 138, 0.98);
  font-size: 12px;
  line-height: 1.6;
}
.segment-grouping-table-shell {
  padding-top: 10px;
}
.segment-grouping-table {
  min-width: 1040px;
}
.segment-grouping-table .col-group-select {
  width: 58px;
}
.segment-grouping-table .col-group-segment {
  width: 74px;
}
.segment-grouping-row {
  position: relative;
  user-select: none;
}
.segment-grouping-row.tone-a td { background: rgba(30, 64, 112, 0.34); }
.segment-grouping-row.tone-b td { background: rgba(20, 83, 78, 0.28); }
.segment-grouping-row.tone-c td { background: rgba(113, 63, 18, 0.25); }
.segment-grouping-row.tone-d td { background: rgba(127, 29, 29, 0.24); }
.segment-grouping-row.tone-e td { background: rgba(76, 29, 149, 0.24); }
.segment-grouping-row.tone-f td { background: rgba(124, 45, 18, 0.24); }
.segment-grouping-row:hover td {
  background: rgba(30, 41, 59, 0.92);
  border-color: rgba(147, 197, 253, 0.28);
}
.segment-grouping-row td:first-child {
  box-shadow: inset 4px 0 0 rgba(96, 165, 250, 0.82);
}
.segment-grouping-row.tone-b td:first-child { box-shadow: inset 4px 0 0 rgba(45, 212, 191, 0.78); }
.segment-grouping-row.tone-c td:first-child { box-shadow: inset 4px 0 0 rgba(250, 204, 21, 0.76); }
.segment-grouping-row.tone-d td:first-child { box-shadow: inset 4px 0 0 rgba(248, 113, 113, 0.75); }
.segment-grouping-row.tone-e td:first-child { box-shadow: inset 4px 0 0 rgba(167, 139, 250, 0.78); }
.segment-grouping-row.tone-f td:first-child { box-shadow: inset 4px 0 0 rgba(251, 146, 60, 0.76); }
.segment-grouping-row.is-selected td {
  background: rgba(37, 99, 235, 0.35);
  border-color: rgba(147, 197, 253, 0.36);
}
.segment-grouping-row.is-anchor td {
  border-color: rgba(250, 204, 21, 0.42);
}
.segment-grouping-row.has-duration-warning td {
  border-color: rgba(251, 191, 36, 0.28);
}
.segment-row-check {
  display: inline-flex;
  width: 17px;
  height: 17px;
  border-radius: 5px;
  border: 1px solid rgba(148, 163, 184, 0.48);
  background: rgba(15, 23, 42, 0.7);
}
.segment-row-check.checked {
  border-color: rgba(147, 197, 253, 0.95);
  background: rgba(96, 165, 250, 0.72);
  box-shadow: inset 0 0 0 4px rgba(15, 23, 42, 0.72);
}
.segment-row-segment-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
}
.segment-row-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 34px;
  height: 24px;
  padding: 0 8px;
  border-radius: 8px;
  background: rgba(96, 165, 250, 0.16);
  color: rgba(191, 219, 254, 0.98);
  font-size: 11px;
  font-family: var(--font-mono);
  font-weight: 900;
}
.segment-row-badge.tone-b { background: rgba(45, 212, 191, 0.14); color: rgba(153, 246, 228, 0.96); }
.segment-row-badge.tone-c { background: rgba(250, 204, 21, 0.14); color: rgba(253, 230, 138, 0.98); }
.segment-row-badge.tone-d { background: rgba(248, 113, 113, 0.14); color: rgba(254, 202, 202, 0.96); }
.segment-row-badge.tone-e { background: rgba(167, 139, 250, 0.14); color: rgba(221, 214, 254, 0.98); }
.segment-row-badge.tone-f { background: rgba(251, 146, 60, 0.14); color: rgba(254, 215, 170, 0.98); }
.segment-row-badge.is-warning {
  border: 1px solid rgba(251, 191, 36, 0.38);
}
.segment-row-warning {
  color: rgba(253, 230, 138, 0.9);
  font-size: 10px;
  line-height: 1.25;
}

/* Split layout (storyboard) */
.split-layout {
  flex: 1;
  display: flex;
  min-height: 0;
  overflow: hidden;
  background: rgba(8, 12, 18, 0.28);
}
.shot-list {
  width: 318px;
  flex-shrink: 0;
  overflow-y: auto;
  border-right: 1px solid var(--border);
  background: var(--bg-0);
}
.shot-list-head {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 12px 10px;
  border-bottom: 1px solid rgba(27, 41, 64, 0.06);
  background: rgba(255,255,255,0.92);
  backdrop-filter: blur(10px);
}
.shot-list-title { font-size: 13px; font-weight: 700; color: var(--text-0); }
.shot-list-sub { margin-top: 3px; font-size: 12px; color: var(--text-2); line-height: 1.45; }
.shot-list-head-meta { display: flex; align-items: center; gap: 6px; }
.shot-list-body { padding: 6px; }
.shot-item {
  position: relative; padding: 10px 11px; cursor: pointer;
  border: 1px solid transparent; border-left: 3px solid transparent;
  transition: all 0.15s;
  display: flex; flex-direction: column; gap: 5px;
  border-radius: 14px;
}
.shot-item + .shot-item { margin-top: 6px; }
.shot-item:hover { background: var(--bg-hover); border-color: rgba(27, 41, 64, 0.06); }
.shot-item.is-dragging {
  opacity: 0.55;
  transform: scale(0.985);
}
.shot-item.drop-before::before,
.shot-item.drop-after::after {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  height: 3px;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 2px rgba(255,255,255,0.88);
}
.shot-item.drop-before::before { top: -3px; }
.shot-item.drop-after::after { bottom: -3px; }
.shot-item.active {
  background: var(--bg-0);
  border-left-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent-glow);
  z-index: 1;
}
.shot-item-header { display: flex; align-items: center; gap: 8px; }
.shot-grab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  color: var(--text-2);
  cursor: grab;
  flex-shrink: 0;
}
.shot-item:active .shot-grab { cursor: grabbing; }
.shot-num {
  font-size: 12px; font-family: var(--font-mono); font-weight: 700;
  color: var(--accent); background: var(--accent-bg);
  padding: 2px 6px; border-radius: 4px; flex-shrink: 0;
  letter-spacing: 0;
}
.shot-item.active .shot-num { background: var(--accent); color: #fff; }
.shot-title-chip {
  min-width: 0;
  max-width: 92px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-1);
}
.shot-status { display: flex; gap: 4px; margin-left: auto; flex-shrink: 0; }
.shot-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--bg-3); flex-shrink: 0; }
.shot-dot.has-img { background: var(--success); }
.shot-dot.has-video { background: var(--info); }
.shot-dot.has-dialogue { background: var(--warning); }
.shot-body { }
.shot-desc { font-size: 13.5px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--text-1); }
.shot-item.active .shot-desc { color: var(--text-0); }
.shot-meta { display: flex; align-items: center; gap: 6px; }
.shot-location {
  font-size: 11.5px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.shot-dialogue {
  font-size: 11.5px; color: var(--text-2); margin-top: 2px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  padding-left: 2px; border-left: 2px solid var(--border);
  padding-left: 6px;
}

.detail-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  min-width: 0;
  border-left: 1px solid rgba(143, 183, 255, 0.1);
}
.detail-head { display: flex; align-items: center; gap: 8px; padding: 9px 14px; border-bottom: 1px solid var(--border); flex-shrink: 0; }
.detail-head-copy { display: flex; flex-direction: column; gap: 2px; }
.detail-head-title { font-size: 14px; font-weight: 700; color: var(--text-0); }
.detail-head-sub { font-size: 12px; color: var(--text-2); }
.shot-anchor-inline {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 4px;
}
.shot-anchor-inline label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid rgba(143, 183, 255, 0.18);
  border-radius: 999px;
  background: rgba(143, 183, 255, 0.08);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 700;
}
.shot-anchor-inline input {
  width: 58px;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-1);
  font: inherit;
  font-weight: 600;
}
.shot-anchor-inline input::placeholder { color: var(--text-2); }
.shot-anchor-inline input[readonly] { cursor: default; }
.shot-duration-inline {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 28px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent-text);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 700;
}
.shot-duration-inline input {
  width: 32px;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: right;
}
.shot-duration-inline input:disabled {
  cursor: not-allowed;
  opacity: 0.72;
}
.detail-body { padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
.detail-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(220px, 0.9fr);
  gap: 12px;
  padding: 12px;
  border-radius: 16px;
  background: linear-gradient(135deg, rgba(20,39,82,0.08), rgba(255,255,255,0.68));
  border: 1px solid rgba(27, 41, 64, 0.08);
}
.detail-hero-copy { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.detail-hero-label {
  font-size: 11px; font-weight: 700; letter-spacing: 0.12em;
  text-transform: uppercase; color: var(--text-2);
}
.detail-hero-text { font-size: 14px; color: var(--text-1); line-height: 1.7; }
.detail-hero-textarea {
  min-height: 112px;
  resize: vertical;
}
.detail-status-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.detail-preview-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.detail-preview-card { display: flex; flex-direction: column; gap: 6px; }
.detail-preview-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.detail-preview-title { font-size: 11px; font-weight: 700; color: var(--text-2); }
.detail-preview-media {
  position: relative; aspect-ratio: 16/9; overflow: hidden;
  border-radius: 14px; background: rgba(18,25,42,0.08);
  border: 1px solid rgba(27, 41, 64, 0.08);
}
.detail-preview-media img { width: 100%; height: 100%; object-fit: cover; display: block; }
.detail-preview-empty {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  color: var(--text-2); font-size: 12px;
}
.detail-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 16px;
  background: rgba(255,255,255,0.72);
  border: 1px solid rgba(27, 41, 64, 0.08);
}
.detail-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.detail-section-title { font-size: 13px; font-weight: 700; color: var(--text-0); }
.detail-section-copy { font-size: 12px; color: var(--text-2); }
.reference-type-grid {
  display: grid;
  grid-template-columns: minmax(130px, 0.85fr) minmax(170px, 1fr) minmax(180px, 1.25fr) minmax(160px, 1fr);
  gap: 12px;
}
.reference-type-column {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.reference-type-column + .reference-type-column {
  padding-left: 12px;
  border-left: 1px solid rgba(143, 183, 255, 0.12);
}
.reference-type-title {
  font-size: 11px;
  font-weight: 800;
  color: var(--text-2);
}
.reference-type-column .role-pills {
  max-height: 118px;
  overflow-y: auto;
  padding-right: 2px;
}

/* Field */
.field { display: flex; flex-direction: column; gap: 5px; }
.field-label { font-size: 12.5px; font-weight: 600; color: var(--text-1); }
.field-row { display: flex; gap: 12px; }
.field-grid { display: grid; gap: 12px; }
.field-grid-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.field-grid-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.locked-config {
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  background: rgba(19, 51, 121, 0.08);
  border: 1px solid rgba(19, 51, 121, 0.12);
  color: var(--text-1);
  font-size: 11px;
  font-weight: 600;
}
.locked-config-banner {
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--text-2);
}
.role-pills { display: flex; flex-wrap: wrap; gap: 8px; }
.role-pill {
  height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid rgba(27, 41, 64, 0.12);
  background: rgba(255,255,255,0.86);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
}
.role-pill:hover { border-color: var(--accent); color: var(--text-0); }
.role-pill.active {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
  box-shadow: 0 8px 18px rgba(29, 77, 176, 0.18);
}

/* Production tabs */
.prod-tabs { display: flex; gap: 0; background: var(--bg-2); border-radius: var(--radius); padding: 2px; overflow-x: auto; max-width: 100%; }
.prod-tab {
  display: flex; align-items: center; gap: 4px; padding: 6px 12px; font-size: 12px;
  border: none; background: transparent; color: var(--text-2); cursor: pointer;
  border-radius: calc(var(--radius) - 2px); transition: all 0.15s; font-weight: 500;
}
.prod-tab:hover { color: var(--text-0); }
.prod-tab.active { background: var(--bg-0); color: var(--text-0); font-weight: 600; box-shadow: var(--shadow-xs); }
.prod-tab-badge { font-size: 10px; font-family: var(--font-mono); padding: 0 4px; background: var(--bg-3); border-radius: 99px; }
.prod-tab.active .prod-tab-badge { background: var(--accent-bg); color: var(--accent-text); }

/* Production content */
.prod-content { flex: 1; overflow-y: auto; padding: 12px 16px; display: flex; flex-direction: column; gap: 12px; }
.asset-create-drop-zone {
  position: relative;
}
.asset-create-drop-zone.is-drag-over {
  outline: 1px solid rgba(143, 183, 255, 0.48);
  outline-offset: -4px;
}
.asset-create-drop-overlay {
  position: absolute;
  inset: 12px;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 1px dashed rgba(143, 183, 255, 0.62);
  border-radius: 10px;
  background: rgba(8, 12, 18, 0.72);
  color: var(--text-0);
  font-size: 13px;
  font-weight: 900;
  pointer-events: none;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.04);
}
.prod-section-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.prod-section-bar-split {
  align-items: stretch;
  gap: 6px;
}
.prod-section-summary,
.prod-section-controls {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.prod-section-summary {
  min-height: 24px;
}
.prod-section-controls {
  min-height: 32px;
}
.prod-section-controls .ml-auto {
  margin-left: auto;
}
.stage-model-control {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
}
.stage-model-control-text {
  flex: 0 0 auto;
}
.stage-model-control-video {
  flex: 0 0 auto;
  margin-left: 2px;
  padding-left: 10px;
  border-left: 1px solid rgba(27, 41, 64, 0.10);
}
.stage-model-label {
  flex: 0 0 auto;
  padding: 0;
  font-size: 11px;
  font-weight: 800;
  line-height: 1;
  color: var(--text-2);
  white-space: nowrap;
}
.stage-model-control :deep(.base-select) {
  min-width: 0;
  flex: 0 0 auto;
}
.segment-arrange-panel { margin-bottom: 12px; }
.segment-arrangement-notice {
  margin-bottom: 10px;
  padding: 10px 12px;
  border-radius: 14px;
  font-size: 12px;
  font-weight: 650;
  line-height: 1.5;
  border: 1px solid rgba(27, 41, 64, 0.10);
}
.segment-arrangement-notice.is-processing {
  color: #7a4a00;
  background: rgba(255, 184, 77, 0.16);
  border-color: rgba(255, 184, 77, 0.28);
}
.segment-arrangement-notice.is-error {
  color: #8a1f1f;
  background: rgba(255, 99, 99, 0.12);
  border-color: rgba(255, 99, 99, 0.24);
}
.segment-empty { min-height: 170px; }
.segment-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
  gap: 14px;
}
.segment-card {
  padding: 14px;
  border-radius: 8px;
  transition: border-color 0.16s var(--ease-out), box-shadow 0.16s var(--ease-out), background 0.16s var(--ease-out);
}
.segment-card.is-segment-drop-target {
  border-color: rgba(143, 183, 255, 0.58);
  background: rgba(143, 183, 255, 0.07);
  box-shadow: 0 0 0 3px rgba(143, 183, 255, 0.14);
}
.segment-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
}
.segment-title,
.segment-title-input {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 900;
  color: var(--text-0);
}
.segment-title-input {
  height: 32px;
  padding: 5px 8px;
}
.segment-title-input[readonly],
.segment-desc-input[readonly] {
  border-color: transparent;
  background: transparent;
  box-shadow: none;
}
.segment-desc {
  margin-top: 6px;
  min-height: 34px;
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.segment-desc-input {
  margin-top: 6px;
  min-height: 54px;
  resize: vertical;
  font-size: 12px;
  line-height: 1.45;
}
.duration-control {
  margin-top: 8px;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 8px 10px;
  background: rgba(255,255,255,0.54);
}
.duration-control-compact {
  margin-top: 7px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 8px;
}
.duration-control-head,
.duration-control-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 800;
}
.duration-control-head {
  color: var(--text-1);
}
.duration-control-row {
  margin-top: 6px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.duration-range {
  min-width: 0;
  flex: 1;
  accent-color: var(--accent);
}
.duration-control-compact .duration-range {
  height: 18px;
}
.duration-value {
  min-width: 34px;
  color: var(--text-1);
  font-size: 12px;
  font-weight: 900;
  text-align: right;
}
.duration-saving {
  color: var(--accent-dark);
  font-size: 10px;
  font-weight: 800;
  white-space: nowrap;
}
.duration-number {
  width: 58px;
  height: 30px;
  padding: 4px 6px;
  font-family: var(--font-mono);
  text-align: center;
}
.duration-unit {
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 800;
}
.duration-control-foot {
  margin-top: 5px;
  line-height: 1.35;
}
.segment-shot-row {
  margin-top: 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.segment-shot-chip {
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 2px 7px;
  color: var(--text-2);
  background: var(--bg-0);
  font-size: 10px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.segment-shot-chip.is-boundary-draggable {
  cursor: grab;
  border-color: rgba(143, 183, 255, 0.38);
  color: var(--accent-dark);
  background: rgba(143, 183, 255, 0.08);
}
.segment-shot-chip.is-boundary-draggable:active {
  cursor: grabbing;
}
.segment-shot-chip.is-boundary-dragging {
  opacity: 0.48;
}
.segment-shot-split {
  border: 0;
  border-left: 1px solid var(--border);
  margin: -2px -5px -2px 2px;
  padding: 2px 5px;
  background: transparent;
  color: var(--primary);
  font-size: 10px;
  font-weight: 900;
  cursor: pointer;
}
.segment-shot-split:disabled {
  color: var(--text-2);
  cursor: not-allowed;
}
.segment-boundary-actions {
  margin-top: 8px;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.segment-storyboard-block {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.segment-storyboard-preview {
  min-height: 260px;
  aspect-ratio: 1 / 1;
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
  background: var(--bg-0);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.segment-storyboard-preview img,
.segment-storyboard-empty {
  width: 100%;
  height: 100%;
  min-height: 260px;
  object-fit: contain;
  display: block;
}
.segment-storyboard-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-2);
  font-size: 18px;
  font-weight: 900;
  letter-spacing: 0;
  background:
    linear-gradient(var(--border) 1px, transparent 1px),
    linear-gradient(90deg, var(--border) 1px, transparent 1px),
    var(--bg-1);
  background-size: 33.33% 33.33%;
}
.segment-storyboard-main {
  min-width: 0;
}
.segment-storyboard-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--text-1);
  font-size: 12px;
  font-weight: 900;
}
.segment-storyboard-summary {
  min-height: 86px;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px;
  background: var(--bg-0);
}
.segment-storyboard-summary-title {
  color: var(--text-1);
  font-size: 12px;
  font-weight: 900;
}
.segment-storyboard-summary-copy {
  margin-top: 6px;
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.45;
}
.segment-storyboard-actions {
  margin-top: 6px;
  display: flex;
  gap: 6px;
}
.segment-video-storyboard-ref {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 800;
}
.segment-video-storyboard-thumb {
  width: 58px;
  height: 36px;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg-0);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 800;
  cursor: pointer;
}
.segment-video-storyboard-thumb:disabled {
  cursor: default;
  opacity: 0.7;
}
.segment-video-storyboard-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.repair-title-edit-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.repair-title-input {
  min-width: 0;
  flex: 1;
  height: 32px;
  font-size: 13px;
  font-weight: 900;
}
.repair-readonly-title {
  color: var(--text-0);
  font-size: 13px;
  font-weight: 900;
  line-height: 1.35;
  word-break: break-word;
}
.repair-color-input {
  width: 34px;
  height: 32px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-0);
}
.repair-desc-input {
  margin-top: 8px;
  min-height: 62px;
  font-size: 12px;
  line-height: 1.45;
}
.repair-mode-row {
  margin-top: 8px;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.repair-frame-row {
  margin-top: 8px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.repair-frame-box {
  height: 58px;
  border: 1px dashed var(--border-strong);
  border-radius: 10px;
  overflow: hidden;
  background: var(--bg-0);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 800;
  cursor: pointer;
}
.repair-frame-box:disabled {
  cursor: not-allowed;
  opacity: 0.62;
}
.repair-frame-box img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.dub-grid { display: flex; flex-direction: column; gap: 10px; }
.dub-card { padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; border-radius: 20px; background: linear-gradient(180deg, rgba(255,255,255,0.74), rgba(248,251,255,0.58)); }
.dub-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.dub-copy { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.dub-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dub-desc { font-size: 13px; line-height: 1.6; color: var(--text-1); }
.dub-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 11px; }
.dub-foot { display: flex; align-items: center; gap: 10px; padding-top: 8px; border-top: 1px solid rgba(27, 41, 64, 0.08); }
.dub-audio { flex: 1; min-width: 0; height: 30px; }

.sound-design-note {
  padding: 14px 16px;
  border: 1px solid rgba(54, 83, 138, 0.12);
  border-radius: 18px;
  background:
    radial-gradient(circle at 12% 8%, rgba(74, 120, 220, 0.12), transparent 30%),
    linear-gradient(135deg, rgba(246, 249, 255, 0.92), rgba(250, 252, 255, 0.72));
}
.sound-design-note-title { font-size: 13px; font-weight: 800; color: var(--text-0); }
.sound-design-note-copy { margin-top: 5px; font-size: 12px; line-height: 1.65; color: var(--text-2); }
.sound-design-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 12px; }
.sound-design-card { padding: 14px; display: flex; flex-direction: column; gap: 12px; }
.sound-design-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.sound-design-title { min-width: 0; display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 750; color: var(--text-0); }
.sound-design-title span:last-child {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sound-design-context { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--text-2); }
.sound-design-context span {
  padding: 3px 7px;
  border-radius: 999px;
  background: rgba(26, 38, 62, 0.05);
}
.sound-design-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }

/* Asset grid */
.asset-stage-overview {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0 0 12px;
  padding: 12px;
  border: 1px solid rgba(143, 183, 255, 0.16);
  border-radius: 8px;
  background: rgba(255,255,255,0.72);
}
.asset-stage-overview-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.asset-stage-overview-head > div {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.asset-stage-overview-head strong {
  color: var(--text-0);
  font-size: 14px;
}
.asset-stage-overview-head span:not(.tag) {
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.5;
}
.asset-stage-summary-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.asset-stage-summary-card {
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-0);
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.18s var(--ease-out), background 0.18s var(--ease-out), transform 0.18s var(--ease-out);
}
.asset-stage-summary-card:hover {
  transform: translateY(-1px);
  border-color: rgba(143, 183, 255, 0.26);
}
.asset-stage-summary-card.active {
  border-color: rgba(143, 183, 255, 0.42);
  background: rgba(143, 183, 255, 0.09);
}
.asset-stage-summary-card.is-warning strong {
  color: var(--warning);
}
.asset-stage-summary-card span,
.asset-stage-summary-card small {
  max-width: 100%;
  overflow: hidden;
  color: var(--text-2);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.asset-stage-summary-card strong {
  color: var(--text-0);
  font-size: 18px;
}
.asset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; }
.asset-card {
  position: relative;
  display: flex; flex-direction: column; overflow: hidden;
  transition: transform 0.18s var(--ease-out), box-shadow 0.18s var(--ease-out), border-color 0.18s var(--ease-out);
}
.asset-card:hover { transform: translateY(-2px); box-shadow: 0 16px 30px rgba(20, 32, 54, 0.08); }
.asset-card.is-asset-order-card .asset-cover,
.asset-card.is-asset-order-card .asset-cover .previewable-image {
  cursor: grab;
}
.asset-card.is-asset-order-card .asset-cover:active,
.asset-card.is-asset-order-card .asset-cover:active .previewable-image {
  cursor: grabbing;
}
.asset-card.is-dragging {
  opacity: 0.55;
  transform: scale(0.985);
}
.asset-card.drop-before,
.asset-card.drop-after {
  border-color: rgba(143, 183, 255, 0.46);
  box-shadow: 0 14px 28px rgba(20, 32, 54, 0.08), inset 0 0 0 1px rgba(143, 183, 255, 0.28);
}
.asset-card.drop-before::before,
.asset-card.drop-after::after {
  content: '';
  position: absolute;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 2px rgba(255,255,255,0.88);
  pointer-events: none;
  z-index: 4;
}
.asset-card.drop-before::before { left: 5px; }
.asset-card.drop-after::after { right: 5px; }
.asset-cover { position: relative; aspect-ratio: 1; background: var(--bg-2); overflow: hidden; }
.asset-cover.wide { aspect-ratio: 16/9; }
.asset-cover img { width: 100%; height: 100%; object-fit: cover; }
.previewable-image { cursor: zoom-in; transition: transform 0.18s var(--ease-out), filter 0.18s var(--ease-out); }
.previewable-image:hover { transform: scale(1.015); filter: saturate(1.04); }
.asset-cover-badge {
  position: absolute;
  top: 8px;
  left: 8px;
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(7,11,21,0.58);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
}
.asset-cover-badge.is-ready {
  background: rgba(36, 125, 72, 0.92);
}
.asset-cover-badge.is-pending {
  background: rgba(19, 51, 121, 0.92);
}
.asset-cover-badge.is-failed {
  background: rgba(179, 42, 42, 0.92);
}
.asset-cover-empty { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; color: var(--text-2); }
.asset-cover-generating {
  flex-direction: column;
  gap: 8px;
  background:
    linear-gradient(135deg, rgba(255,255,255,0.36), rgba(226, 232, 240, 0.64)),
    rgba(248, 250, 252, 0.7);
  backdrop-filter: blur(12px);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 800;
}
.asset-cover-loading-dot {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 3px solid rgba(143, 183, 255, 0.22);
  border-top-color: var(--accent);
  animation: spin 0.9s linear infinite;
}
.asset-cover-status-strip {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  min-height: 42px;
  padding: 0 8px 7px;
  box-sizing: border-box;
  background: linear-gradient(
    to top,
    rgba(15, 23, 42, 0.34) 0%,
    rgba(15, 23, 42, 0.12) 55%,
    rgba(15, 23, 42, 0) 100%
  );
  opacity: 0;
  pointer-events: none;
  animation: fade-in-soft 0.36s ease-out forwards;
}
.asset-cover-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: calc(100% - 16px);
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.52);
  color: rgba(255, 255, 255, 0.92);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.35;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.32);
  white-space: nowrap;
}
.asset-cover-status-pulse {
  width: 5px;
  height: 5px;
  flex: 0 0 auto;
  border-radius: 999px;
  background: rgba(191, 219, 254, 0.9);
  box-shadow: 0 0 0 0 rgba(191, 219, 254, 0.36);
  animation: pulse-ring 1.8s ease-out infinite;
}
@keyframes pulse-ring {
  70% { box-shadow: 0 0 0 5px rgba(191, 219, 254, 0); }
  100% { box-shadow: 0 0 0 0 rgba(191, 219, 254, 0); }
}
@keyframes fade-in-soft {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}
.asset-body { padding: 8px 10px; }
.asset-name { font-size: 13px; font-weight: 600; }
.asset-meta { font-size: 11px; }
.asset-meta-row { display: flex; align-items: center; gap: 8px; margin-top: 3px; }
.asset-meta-row .asset-meta { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.asset-foot { display: flex; align-items: center; gap: 4px; padding: 6px 10px; border-top: 1px solid var(--border); }
.asset-pending-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 0 10px 8px;
}
.asset-card-actions-foot {
  gap: 8px;
}
.asset-delete-btn {
  margin-left: auto;
}
.asset-prod-error.is-retained {
  color: var(--warning);
  background: transparent;
  border-color: transparent;
  padding-top: 0;
}
.asset-scope-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: rgba(255,255,255,0.55);
}
.asset-scope-tab {
  border: 0;
  border-radius: 5px;
  padding: 3px 7px;
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
}
.asset-scope-tab.active {
  background: var(--accent);
  color: #fff;
}
.asset-scope-suggestions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 0 10px;
  padding: 10px 12px;
  border: 1px solid rgba(143, 183, 255, 0.18);
  border-radius: 8px;
  background: rgba(143, 183, 255, 0.07);
}
.asset-scope-suggestion-head,
.asset-scope-suggestion-item,
.asset-scope-suggestion-copy {
  display: flex;
  align-items: center;
  gap: 8px;
}
.asset-scope-suggestion-head {
  font-size: 12px;
}
.asset-scope-suggestion-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.asset-scope-suggestion-item {
  min-width: 220px;
  max-width: 100%;
  justify-content: space-between;
  padding: 7px 8px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-0);
}
.asset-scope-suggestion-copy {
  min-width: 0;
  flex: 1;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-2);
}
.asset-scope-suggestion-copy strong {
  max-width: 120px;
  overflow: hidden;
  color: var(--text-1);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.asset-scope-suggestion-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}
.asset-scope-suggestion-error {
  color: var(--danger);
  font-size: 12px;
}
.asset-scope-chip {
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 2px 7px;
  background: var(--bg-0);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 800;
  line-height: 1.4;
  cursor: pointer;
  white-space: nowrap;
}
.asset-scope-chip.is-global {
  border-color: rgba(143, 183, 255, 0.26);
  background: rgba(143, 183, 255, 0.12);
  color: var(--accent-text);
}
.asset-scope-chip.is-custom {
  border-color: rgba(116, 224, 213, 0.28);
  background: var(--cyan-bg);
  color: var(--cyan);
}
.asset-scope-chip.is-pending {
  border-color: rgba(241, 189, 106, 0.3);
  background: var(--warm-bg);
  color: var(--warning);
}
@media (max-width: 900px) {
  .asset-stage-summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.asset-history-strip {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 10px 8px;
  overflow-x: auto;
}
.asset-history-thumb {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  overflow: hidden;
  border: 1.5px solid var(--border);
  border-radius: 7px;
  background: var(--bg-2);
  color: var(--text-2);
  cursor: pointer;
  padding: 0;
}
.asset-history-thumb.is-wide {
  width: 46px;
}
.asset-history-thumb.is-selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}
.asset-history-thumb:disabled {
  cursor: default;
  opacity: 0.72;
}
.asset-history-thumb.is-selected:disabled {
  opacity: 1;
}
.asset-history-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.prod-task-retained {
  color: var(--warning);
  font-size: 10px;
}
.segment-storyboard-main .asset-history-strip {
  padding: 0;
}
.segment-storyboard-main .asset-history-thumb {
  width: 64px;
  height: 48px;
}
.segment-storyboard-main .asset-history-thumb img {
  object-fit: contain;
}
.sr-only-file {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}
.custom-ref-composer {
  display: grid;
  grid-template-columns: minmax(260px, 1.2fr) minmax(260px, 1fr);
  gap: 12px;
  padding: 12px;
}
.custom-ref-fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.custom-ref-source-panel {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.custom-ref-source-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.custom-ref-source-strip {
  display: flex;
  gap: 7px;
  min-height: 72px;
  overflow-x: auto;
  padding-bottom: 2px;
}
.custom-ref-source-thumb {
  width: 84px;
  height: 68px;
  flex: 0 0 auto;
  position: relative;
  overflow: hidden;
  border: 1.5px solid var(--border);
  border-radius: 8px;
  padding: 0;
  background: var(--bg-2);
  cursor: pointer;
}
.custom-ref-source-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.custom-ref-source-thumb span {
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 5px;
  border-radius: 999px;
  background: rgba(8, 13, 24, 0.62);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
}
.custom-ref-source-thumb.is-selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-glow);
}
.custom-ref-compose-actions {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.asset-editor-dialog {
  width: min(980px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.asset-editor-body {
  display: grid;
  grid-template-columns: minmax(280px, 0.9fr) minmax(320px, 1.1fr);
  gap: 16px;
  padding: 14px;
  overflow: auto;
}
.asset-editor-media {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.asset-editor-preview {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 4 / 5;
  overflow: hidden;
  border-radius: 14px;
  background: var(--bg-2);
  border: 1px solid var(--border);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.asset-editor-preview img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: var(--bg-2);
}
.asset-editor-preview.is-drag-over {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-glow);
}
.asset-editor-drop-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 14px;
  background: rgba(8, 12, 18, 0.62);
  color: var(--text-0);
  font-size: 12px;
  font-weight: 800;
  text-align: center;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.16s ease;
}
.asset-editor-preview:hover .asset-editor-drop-overlay,
.asset-editor-preview.is-drag-over .asset-editor-drop-overlay {
  opacity: 1;
}
.asset-editor-preview.is-upload-disabled .asset-editor-drop-overlay {
  opacity: 0;
}
.asset-editor-history {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 2px;
}
.asset-editor-empty-history {
  padding: 10px 12px;
  border: 1px dashed var(--border);
  border-radius: 12px;
  color: var(--text-2);
  font-size: 12px;
}
.asset-editor-version-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.asset-editor-form {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.asset-editor-kind-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.asset-editor-hint {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-2);
}
.asset-editor-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 4px;
}

/* Frame grid */
.frame-grid { display: flex; flex-direction: column; gap: 8px; }
.frame-row {
  display: flex; align-items: center; gap: 14px;
  padding: 12px 14px; cursor: pointer;
  border-radius: var(--radius-lg);
  transition: all 0.15s;
  border: 1.5px solid transparent;
}
.frame-row:hover { background: var(--bg-0); border-color: var(--border); }
.frame-row.active {
  background: var(--bg-0);
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-glow);
}
.frame-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.frame-top { display: flex; align-items: center; gap: 8px; }
.frame-num {
  font-size: 13px; font-family: var(--font-mono); font-weight: 800;
  color: var(--accent);
}
.frame-badge {
  font-size: 11px; font-weight: 600; padding: 2px 8px;
  border-radius: 20px;
  background: var(--accent-bg); color: var(--accent);
  border: 1px solid var(--accent-glow);
  white-space: nowrap;
}
.frame-desc {
  font-size: 12px; line-height: 1.5; color: var(--text-1);
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  overflow: hidden;
}
.frame-meta { display: flex; align-items: center; gap: 6px; }
.frame-thumbs { display: flex; gap: 8px; flex-shrink: 0; }
.frame-thumb-wrap { display: flex; flex-direction: column; gap: 3px; align-items: center; }
.frame-thumb-label { font-size: 11px; font-weight: 600; color: var(--text-2); }
.frame-thumb {
  position: relative; width: 130px; aspect-ratio: 16/9;
  border-radius: 6px; overflow: hidden;
  background: var(--bg-2); cursor: pointer;
  transition: all 0.15s; border: 1.5px solid var(--border);
}
.frame-thumb:hover { border-color: var(--accent); box-shadow: 0 2px 8px rgba(0,0,0,0.2); }
.frame-thumb.is-disabled { cursor: not-allowed; opacity: 0.62; }
.frame-thumb.is-disabled:hover { border-color: var(--border); box-shadow: none; }
.frame-thumb img { width: 100%; height: 100%; object-fit: cover; }
.frame-thumb-empty { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; color: var(--text-2); }
.frame-re {
  position: absolute; top: 3px; right: 3px; width: 18px; height: 18px;
  border-radius: 50%; background: rgba(0,0,0,0.5); color: #fff;
  display: none; align-items: center; justify-content: center;
}
.frame-thumb:hover .frame-re { display: flex; }
.frame-history-strip {
  max-width: 130px;
  padding: 0;
}
.frame-scroll { flex: 1; overflow-y: auto; padding: 10px 12px; }
.dot { width: 7px; height: 7px; border-radius: 50%; background: var(--bg-3); flex-shrink: 0; }
.dot.ok { background: var(--success); }
.dot.pending {
  background: var(--accent-dark);
  box-shadow: 0 0 0 3px rgba(143, 183, 255, 0.16);
}
.dot.failed {
  background: var(--error);
}

/* Prod grid */
.prod-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
.prod-card {
  display: flex; flex-direction: column; overflow: hidden;
  transition: transform 0.18s var(--ease-out), box-shadow 0.18s var(--ease-out), border-color 0.18s var(--ease-out);
  border-radius: 20px;
  background: linear-gradient(180deg, rgba(255,255,255,0.74), rgba(248,251,255,0.58));
}
.prod-card:hover { transform: translateY(-2px); box-shadow: 0 16px 30px rgba(20, 32, 54, 0.08); }
.prod-cover { position: relative; aspect-ratio: 9/16; background: #050505; overflow: hidden; }
.prod-cover img { width: 100%; height: 100%; object-fit: contain; }
.prod-video { width: 100%; height: 100%; object-fit: contain; background: #000; display: block; }
.prod-cover-empty { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; color: var(--text-2); }
.prod-idx {
  position: absolute; top: 5px; left: 5px; font-size: 10px; font-weight: 700;
  font-family: var(--font-mono); background: rgba(0,0,0,0.5); color: #fff; padding: 1px 5px; border-radius: 3px;
}
.prod-overlay-badge {
  position: absolute; bottom: 5px; right: 5px; font-size: 10px; font-weight: 600;
  background: var(--success); color: #fff; padding: 1px 5px; border-radius: 3px;
}
.prod-overlay-badge.repair-badge {
  left: 5px;
  right: auto;
  background: #b45309;
}
.prod-info { padding: 10px 12px 8px; min-width: 0; }
.prod-shot-title {
  font-size: 13px;
  line-height: 1.35;
  font-weight: 800;
  color: var(--text-0);
}
.prod-desc { font-size: 12px; line-height: 1.4; }
.prod-desc-clamped {
  margin-top: 4px;
  line-height: 1.45;
  color: var(--text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.prod-meta-line { margin-top: 5px; font-size: 11px; color: var(--text-2); }
.prod-dots { display: flex; align-items: center; gap: 4px; margin-top: 5px; color: var(--text-2); }
.prod-prompt-status {
  color: rgba(203, 213, 225, 0.82);
}
.prod-task-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--text-2);
}
.prod-task-badge,
.prod-task-inline {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.5;
}
.prod-task-badge.is-processing,
.prod-task-inline.is-processing {
  background: var(--accent-bg);
  color: var(--accent-text);
}
.prod-task-badge.is-completed,
.prod-task-inline.is-completed {
  background: var(--success-bg);
  color: var(--success);
}
.prod-task-badge.is-failed,
.prod-task-inline.is-failed {
  background: rgba(239, 68, 68, 0.12);
  color: var(--error);
}
.prod-task-badge.is-idle,
.prod-task-inline.is-idle {
  background: rgba(148, 163, 184, 0.14);
  color: var(--text-2);
}
.prod-task-note {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--accent-text);
}
.prod-task-warning,
.prod-task-error {
  flex-basis: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 10px;
  line-height: 1.4;
}
.prod-task-warning {
  margin-top: 6px;
  color: var(--warning);
}
.prod-task-error {
  color: var(--error);
}
.prod-task-history {
  display: grid;
  gap: 5px;
  margin-top: 8px;
}
.prod-task-history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 800;
}
.prod-task-history-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px 5px;
  border-radius: 6px;
  font-size: 11px;
  color: var(--text-2);
}
.prod-task-history-item.is-current {
  background: rgba(16, 185, 129, 0.08);
}
.prod-task-current {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.12);
  color: #0f766e;
  font-size: 10px;
  font-weight: 800;
}
.prod-history-use {
  height: 22px;
  padding: 2px 7px;
  font-size: 10px;
}
.prod-error {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--error);
}
.asset-prod-error {
  padding: 0 10px 10px;
}
.prod-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: auto; padding: 8px 10px 10px; border-top: 1px solid rgba(27, 41, 64, 0.08); }
.prod-actions .btn { flex: 1 1 92px; justify-content: center; }
.prod-actions .duration-control-compact { flex: 1 0 100%; margin-top: 0; margin-bottom: 2px; }

/* Image viewer */
.image-viewer-overlay {
  z-index: 120;
  padding: 28px;
  background: rgba(18, 24, 34, 0.68);
  backdrop-filter: blur(10px);
}
.image-preview-overlay {
  z-index: 140;
}
.image-viewer-dialog {
  width: min(1100px, calc(100vw - 56px));
  max-height: calc(100vh - 56px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 24px;
  background: linear-gradient(180deg, rgba(255,255,255,0.96), rgba(248,251,255,0.92));
}
.prompt-editor-dialog {
  width: min(860px, calc(100vw - 56px));
  max-height: calc(100vh - 72px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 22px;
  background: linear-gradient(180deg, rgba(255,255,255,0.98), rgba(248,251,255,0.94));
}
.image-viewer-head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 18px;
  border-bottom: 1px solid rgba(27, 41, 64, 0.08);
}
.image-viewer-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-1);
  font-family: var(--font-display);
}
.image-viewer-body {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  overflow: auto;
  min-height: 0;
}
.image-viewer-img {
  display: block;
  max-width: 100%;
  max-height: calc(100vh - 140px);
  border-radius: 18px;
  box-shadow: 0 18px 48px rgba(8, 14, 24, 0.22);
  background: rgba(255,255,255,0.9);
}
.prompt-editor-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 18px 20px 16px;
  min-height: 0;
}
.prompt-editor-copy {
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-2);
}
.rebreak-plain-card {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: rgba(15, 23, 42, 0.04);
}
.rebreak-plain-title {
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 700;
  color: var(--text);
}
.rebreak-plain-text {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--text-2);
}
.prompt-editor-textarea {
  min-height: 180px;
  max-height: 42vh;
}
.prompt-preview-card {
  padding: 12px 14px;
  border: 1px solid rgba(27, 41, 64, 0.08);
  border-radius: 14px;
  background: rgba(244, 248, 255, 0.76);
}
.prompt-preview-label {
  margin-bottom: 6px;
  font-size: 11px;
  font-weight: 700;
  color: var(--text-2);
}
.prompt-preview-text {
  font-size: 12px;
  line-height: 1.8;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}
.prompt-ref-hit {
  color: var(--accent);
  font-weight: 700;
}
.inline-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
}
.detail-advanced {
  margin-top: 12px;
  border: 1px dashed rgba(27, 41, 64, 0.12);
  border-radius: 14px;
  padding: 12px 14px;
}
.detail-advanced > summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}
.asset-name-input {
  font-weight: 700;
  font-family: var(--font-display);
}

/* Export */
.export-split { flex: 1; display: flex; min-height: 0; }
.export-main { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 32px; }
.export-video { max-width: 720px; width: 100%; border-radius: var(--radius-lg); background: #000; }
.export-bar { display: flex; align-items: center; gap: 12px; margin-top: 16px; width: 100%; max-width: 720px; }
.merge-history-panel { width: 100%; max-width: 720px; margin-top: 14px; display: grid; gap: 8px; }
.merge-history-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; font-weight: 800; color: var(--text-2); }
.merge-history-list { display: grid; gap: 6px; }
.merge-history-item { width: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 7px; padding: 7px 8px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg-card); color: var(--text-2); font-size: 11px; text-align: left; cursor: pointer; }
.merge-history-item:hover:not(:disabled) { border-color: var(--primary); background: rgba(79, 112, 255, 0.06); }
.merge-history-item.is-current { background: rgba(16, 185, 129, 0.08); border-color: rgba(16, 185, 129, 0.28); }
.merge-history-item:disabled { cursor: default; opacity: 0.76; }
.merge-history-use { margin-left: auto; color: var(--primary); font-weight: 800; }
.export-list { width: 240px; flex-shrink: 0; border-left: 1px solid var(--border); display: flex; flex-direction: column; overflow: hidden; }
.export-list-head { padding: 11px 14px; font-size: 11px; font-weight: 700; color: var(--text-2); border-bottom: 1px solid var(--border); text-transform: uppercase; letter-spacing: 0.06em; }
.export-list-body { flex: 1; overflow-y: auto; padding: 6px; }
.exp-row { display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-radius: var(--radius); }
.exp-row:hover { background: var(--bg-hover); }

/* Shared */
.dim { color: var(--text-2); }

/* Dark redesign pass */
.studio {
  padding: 10px;
  gap: 10px;
  background: var(--bg-page);
}
.studio-topbar,
.main {
  background: var(--bg-panel);
  border-color: var(--border);
  box-shadow: var(--shadow-card);
}
.studio-topbar {
  border-radius: 12px;
  padding: 8px 10px;
}
.main {
  border-radius: 12px;
}
.studio-title {
  letter-spacing: 0;
}
.studio-episode-chip,
.studio-meta-pill,
.step-num,
.shot-num,
.shot-title-chip,
.prod-tab-badge {
  background: rgba(15, 22, 32, 0.92);
  border: 1px solid var(--border);
  color: var(--text-1);
}
.studio-meta-pill.is-stage,
.studio-meta-pill.is-progress,
.stage-subnav-item.active,
.prod-tab.active,
.shot-item.active,
.asset-stage-summary-card.active {
  background: var(--accent-bg);
  border-color: rgba(143, 183, 255, 0.28);
  color: var(--accent-text);
}
.back-btn,
.bubble-btn,
.shot-list-head,
.detail-head,
.stage-subnav,
.step-toolbar,
.prod-toolbar {
  background: rgba(8, 12, 18, 0.72);
  border-color: var(--border);
}
.back-btn:hover,
.bubble-btn:hover:not(:disabled),
.stage-subnav-item:hover,
.shot-item:hover {
  background: var(--bg-hover);
  color: var(--text-0);
}
.stage-subnav-item {
  background: rgba(15, 22, 32, 0.76);
  border-color: var(--border);
  border-radius: 8px;
}
.workbench-state-notice {
  background: rgba(15, 22, 32, 0.94);
  border-color: var(--border);
}
.fill-textarea {
  background: rgba(8, 12, 18, 0.82);
}
.empty-visual,
.step-bubble,
.extract-summary-note,
.voice-library-item,
.voice-profile-card,
.detail-hero,
.detail-section,
.detail-preview-media,
.frame-card,
.segment-card,
.segment-storyboard-preview,
.segment-storyboard-main,
.segment-video-storyboard-ref,
.sound-design-note,
.sound-design-card,
.asset-stage-overview,
.asset-stage-summary-card,
.asset-card,
.frame-panel,
.frame-row,
.prod-card,
.dub-card,
.export-panel,
.merge-history-item,
.custom-shot-card,
.video-card,
.dialog,
.modal {
  background: var(--bg-elevated);
  border-color: var(--border);
  box-shadow: var(--shadow-card);
}
.extract-summary-stat,
.voice-stage-stat,
.detail-preview-empty,
.asset-cover-empty,
.segment-storyboard-empty,
.frame-empty,
.prod-empty,
.asset-cover {
  background: rgba(8, 12, 18, 0.82);
  border-color: var(--border);
}
.shot-list {
  background: rgba(9, 13, 20, 0.92);
  border-color: var(--border);
}
.shot-item {
  background: transparent;
  border-color: transparent;
  border-radius: 8px;
}
.shot-item.active .shot-num {
  background: var(--accent);
  color: #07101e;
}
.detail-panel,
.prod-content,
.extract-stage,
.voice-stage {
  background: rgba(8, 12, 18, 0.56);
}
.detail-body,
.prod-content {
  gap: 10px;
}
.prod-tabs {
  background: rgba(8, 12, 18, 0.88);
  border: 1px solid var(--border);
}
.prod-tab.active {
  box-shadow: none;
}
.segment-title-input,
.segment-desc-input,
.asset-name-input {
  background: rgba(8, 12, 18, 0.7);
  color: var(--text-0);
}
.role-pill {
  background: rgba(15, 22, 32, 0.92);
  border-color: var(--border);
  color: var(--text-1);
}
.role-pill:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}
.role-pill.active {
  background: var(--accent-bg);
  border-color: rgba(143, 183, 255, 0.3);
  color: var(--accent-text);
  box-shadow: none;
}
.dialog-mask,
.overlay {
  background: rgba(0, 0, 0, 0.68);
  backdrop-filter: blur(10px);
}
.detail-advanced {
  border-color: var(--border);
  background: rgba(8, 12, 18, 0.44);
}
.export-list {
  background: rgba(9, 13, 20, 0.92);
}

@media (max-width: 1240px) {
  .studio-body {
    grid-template-columns: 1fr;
  }

  .studio-topbar {
    flex-direction: column;
    align-items: stretch;
  }

  .studio-topbar-side {
    justify-content: space-between;
  }

  .split-layout,
  .export-split {
    flex-direction: column;
  }

  .shot-list,
  .export-list {
    width: 100%;
  }

  .detail-panel {
    min-height: 420px;
  }

  .field-grid-4 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .prod-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .image-viewer-overlay {
    padding: 16px;
  }

  .image-viewer-dialog {
    width: calc(100vw - 32px);
    max-height: calc(100vh - 32px);
  }
  .prompt-editor-dialog {
    width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
  }

  .custom-ref-composer {
    grid-template-columns: 1fr;
  }

  .asset-editor-body {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 1040px) {
  .prod-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 860px) {
  .studio {
    height: auto;
    min-height: 100dvh;
    overflow-y: auto;
    padding: 8px;
    gap: 8px;
  }

  .studio-topbar {
    border-radius: 18px;
    gap: 8px;
  }

  .studio-topbar-main {
    width: 100%;
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .studio-identity {
    width: 100%;
  }

  .studio-title {
    max-width: calc(100vw - 64px);
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .studio-meta-row {
    flex-wrap: wrap;
  }

  .studio-topbar-side,
  .studio-actions {
    width: 100%;
    flex-wrap: wrap;
  }

  .studio-actions-secondary {
    align-items: stretch;
  }

  .studio-actions-secondary > * {
    flex: 1 1 auto;
  }

  .studio-actions-secondary .input {
    min-width: 0 !important;
    width: 100%;
  }

  .studio-actions-primary .btn {
    width: 100%;
    min-width: 0;
  }

  .studio-body {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow: visible;
  }

  .main {
    min-height: 620px;
    overflow: visible;
    border-radius: 22px;
  }

  .content-panel {
    overflow: visible;
  }

  .stage-subnav {
    padding: 7px 8px;
  }

  .step-toolbar {
    flex-direction: column;
    align-items: stretch;
    padding: 10px;
  }

  .toolbar-left,
  .toolbar-right {
    width: 100%;
    min-width: 0;
  }

  .toolbar-right > * {
    max-width: 100%;
  }

  .prod-toolbar {
    gap: 8px;
  }

  .prod-tabs {
    width: 100%;
  }

  .prod-tab {
    flex: 1 0 auto;
    justify-content: center;
  }

  .toolbar-right,
  .step-bubble,
  .export-bar {
    flex-wrap: wrap;
  }

  .extract-grid,
  .voice-grid,
  .asset-grid,
  .sound-design-grid,
  .sound-design-fields,
  .prod-grid {
    grid-template-columns: 1fr;
  }

  .prod-content {
    overflow: visible;
    padding: 10px;
  }

  .prod-section-bar {
    align-items: stretch;
  }

  .prod-section-bar > * {
    max-width: 100%;
  }

  .prod-section-bar .stage-model-control {
    width: 100%;
    flex: 1 1 100%;
  }

  .prod-section-bar .ml-auto {
    width: 100%;
    margin-left: 0 !important;
  }

  .prod-section-bar .ml-auto .btn {
    flex: 1 1 120px;
  }

  .prod-section-bar :deep(.base-select) {
    width: auto !important;
    flex: 1 1 104px;
    min-width: 104px;
  }

  .prod-section-bar .inline-check {
    min-height: 30px;
  }

  .segment-list {
    grid-template-columns: 1fr;
  }

  .segment-card {
    padding: 10px;
  }

  .segment-storyboard-actions,
  .prod-actions,
  .repair-mode-row {
    align-items: stretch;
  }

  .segment-storyboard-actions .btn,
  .prod-actions .btn,
  .repair-mode-row .asset-scope-tab {
    flex: 1 1 120px;
    justify-content: center;
  }

  .voice-stage {
    grid-template-columns: 1fr;
  }

  .extract-stage {
    grid-template-columns: 1fr;
  }

  .extract-summary {
    position: static;
  }

  .voice-stage-panel {
    position: static;
    max-height: none;
    overflow: visible;
  }

  .frame-row {
    flex-direction: column;
    align-items: stretch;
  }

  .detail-hero {
    grid-template-columns: 1fr;
  }

  .field-grid-2,
  .field-grid-4 {
    grid-template-columns: 1fr;
  }

  .frame-thumbs {
    width: 100%;
  }

  .frame-thumb {
    width: 100%;
  }

  .segment-storyboard-block {
    grid-template-columns: 1fr;
  }

}
</style>
