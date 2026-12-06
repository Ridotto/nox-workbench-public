<template>
  <div class="settings-layout">
    <aside class="settings-nav">
      <div class="nav-group">
        <div class="nav-group-label">基础</div>
        <button v-for="t in baseTabs" :key="t.id" :class="['nav-item', { active: tab === t.id }]" @click="tab = t.id">
          <component :is="t.icon" :size="14" />
          {{ t.label }}
        </button>
      </div>
      <div class="nav-advanced">
        <label class="advanced-toggle">
          <span>Agent 高级配置</span>
          <input type="checkbox" v-model="showAdvanced" />
          <span class="advanced-slider"></span>
        </label>
        <p class="advanced-note">仅展开 Agent 配置与 Skills。工作台功能和分镜字段保持默认可见。</p>
      </div>
      <div v-if="showAdvanced" class="nav-group">
        <div class="nav-group-label">高级</div>
        <button v-for="t in advancedTabs" :key="t.id" :class="['nav-item', { active: tab === t.id }]" @click="tab = t.id">
          <component :is="t.icon" :size="14" />
          {{ t.label }}
        </button>
      </div>
    </aside>

    <div class="settings-content">

      <!-- ===== AI 服务配置 ===== -->
      <div v-if="tab === 'ai'" class="settings-scroll">
        <div class="settings-head">
            <div class="settings-brand">
              <div class="settings-brand-mark">
                <img :src="noxLogo" alt="NOX" class="settings-brand-logo" />
              </div>
            <div class="settings-brand-copy">
              <div class="settings-brand-kicker">NOX</div>
              <div class="settings-brand-name">NOX</div>
            </div>
          </div>
          <h2 class="settings-title">AI 服务配置</h2>
          <p class="settings-desc">按服务类型手动维护模型配置。工作台创建集时会锁定所选图片、视频和音频能力。</p>
        </div>
        <div class="sections">
          <section v-for="st in serviceTypes" :key="st.type">
            <div class="section-head">
              <div>
                <span class="section-title">{{ st.label }}</span>
                <div class="section-subtitle">{{ serviceMeta[st.type].desc }}</div>
              </div>
              <span v-if="countActive(st.type)" class="tag tag-accent">{{ countActive(st.type) }} 已启用</span>
              <button class="btn btn-ghost btn-sm ml-auto" @click="startAddCfg(st.type)"><Plus :size="13" /> 添加</button>
            </div>
            <div v-if="byType(st.type).length" class="config-table-head">
              <span>服务</span>
              <span>状态</span>
              <span>密钥</span>
              <span>检查</span>
              <span>应用</span>
              <span>开关</span>
              <span>编辑</span>
              <span>删除</span>
            </div>
            <div class="config-list">
              <div v-for="c in byType(st.type)" :key="c.id" class="card config-row">
                <div class="config-info">
                  <div class="config-main">
                    <div class="config-line">
                      <span class="config-provider">{{ c.provider }}</span>
                      <span class="config-name">{{ c.name || `${c.provider}-${c.service_type}` }}</span>
                    </div>
                    <span class="config-model mono truncate">{{ fmtModel(c.model) }}</span>
                    <span class="config-base mono truncate">{{ c.base_url || '未设置 Base URL' }}</span>
                    <span v-if="c.service_type === 'image' && c.image_capabilities" class="config-base truncate">能力：{{ formatImageCapabilitySummary(c.image_capabilities) }}</span>
                    <span v-if="c.service_type === 'video' && c.video_capabilities" class="config-base truncate">能力：{{ formatVideoCapabilitySummary(c.video_capabilities) }}</span>
                  </div>
                </div>
                <span :class="['tag', c.is_usable ? 'tag-success' : 'tag-warning']">{{ configUsableLabel(c) }}</span>
                <span :class="['tag', c.has_api_key ? 'tag-success' : 'tag-error']">{{ c.has_api_key ? '已配 API Key' : '缺 API Key' }}</span>
                <button class="btn btn-ghost btn-sm" @click="testExistingCfg(c)">{{ configTestButtonLabel(c) }}</button>
                <button
                  v-if="c.service_type === 'text'"
                  class="btn btn-ghost btn-sm"
                  :class="{ 'is-applied': isAppliedTextConfig(c) }"
                  :disabled="textConfigApplyingId === c.id || isAppliedTextConfig(c)"
                  @click="applyTextCfg(c)"
                >{{ textConfigApplyingId === c.id ? '应用中' : isAppliedTextConfig(c) ? '已应用' : '应用' }}</button>
                <label class="toggle"><input type="checkbox" :checked="c.is_active" @change="toggleCfg(c)"><span /></label>
                <button class="btn btn-ghost btn-icon" @click="startEditCfg(c)"><Pencil :size="13" /></button>
                <button class="btn btn-ghost btn-icon" @click="delCfg(c.id)"><Trash2 :size="13" /></button>
              </div>
              <p v-if="!byType(st.type).length" class="config-empty">暂无配置</p>
            </div>
          </section>
        </div>
      </div>

      <!-- ===== Agent 配置 ===== -->
      <div v-else-if="tab === 'agents'" class="settings-scroll">
        <div class="settings-head">
            <div class="settings-brand">
              <div class="settings-brand-mark">
                <img :src="noxLogo" alt="NOX" class="settings-brand-logo" />
              </div>
            <div class="settings-brand-copy">
              <div class="settings-brand-kicker">NOX</div>
              <div class="settings-brand-name">NOX</div>
            </div>
          </div>
          <h2 class="settings-title">Agent 配置</h2>
          <p class="settings-desc">高级区只保留 Agent 运行配置。不同链路对模型、提示词和参数的支持不同，保存的是自定义配置，不代表所有参数都会影响每一次运行。</p>
        </div>
        <div class="agent-list">
          <div v-for="a in agentDefs" :key="a.type" class="card agent-card">
            <div class="agent-card-head" @click="toggleAgentEdit(a.type)">
              <div class="agent-type-badge">{{ a.icon }}</div>
              <div style="flex:1;min-width:0">
                <div class="agent-title-line">
                  <span>{{ a.label }}</span>
                </div>
                <div class="agent-meta-line">
                  <span class="dim mono">{{ a.type }}</span>
                </div>
                <div class="agent-truth-copy">{{ a.runtimeDesc }}</div>
              </div>
              <div class="agent-card-actions">
                <span :class="['tag', agentSkillStatus(a.type).className]">{{ agentSkillStatus(a.type).label }}</span>
                <span v-if="getAgentCfg(a.type)" class="tag tag-success">已保存自定义配置</span>
                <span v-else class="tag">默认</span>
                <ChevronDown :size="14" :style="{ transform: editingAgent === a.type ? 'rotate(180deg)' : '', transition: '0.2s' }" />
              </div>
            </div>
            <div v-if="editingAgent === a.type" class="agent-card-body">
              <div class="agent-truth-panel">
                <span>{{ a.configNote }}</span>
              </div>
              <label class="field">
                <span class="field-label">模型 <span class="dim">(留空使用 AI 服务默认)</span></span>
                <BaseSelect v-model="agentForm.model" :options="textModelSelectOptions" placeholder="— 使用 AI 服务默认 —" searchable />
                <span class="field-hint">{{ a.modelNote }}</span>
              </label>
              <div class="field-row">
                <label class="field">
                  <span class="field-label">Temperature</span>
                  <input v-model.number="agentForm.temperature" class="input" type="number" min="0" max="2" step="0.1" />
                </label>
                <label class="field">
                  <span class="field-label">Max Tokens</span>
                  <input v-model.number="agentForm.max_tokens" class="input" type="number" min="100" max="32000" />
                </label>
              </div>
              <div class="field-hint">{{ a.paramNote }}</div>
              <label class="field">
                <span class="field-label">System Prompt</span>
                <textarea v-model="agentForm.system_prompt" class="textarea" rows="12" placeholder="Agent 系统提示词..." />
                <span class="field-hint">{{ a.promptNote }}</span>
              </label>
              <div class="agent-card-foot">
                <button class="btn btn-ghost btn-sm" @click="resetAgentPrompt(a.type)">恢复默认</button>
                <span v-if="agentSaved === a.type" class="tag tag-success" style="margin-left:8px">
                  <Check :size="10" /> 已保存
                </span>
                <button class="btn btn-primary btn-sm ml-auto" :disabled="agentSaving" @click="saveAgentCfg(a.type)">
                  <Loader2 v-if="agentSaving" :size="12" class="animate-spin" />
                  保存
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- ===== Skills 编辑 ===== -->
      <div v-else-if="tab === 'skills'" class="skills-layout">
        <!-- Skill 左侧列表 -->
        <aside class="skills-agent-list">
          <div class="skills-agent-title">规则列表</div>
          <button
            v-for="a in skillSubjectDefs"
            :key="a.type"
            :class="['skills-agent-item', { active: selectedAgent === a.type }]"
            @click="selectAgent(a.type)"
          >
            <span class="agent-type-badge">{{ a.icon }}</span>
            <span class="skills-agent-label">{{ a.label }}</span>
            <span v-if="agentSkillCount(a.type) > 0" class="skill-count-badge">{{ agentSkillCount(a.type) }}</span>
            <span v-if="agentReservedSkillCount(a.type) > 0" class="skill-count-badge reserved">{{ agentReservedSkillCount(a.type) }}</span>
          </button>
        </aside>

        <!-- Skill 管理右侧主区域 -->
        <div class="settings-scroll skills-main">
          <div class="settings-head">
            <div class="settings-brand">
              <div class="settings-brand-mark">
                <img :src="noxLogo" alt="NOX" class="settings-brand-logo" />
              </div>
              <div class="settings-brand-copy">
                <div class="settings-brand-kicker">NOX</div>
                <div class="settings-brand-name">NOX</div>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:10px">
              <span class="agent-type-badge" style="width:32px;height:32px;font-size:16px">{{ selectedAgentIcon }}</span>
              <div>
                <h2 class="settings-title" style="margin:0">{{ selectedAgentLabel }}</h2>
                <div class="dim" style="font-size:12px">{{ selectedAgentType }} — Skills</div>
              </div>
            </div>
            <p class="settings-desc" style="margin-top:10px">Skills 是提示词规则文件。普通规则是否启用看右侧开关；style/use 子规则当前只预留给后续选择器，不会自动注入。</p>
            <div v-if="selectedAgentGuide.length" class="agent-truth-panel skill-guide-panel">
              <div v-for="line in selectedAgentGuide" :key="line" class="skill-guide-line">{{ line }}</div>
            </div>
            <button class="btn btn-primary btn-sm" @click="startAddSkill">
              <Plus :size="13" /> 新增 Skill
            </button>
          </div>

          <!-- 无 skill 提示 -->
          <div v-if="!currentSkills.length" class="step-empty" style="padding:48px 24px">
            <div class="empty-visual">
              <FileText :size="28" />
            </div>
            <div class="empty-title">暂无 Skill 文件</div>
            <div class="empty-desc">{{ selectedAgentSkillState.emptyText }}</div>
          </div>

          <!-- Skill 列表 -->
          <div class="skill-list" v-else>
            <div v-for="s in currentSkills" :key="s.id" :class="['card skill-card', { disabled: !skillDisplayEnabled(s) || isLockedSkill(s), reserved: isReservedStyleUseSkill(s.id), locked: isLockedSkill(s) }]">
              <div class="skill-card-head" @click="toggleSkillEdit(s.id)">
                <FileText :size="14" style="color:var(--accent);flex-shrink:0" />
                <div style="flex:1;min-width:0">
                  <div style="font-weight:600;font-size:13px">{{ s.name }}</div>
                  <div class="dim" style="font-size:11px">{{ s.description }}</div>
                  <div v-if="isReservedStyleUseSkill(s.id)" class="skill-inert-note">
                    当前不会自动注入；这是给后续风格/用途选择器预留的子规则，启用开关只保存文件状态。
                  </div>
                  <div v-if="isLockedSkill(s)" class="skill-inert-note">
                    当前是未来能力占位：保持关闭，不能编辑、启用或删除。
                    <span v-if="s.lock_reason">原因：{{ s.lock_reason }}</span>
                    <span v-if="s.unlock_requires">解锁条件：{{ s.unlock_requires }}</span>
                  </div>
                </div>
                <label class="toggle skill-enable-toggle" @click.stop>
                  <input type="checkbox" :checked="skillDisplayEnabled(s)" :disabled="!canToggleSkill(s)" @change="toggleSkillEnabled(s, $event)" />
                  <span />
                </label>
                <button
                  type="button"
                  class="btn btn-ghost btn-icon skill-delete-btn"
                  title="删除 Skill"
                  aria-label="删除 Skill"
                  :disabled="!canDeleteSkill(s)"
                  @click.stop="deleteSkill(s)"
                >
                  <Trash2 :size="13" />
                </button>
                <ChevronDown :size="14" :style="{ transform: editingSkill === s.id ? 'rotate(180deg)' : '', transition: '0.2s' }" />
              </div>
              <div v-if="editingSkill === s.id" class="skill-card-body">
                <textarea
                  v-model="skillContent"
                  :readonly="!canEditSkill(s)"
                  class="textarea mono"
                  rows="20"
                  style="font-size:12px;line-height:1.6"
                  placeholder="编写 SKILL.md 内容..."
                />
                <div class="skill-card-foot">
                  <span class="dim" style="font-size:11px">skills/{{ s.id }}/SKILL.md</span>
                  <span v-if="skillSaved === s.id" class="tag tag-success" style="margin-left:8px">
                    <Check :size="10" /> 已应用
                  </span>
                  <button class="btn btn-primary btn-sm ml-auto" :disabled="skillSaving || !canEditSkill(s)" @click="saveSkill(s.id)">
                    <Loader2 v-if="skillSaving" :size="12" class="animate-spin" />
                    保存并应用
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- AI Config Dialog -->
    <div v-if="cfgDialog" class="overlay" @click.self="cfgDialog = false">
      <div class="modal card config-modal" v-bind="credentialDialogAttrs">
        <div class="config-modal-head">
          <div>
            <div class="setup-kicker">{{ cfgEditId ? 'Edit Config' : 'New Config' }}</div>
            <h2 class="modal-title">{{ cfgEditId ? '编辑服务配置' : `添加${serviceMeta[cfgForm.service_type].label}服务` }}</h2>
            <div class="modal-note">选择实际兼容协议，或复用已保存的自定义中转；自定义选项可选保存 API Key。</div>
          </div>
          <span class="tag tag-accent">{{ serviceMeta[cfgForm.service_type].label }}</span>
        </div>
        <label class="field">
          <span class="field-label">配置名称</span>
          <input v-model="cfgForm.name" class="input" placeholder="如 我的图像服务" name="hb-config-title" v-bind="plainSettingsInputAttrs" />
        </label>
        <label class="field">
          <span class="field-label">服务商显示名</span>
          <input v-model="cfgForm.provider" class="input" placeholder="如 ChatFire / 自定义中转 / 我的代理" name="hb-provider-label" v-bind="plainSettingsInputAttrs" />
        </label>
        <div class="field">
          <div class="field-label-row">
            <span class="field-label">兼容协议</span>
          </div>
          <BaseSelect v-model="cfgForm.protocolProfile" :options="protocolSelectOptions" placeholder="选择兼容协议或已保存的中转" searchable />
          <span class="field-hint">第三方中转先选它实际兼容的协议；保存成自定义选项后，下次会自动带出 Base URL 和可选 API Key。</span>
          <div v-if="protocolProfileHelp" class="profile-help-card">{{ protocolProfileHelp }}</div>
          <div v-if="selectedProviderProfile" class="profile-summary">
            <div>
              <strong>{{ selectedProviderProfile.display_name || selectedProviderProfile.name }}</strong>
              <span class="dim">使用 {{ selectedProviderProfile.provider }} 兼容协议</span>
              <span v-if="selectedProviderProfile.has_api_key" class="tag tag-success">含 API Key</span>
            </div>
            <div class="profile-actions">
              <button type="button" class="btn btn-ghost btn-xs" @click="startProviderProfileEdit">编辑选项</button>
              <button type="button" class="btn btn-ghost btn-xs" @click="deleteProviderProfile">删除选项</button>
            </div>
          </div>
        </div>
        <div v-if="providerProfileEditor" class="profile-editor">
          <div class="profile-editor-head">
            <div>
              <strong>{{ providerProfileEditId ? '编辑自定义中转选项' : '保存自定义中转选项' }}</strong>
              <p>这里保存可复用的中转信息，API Key 可选保存，保存后不会在下拉里明文展示。</p>
            </div>
          </div>
          <div class="field-row">
            <label class="field">
              <span class="field-label">选项名称</span>
              <input v-model="providerProfileForm.displayName" class="input" placeholder="如 我的 GPT 中转" name="hb-provider-profile-name" v-bind="plainSettingsInputAttrs" />
            </label>
            <label class="field">
              <span class="field-label">实际兼容协议</span>
              <BaseSelect v-model="providerProfileForm.protocol" :options="providerProtocolOptions" placeholder="选择协议" searchable />
            </label>
          </div>
          <label class="field">
            <span class="field-label">Base URL</span>
            <input v-model="providerProfileForm.defaultUrl" class="input" placeholder="https://..." name="hb-provider-profile-url" v-bind="plainSettingsInputAttrs" />
          </label>
          <label class="field credential-field">
            <span class="field-label">API Key（可选）</span>
            <span class="credential-input-wrap">
              <input
                v-model="providerProfileForm.apiKey"
                class="input credential-input"
                type="text"
                :placeholder="providerProfileEditId ? '留空则保留已保存的 API Key' : '保存后选择该选项可直接复用'"
                name="hb-provider-profile-token"
                v-bind="credentialInputAttrs"
              />
            </span>
            <span class="field-hint">保存后不会在下拉列表明文展示；测试和保存配置时可自动使用。</span>
            <span v-if="!providerProfileEditId && cfgEditId && cfgHasStoredApiKey && !providerProfileForm.apiKey" class="field-hint">留空会复用当前 AI 服务配置已保存的 API Key。</span>
          </label>
          <label class="field">
            <span class="field-label">预置模型（可选，逗号分隔）</span>
            <input v-model="providerProfileForm.presetModelStr" class="input" placeholder="如 gpt-5.4, gpt-image-2" name="hb-provider-profile-models" v-bind="plainSettingsInputAttrs" />
          </label>
          <div class="profile-editor-actions">
            <button type="button" class="btn btn-ghost btn-sm" :disabled="providerProfileSaving" @click="providerProfileEditor = false">取消</button>
            <button type="button" class="btn btn-primary btn-sm" :disabled="providerProfileSaving" @click="saveProviderProfile">保存自定义选项</button>
          </div>
        </div>
        <label class="field">
          <span class="field-label">优先级</span>
          <input v-model.number="cfgForm.priority" class="input" type="number" min="0" max="999" name="hb-priority-order" autocomplete="off" data-form-type="other" />
          <span class="field-hint">数值越高越优先。工作台默认会优先使用同类型里优先级最高的启用配置。</span>
        </label>
        <label class="field credential-field">
          <span class="field-label">{{ credentialFieldLabel }}</span>
          <span class="credential-input-wrap">
            <input
              v-model="cfgForm.api_key"
              :class="['input credential-input', { 'is-masked': isCredentialMasked('config', cfgForm.api_key) }]"
              type="text"
              :placeholder="credentialPlaceholder"
              name="hb-service-token"
              :aria-label="credentialFieldLabel"
              v-bind="credentialInputAttrs"
              @focus="focusCredentialField('config')"
              @blur="blurCredentialField('config')"
            />
            <span v-if="isCredentialMasked('config', cfgForm.api_key)" class="credential-mask" aria-hidden="true">{{ maskCredential(cfgForm.api_key) }}</span>
          </span>
          <span class="field-hint">按普通文本字段处理，避免浏览器误判为登录密码。</span>
          <span v-if="cfgEditId && cfgHasStoredApiKey && !cfgForm.api_key" class="field-hint">已保存 API Key，留空会保留原 Key；要更换时再粘贴新的。</span>
          <span v-if="selectedProviderProfile?.has_api_key && !cfgForm.api_key" class="field-hint">当前自定义选项已保存 API Key，这里留空也可以测试和保存。</span>
        </label>
        <label class="field">
          <span class="field-label">Base URL</span>
          <input v-model="cfgForm.base_url" class="input" :placeholder="baseUrlPlaceholder" name="hb-service-endpoint" v-bind="plainSettingsInputAttrs" />
          <span v-if="baseUrlHint" class="field-hint">{{ baseUrlHint }}</span>
        </label>
        <div class="endpoint-hint">
          <span class="dim">实际端点前缀：</span>
          <span class="mono">{{ endpointHint }}</span>
        </div>
        <label class="field">
          <span class="field-label">模型（必填，逗号分隔）</span>
          <input v-model="cfgForm.modelStr" class="input" placeholder="model-name" name="hb-model-list" v-bind="plainSettingsInputAttrs" />
          <span v-if="modelDiscoveryHint" class="field-hint">{{ modelDiscoveryHint }}</span>
        </label>
        <div v-if="cfgFetchedQueryUrl" class="field-row">
          <span class="field-hint mono">来源：{{ cfgFetchedQueryUrl }}</span>
        </div>
        <label v-if="cfgFetchedModelOptions.length" class="field">
          <span class="field-label">抓取到的模型（{{ cfgFetchedModelOptions.length }} 个）</span>
          <BaseSelect
            v-model="cfgFetchedModel"
            :options="cfgFetchedModelOptions"
            placeholder="选择模型"
            searchable
            :max-dropdown-height="720"
            :max-options-height="620"
          />
          <span class="field-hint">选择后会自动写回上面的模型字段，你也可以继续手动改。</span>
        </label>
        <div v-if="cfgForm.service_type === 'image' && cfgEffectiveImageCapabilities" class="video-capability-card">
          <div class="video-capability-head">
            <div>
              <strong>图片模型能力</strong>
              <p>画幅和清晰度来自后端能力声明；前端只显示标签，生成时发送真实模型参数。</p>
            </div>
            <span class="tag">{{ formatImageCapabilitySummary(cfgEffectiveImageCapabilities) }}</span>
          </div>
          <div class="field-hint">
            可选：{{ formatImageSizeLabels(cfgEffectiveImageCapabilities).join('、') || '默认尺寸' }}
          </div>
        </div>
        <div v-if="cfgForm.service_type === 'video'" class="video-capability-card">
          <div class="video-capability-head">
            <div>
              <strong>视频模型能力</strong>
              <p>控制镜头时长校验和参考图数量；留空则使用当前兼容协议默认能力。</p>
            </div>
            <span v-if="cfgEffectiveVideoCapabilities" class="tag">当前默认 {{ formatVideoCapabilitySummary(cfgEffectiveVideoCapabilities) }}</span>
          </div>
          <div class="field-row">
            <label class="field">
              <span class="field-label">镜头时长范围</span>
              <div class="duration-inline">
                <input v-model="cfgForm.videoMinDuration" class="input" type="number" min="1" step="1" placeholder="最短" name="hb-video-min-duration" autocomplete="off" />
                <span>到</span>
                <input v-model="cfgForm.videoMaxDuration" class="input" type="number" min="1" step="1" placeholder="最长" name="hb-video-max-duration" autocomplete="off" />
                <span>秒</span>
              </div>
              <span class="field-hint">产品上限仍由视频生成环节校验；不要填模型未支持的时长。</span>
            </label>
            <label class="field">
              <span class="field-label">参考图上限</span>
              <input v-model="cfgForm.videoMaxReferenceImages" class="input" type="number" min="1" step="1" placeholder="Seedance 9，其他 6" name="hb-video-max-reference-images" autocomplete="off" />
              <span class="field-hint">控制视频 Prompt 弹窗和后端最终发送的图片参考数量。</span>
            </label>
          </div>
          <label class="field">
            <span class="field-label">能力备注</span>
            <textarea v-model="cfgForm.videoCapabilityNotes" class="textarea" rows="3" placeholder="每行一条备注，例如：Seedance 2.0 支持 4-15s" />
          </label>
          <button type="button" class="btn btn-ghost btn-sm video-capability-reset" @click="clearVideoCapabilityOverride">清空覆盖，使用默认能力</button>
        </div>
        <div v-if="cfgTestResult" class="test-result" :class="{ ok: cfgTestResult.reachable, bad: !cfgTestResult.reachable }">
          <div class="test-result-head">
            <span class="tag" :class="cfgTestResult.reachable ? 'tag-success' : 'tag-error'">{{ cfgTestResult.status || 'ERROR' }}</span>
            <span>{{ cfgTestResult.message }}</span>
          </div>
          <div class="mono test-result-url">{{ cfgTestResult.method }} {{ cfgTestResult.url }}</div>
          <div v-if="cfgTestResult.response_preview" class="mono test-result-preview">{{ cfgTestResult.response_preview }}</div>
        </div>
        <div class="modal-actions">
            <button
              v-if="showSaveCustomProfileAction"
              type="button"
              class="btn btn-ghost"
              :disabled="cfgTesting || providerProfileSaving"
              @click="startProviderProfileCreate"
            >保存当前为自定义选项</button>
            <span v-if="showSaveCustomProfileAction" class="modal-actions-spacer"></span>
            <button type="button" class="btn btn-ghost" :disabled="cfgTesting" @click="testDraftCfg">
              <Loader2 v-if="cfgTesting" :size="12" class="animate-spin" />
              <span v-else>{{ testConfigButtonLabel }}</span>
            </button>
            <button type="button" class="btn" @click="cfgDialog = false">取消</button>
            <button type="button" class="btn btn-primary" @click="saveCfg">保存</button>
          </div>
      </div>
    </div>

    <!-- Add Skill Dialog -->
    <div v-if="addSkillDialog" class="overlay" @click.self="addSkillDialog = false">
      <form class="modal card" @submit.prevent="confirmAddSkill">
        <h2 class="modal-title">新增 Skill — {{ selectedAgentLabel }}</h2>
        <label class="field">
          <span class="field-label">Skill 目录名 <span class="dim">(英文，唯一)</span></span>
          <input v-model="newSkillForm.id" class="input" placeholder="如 custom-extraction" />
        </label>
        <label class="field">
          <span class="field-label">名称</span>
          <input v-model="newSkillForm.name" class="input" placeholder="如 自定义提取规则" />
        </label>
        <label class="field">
          <span class="field-label">描述</span>
          <input v-model="newSkillForm.description" class="input" placeholder="简短描述此 Skill 的用途" />
        </label>
        <div class="modal-actions">
          <button type="button" class="btn" @click="addSkillDialog = false">取消</button>
          <button type="submit" class="btn btn-primary" :disabled="!newSkillForm.id">创建</button>
        </div>
      </form>
    </div>
  </div>
</template>

<script setup>
import { Plus, Pencil, Trash2, FileText, ChevronDown, Check, Loader2, Bot, Cpu } from 'lucide-vue-next'
import BaseSelect from '~/components/BaseSelect.vue'
import { toast } from 'vue-sonner'
import { aiConfigAPI, aiProvidersAPI, agentConfigAPI, skillsAPI } from '~/composables/useApi'
import noxLogo from '~/assets/nox-logo.png'
const tab = ref('ai')
const showAdvanced = ref(true)
const { confirm: dialogConfirm } = useDialog()
const baseTabs = [
  { id: 'ai', label: 'AI 服务', icon: Cpu },
]
const advancedTabs = [
  { id: 'agents', label: 'Agent 配置', icon: Bot },
  { id: 'skills', label: 'Skills', icon: FileText },
]
watch(showAdvanced, (v) => {
  if (!v && tab.value !== 'ai') tab.value = 'ai'
})

// ===== AI Service Configs =====
const cfgs = ref([])
const cfgDialog = ref(false)
const cfgEditId = ref(null)
const cfgTesting = ref(false)
const cfgTestResult = ref(null)
const cfgFetchedModel = ref('')
const cfgFetchedModels = ref([])
const cfgFetchedQueryUrl = ref('')
const cfgHasStoredApiKey = ref(false)
const cfgEffectiveImageCapabilities = ref(null)
const cfgEffectiveVideoCapabilities = ref(null)
const textConfigApplyingId = ref(null)
const cfgForm = reactive({
  name: '',
  provider: '',
  protocol: '',
  protocolProfile: '',
  api_key: '',
  base_url: '',
  modelStr: '',
  service_type: 'text',
  priority: 0,
  videoMinDuration: '',
  videoMaxDuration: '',
  videoMaxReferenceImages: '',
  videoCapabilityNotes: '',
})
const fallbackProtocolCatalog = [
  { protocol: 'ali', display_name: '阿里云百炼', endpoint_prefix: '/api/v1', model_discovery_service_types: [], runtime_service_types: ['image', 'video'], base_url_hints: {} },
  { protocol: 'chatfire', display_name: 'ChatFire / OpenAI 兼容', endpoint_prefix: '/v1', model_discovery_service_types: ['text', 'image', 'video'], runtime_service_types: ['text', 'image'], base_url_hints: {} },
  { protocol: 'cool', display_name: 'Cool API 网关', endpoint_prefix: '/v1/cool', model_discovery_service_types: ['video'], runtime_service_types: ['video'], base_url_hints: { video: 'Cool API Base URL 通常填：https://api.mjapi.cc.cd' } },
  { protocol: 'deepwl-seedance', display_name: 'DeepWL / 多元探索 Seedance', endpoint_prefix: '/v1', model_discovery_service_types: [], runtime_service_types: ['video'], base_url_hints: { video: 'DeepWL / 多元探索 Base URL 通常填：https://zx1.deepwl.net' } },
  { protocol: 'gemini', display_name: 'Gemini', endpoint_prefix: '/v1beta', model_discovery_service_types: ['text', 'image', 'video'], runtime_service_types: ['image'], base_url_hints: {} },
  { protocol: 'minimax', display_name: 'MiniMax', endpoint_prefix: '/v1', model_discovery_service_types: [], runtime_service_types: ['text', 'image', 'video', 'audio'], base_url_hints: {} },
  { protocol: 'openai', display_name: 'OpenAI 兼容', endpoint_prefix: '/v1', model_discovery_service_types: ['text', 'image', 'video'], runtime_service_types: ['text', 'image'], base_url_hints: {} },
  { protocol: 'openrouter', display_name: 'OpenRouter', endpoint_prefix: '/v1', model_discovery_service_types: ['text', 'image', 'video'], runtime_service_types: ['text'], base_url_hints: {} },
  { protocol: 'vidu', display_name: 'Vidu', endpoint_prefix: '/ent/v2', model_discovery_service_types: [], runtime_service_types: ['video'], base_url_hints: {} },
  {
    protocol: 'volcengine',
    display_name: '火山方舟 / 即梦',
    endpoint_prefix: '/api/v3',
    model_discovery_service_types: ['text', 'image', 'video'],
    runtime_service_types: ['text', 'image', 'video'],
    base_url_hints: {
      text: '火山方舟文本模型官方 Base URL 通常填：https://ark.cn-beijing.volces.com',
      image: 'Seedream / 即梦生图官方 Base URL 通常填：https://ark.cn-beijing.volces.com',
      video: 'Seedance 官方 Base URL 通常填：https://ark.cn-beijing.volces.com',
    },
  },
]
const protocolCatalog = ref([...fallbackProtocolCatalog])
const providerProfiles = ref([])
const providerProfileEditor = ref(false)
const providerProfileSaving = ref(false)
const providerProfileEditId = ref(null)
const providerProfileForm = reactive({ displayName: '', protocol: 'openai', defaultUrl: '', queryEndpoint: '', apiKey: '', presetModelStr: '', description: '' })
const focusedCredentialField = ref('')
const credentialDialogAttrs = {
  autocomplete: 'off',
  'data-form-type': 'other',
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-bwignore': 'true',
  'data-protonpass-ignore': 'true',
  'data-keeper-ignore': 'true',
}
const plainSettingsInputAttrs = {
  autocomplete: 'off',
  autocapitalize: 'off',
  autocorrect: 'off',
  spellcheck: 'false',
  'data-form-type': 'other',
}
const credentialInputAttrs = {
  ...plainSettingsInputAttrs,
  autocomplete: 'new-password',
  inputmode: 'text',
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-bwignore': 'true',
  'data-protonpass-ignore': 'true',
  'data-keeper-ignore': 'true',
}
function focusCredentialField(field) {
  focusedCredentialField.value = field
}
function blurCredentialField(field) {
  if (focusedCredentialField.value === field) focusedCredentialField.value = ''
}
function isCredentialMasked(field, value) {
  return Boolean(value) && focusedCredentialField.value !== field
}
function maskCredential(value) {
  return '*'.repeat(Math.min(String(value || '').length, 64))
}
const serviceTypes = [{ type: 'text', label: '文本' }, { type: 'image', label: '图片' }, { type: 'video', label: '视频' }, { type: 'audio', label: '音频' }]
const CUSTOM_PROTOCOL_OPTION_VALUE = 'custom:new'
const CUSTOM_PROTOCOL_FALLBACK = 'openai'
const PROTOCOL_OPTION_PREFIX = 'protocol:'
const modelPullServiceTypes = ['text', 'image', 'video']
const protocolMetaByName = computed(() => {
  const map = new Map()
  protocolCatalog.value.forEach(item => map.set(item.protocol, item))
  return map
})
function protocolRuntimeServiceTypes(protocol) {
  const meta = protocolMetaByName.value.get(String(protocol || '').trim().toLowerCase())
  const values = meta?.runtime_service_types || meta?.runtimeServiceTypes || []
  return Array.isArray(values) ? values.map(item => String(item || '').trim().toLowerCase()).filter(Boolean) : []
}
function protocolSupportsService(protocol, serviceType = cfgForm.service_type) {
  return protocolRuntimeServiceTypes(protocol).includes(String(serviceType || '').trim().toLowerCase())
}
const knownProtocols = computed(() => {
  const values = new Set(protocolCatalog.value.map(item => item.protocol))
  providerProfiles.value.forEach(profile => {
    if (profile.provider) values.add(profile.provider)
  })
  return Array.from(values).filter(Boolean).sort((a, b) => a.localeCompare(b))
})
const providerProtocolOptions = computed(() => knownProtocols.value
  .filter(protocol => protocolSupportsService(protocol))
  .map(protocol => ({
    label: protocolMetaByName.value.get(protocol)?.display_name || protocol,
    value: protocol,
  })))
const protocolOptions = computed(() => {
  const options = providerProtocolOptions.value.map(item => ({ label: item.label, value: `${PROTOCOL_OPTION_PREFIX}${item.value}` }))
  if (modelPullServiceTypes.includes(cfgForm.service_type) && protocolSupportsService(CUSTOM_PROTOCOL_FALLBACK)) {
    options.push({ label: '新建自定义中转选项', value: CUSTOM_PROTOCOL_OPTION_VALUE })
  }
  return options
})
const customProviderProfiles = computed(() => providerProfiles.value.filter(profile =>
  profile.is_custom
  && profile.is_active !== false
  && profile.service_type === cfgForm.service_type
  && protocolSupportsService(profile.provider, cfgForm.service_type)
  && modelPullServiceTypes.includes(cfgForm.service_type),
))
const protocolSelectOptions = computed(() => {
  const groups = [{ label: '兼容协议', options: protocolOptions.value }]
  if (customProviderProfiles.value.length) {
    groups.push({
      label: '已保存的自定义中转',
      options: customProviderProfiles.value.map(profile => ({
        label: `${profile.display_name || profile.name} · ${profile.provider}`,
        value: `profile:${profile.id}`,
      })),
    })
  }
  return groups
})
const cfgFetchedModelOptions = computed(() => cfgFetchedModels.value.map(model => ({ label: model, value: model })))
const serviceMeta = {
  text: { label: '文本', desc: '剧本改写、角色/场景/道具提取、分镜拆解等 Agent 文本能力' },
  image: { label: '图片', desc: '角色图、场景图、故事板图与其他静态参考图生成' },
  video: { label: '视频', desc: 'AI 镜头视频生成，支持单图、多图和多模态引用模式' },
  audio: { label: '音频', desc: '角色试听、旁白与对白语音生成' },
}
const selectedProviderProfile = computed(() => {
  const id = Number(String(cfgForm.protocolProfile || '').replace('profile:', ''))
  if (!id) return null
  return providerProfiles.value.find(profile => Number(profile.id) === id) || null
})
const canUseCustomProviderProfiles = computed(() => modelPullServiceTypes.includes(cfgForm.service_type))
const isCustomProtocolSelected = computed(() => cfgForm.protocolProfile === CUSTOM_PROTOCOL_OPTION_VALUE)
const showSaveCustomProfileAction = computed(() => canUseCustomProviderProfiles.value && isCustomProtocolSelected.value)
const selectedProfileId = computed(() => selectedProviderProfile.value?.id || null)
const protocolProfileHelp = computed(() => {
  if (selectedProviderProfile.value) {
    return '当前复用的是已保存的自定义中转选项：会自动带出 Base URL、预置模型，并可在测试/保存时复用它保存过的 API Key。'
  }
  if (isCustomProtocolSelected.value) {
    return '当前是新建自定义中转选项：先填写这次配置，确认可用后点左下角「保存当前为自定义选项」，以后就不用重复填 Base URL 和模型。'
  }
  if (cfgForm.protocol) {
    return '当前选择的是内置兼容协议：它只决定接口格式和端点前缀，Base URL、API Key、模型仍保存在这条 AI 服务配置里。'
  }
  return ''
})

function normalizeText(value) {
  return String(value || '').trim()
}

function getVideoCapabilitiesOverride(settings) {
  const raw = settings?.video_capabilities || settings?.videoCapabilities
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
}

function getCapabilityValue(caps, snakeKey, camelKey) {
  return caps?.[snakeKey] ?? caps?.[camelKey]
}

function setVideoCapabilityForm(caps = null) {
  const notes = getCapabilityValue(caps, 'notes', 'notes')
  cfgForm.videoMinDuration = getCapabilityValue(caps, 'min_duration_seconds', 'minDurationSeconds') ?? ''
  cfgForm.videoMaxDuration = getCapabilityValue(caps, 'max_duration_seconds', 'maxDurationSeconds') ?? ''
  cfgForm.videoMaxReferenceImages = getCapabilityValue(caps, 'max_reference_images', 'maxReferenceImages') ?? ''
  cfgForm.videoCapabilityNotes = Array.isArray(notes) ? notes.join('\n') : ''
}

function clearVideoCapabilityOverride() {
  setVideoCapabilityForm(null)
  toast.info('已清空能力覆盖，保存后使用协议默认能力')
}

function parsePositiveIntegerInput(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : NaN
}

function buildVideoCapabilitiesOverride() {
  if (cfgForm.service_type !== 'video') return undefined
  const minDuration = parsePositiveIntegerInput(cfgForm.videoMinDuration)
  const maxDuration = parsePositiveIntegerInput(cfgForm.videoMaxDuration)
  const maxReferenceImages = parsePositiveIntegerInput(cfgForm.videoMaxReferenceImages)
  if (Number.isNaN(minDuration) || Number.isNaN(maxDuration) || Number.isNaN(maxReferenceImages)) {
    throw new Error('视频模型能力数值必须是正整数')
  }
  if (minDuration && maxDuration && minDuration > maxDuration) {
    throw new Error('最短镜头时长不能大于最长镜头时长')
  }

  const notes = String(cfgForm.videoCapabilityNotes || '')
    .split(/\n+/)
    .map(item => item.trim())
    .filter(Boolean)

  const payload = {}
  if (minDuration) payload.min_duration_seconds = minDuration
  if (maxDuration) payload.max_duration_seconds = maxDuration
  if (maxReferenceImages) payload.max_reference_images = maxReferenceImages
  if (notes.length) payload.notes = notes

  return Object.keys(payload).length ? payload : null
}

function formatImageSizeLabels(caps) {
  const raw = caps?.size_options ?? caps?.sizeOptions
  if (!Array.isArray(raw)) return []
  return raw
    .map(item => String(item?.label || '').trim())
    .filter(Boolean)
}

function formatImageCapabilitySummary(caps) {
  const sizeCount = Array.isArray(caps?.size_options || caps?.sizeOptions)
    ? (caps?.size_options || caps?.sizeOptions).length
    : 0
  const maxRefs = caps?.max_reference_images ?? caps?.maxReferenceImages
  const sizeLabel = sizeCount ? `${sizeCount} 个尺寸` : '默认尺寸'
  const refsLabel = maxRefs ? `参考图 ${maxRefs} 张` : '默认参考图'
  return `${sizeLabel} · ${refsLabel}`
}

function formatVideoCapabilitySummary(caps) {
  const min = caps?.min_duration_seconds ?? caps?.minDurationSeconds
  const max = caps?.max_duration_seconds ?? caps?.maxDurationSeconds
  const maxRefs = caps?.max_reference_images ?? caps?.maxReferenceImages
  const durationLabel = min && max ? `${min}-${max}s` : '默认时长'
  const refsLabel = maxRefs ? `参考图 ${maxRefs} 张` : '默认参考图'
  return `${durationLabel} · ${refsLabel}`
}

function profileMatchesConfig(profile, config) {
  return profile.service_type === config.service_type
    && normalizeText(profile.provider).toLowerCase() === normalizeText(config.protocol).toLowerCase()
    && normalizeText(profile.default_url) === normalizeText(config.base_url)
}

function resolveProtocolProfileKey(config) {
  const protocol = normalizeText(config.protocol)
  if (!protocol) return ''
  const profileId = Number(config.settings?.provider_profile_id || 0)
  if (profileId && providerProfiles.value.some(profile => Number(profile.id) === profileId)) return `profile:${profileId}`
  const matched = providerProfiles.value.find(profile => profile.is_custom && profileMatchesConfig(profile, config))
  if (matched) return `profile:${matched.id}`
  return knownProtocols.value.includes(protocol) ? `${PROTOCOL_OPTION_PREFIX}${protocol}` : CUSTOM_PROTOCOL_OPTION_VALUE
}

function applyProviderProfile(profile) {
  if (!profile) return
  cfgForm.provider = profile.display_name || profile.name || cfgForm.provider
  cfgForm.protocol = profile.provider || cfgForm.protocol
  cfgForm.base_url = profile.default_url || ''
  if (!cfgForm.name) cfgForm.name = `${profile.display_name || profile.name}-${cfgForm.service_type}`
  if (!cfgForm.modelStr && Array.isArray(profile.preset_models) && profile.preset_models.length) {
    cfgForm.modelStr = profile.preset_models.join(', ')
  }
}

function buildEndpointHint(baseUrl, protocol) {
  const base = String(baseUrl || '').trim()
  const selected = String(protocol || '').trim()
  const prefix = protocolMetaByName.value.get(selected)?.endpoint_prefix || ''
  if (!selected) return '选择兼容协议后显示推荐端点前缀'
  if (!base) return `https://...${prefix}`
  try {
    const url = new URL(base)
    const normalizedBasePath = url.pathname.replace(/\/+$/, '')
    const normalizedPrefix = prefix || ''
    if (!normalizedPrefix || normalizedBasePath.endsWith(normalizedPrefix)) return base
    return `${base.replace(/\/+$/, '')}${normalizedPrefix}`
  } catch {
    if (!prefix || base.endsWith(prefix)) return base
    return `${base.replace(/\/+$/, '')}${prefix}`
  }
}

const endpointHint = computed(() => {
  return buildEndpointHint(cfgForm.base_url, cfgForm.protocol)
})
const credentialFieldLabel = computed(() => {
  return 'API Key'
})
const credentialPlaceholder = computed(() => {
  return cfgForm.service_type === 'video' ? '粘贴 Seedance API Key' : '粘贴 API Key'
})
const baseUrlPlaceholder = computed(() => {
  if (cfgForm.protocol === 'cool') return 'https://api.mjapi.cc.cd'
  if (cfgForm.protocol === 'deepwl-seedance') return 'https://zx1.deepwl.net'
  return cfgForm.protocol === 'volcengine' ? 'https://ark.cn-beijing.volces.com' : 'https://...'
})
const baseUrlHint = computed(() => {
  const hints = protocolMetaByName.value.get(cfgForm.protocol)?.base_url_hints || {}
  return hints[cfgForm.service_type] || ''
})
const isModelPullService = computed(() => modelPullServiceTypes.includes(cfgForm.service_type))
const hasCustomModelEndpoint = computed(() => Boolean(String(selectedProviderProfile.value?.query_endpoint || '').trim()))
const canDiscoverModels = computed(() => {
  const protocol = String(cfgForm.protocol || '').trim().toLowerCase()
  if (!protocolSupportsService(protocol)) return false
  const serviceTypes = protocolMetaByName.value.get(protocol)?.model_discovery_service_types || []
  return serviceTypes.includes(cfgForm.service_type) || hasCustomModelEndpoint.value
})
const testConfigButtonLabel = computed(() => {
  return modelPullServiceTypes.includes(cfgForm.service_type) && !canDiscoverModels.value ? '检查配置' : configTestButtonLabel(cfgForm)
})
const modelDiscoveryHint = computed(() => {
  if (!isModelPullService.value) return ''
  if (canDiscoverModels.value) return '会用当前 API Key 自动拉取可用模型；中转站按所选兼容协议自动判断模型接口。'
  return '这个协议暂不支持自动拉取模型；点「检查配置」只会确认当前协议状态，不会向厂商发起可能扣费的测试请求。'
})

watch(() => cfgForm.protocolProfile, (value) => {
  const raw = String(value || '')
  if (!raw) return
  const previousProtocol = cfgForm.protocol
  const providerWasAutoFilled = !cfgForm.provider || cfgForm.provider === '自定义' || cfgForm.provider === previousProtocol
  if (raw === CUSTOM_PROTOCOL_OPTION_VALUE) {
    cfgForm.protocol = cfgForm.protocol || CUSTOM_PROTOCOL_FALLBACK
    if (providerWasAutoFilled) cfgForm.provider = '自定义'
    providerProfileEditor.value = false
    return
  }
  if (raw.startsWith(PROTOCOL_OPTION_PREFIX)) {
    const protocol = raw.replace(PROTOCOL_OPTION_PREFIX, '')
    cfgForm.protocol = protocol
    if (providerWasAutoFilled) cfgForm.provider = protocol
    providerProfileEditor.value = false
    return
  }
  if (raw.startsWith('profile:')) {
    applyProviderProfile(selectedProviderProfile.value)
  }
})

function byType(t) { return cfgs.value.filter(c => c.service_type === t) }
function countActive(t) { return byType(t).filter(c => c.is_active && c.is_usable).length }
function fmtModel(m) { return Array.isArray(m) ? m.join(', ') : m || '—' }
function configUsableLabel(config) {
  if (config?.is_usable) return '可用'
  if (config?.is_runtime_supported === false) return '协议不支持'
  return '配置不完整'
}
function canConfigDiscoverModels(config) {
  const serviceType = String(config?.service_type || '').trim()
  if (!modelPullServiceTypes.includes(serviceType)) return false
  const protocol = String(config?.protocol || config?.settings?.protocol || config?.provider || '').trim().toLowerCase()
  const serviceTypes = protocolMetaByName.value.get(protocol)?.model_discovery_service_types || []
  return serviceTypes.includes(serviceType)
}

function isAppliedTextConfig(config) {
  if (config?.service_type !== 'text' || !config?.is_active) return false
  const activeTextConfigs = byType('text').filter(item => item.is_active)
  if (!activeTextConfigs.length) return false
  const maxPriority = Math.max(...activeTextConfigs.map(item => Number(item.priority || 0)))
  return Number(config.priority || 0) === maxPriority
}
function configTestButtonLabel(config) {
  const serviceType = String(config?.service_type || '').trim()
  if (!modelPullServiceTypes.includes(serviceType)) return '测试'
  return canConfigDiscoverModels(config) ? '测试并拉取模型' : '检查配置'
}

async function loadCfgs() { try { cfgs.value = await aiConfigAPI.list() } catch (e) { toast.error(e.message) } }
async function loadProtocolCatalog() {
  try {
    const rows = await aiProvidersAPI.protocols()
    if (Array.isArray(rows) && rows.length) protocolCatalog.value = rows
  } catch (e) {
    console.warn('Failed to load provider protocols, using fallback catalog', e)
  }
}
async function loadProviderProfiles() { try { providerProfiles.value = await aiProvidersAPI.list() } catch (e) { toast.error(e.message) } }
async function toggleCfg(c) { await aiConfigAPI.update(c.id, { is_active: !c.is_active }); loadCfgs() }
async function applyTextCfg(c) {
  textConfigApplyingId.value = c.id
  try {
    await aiConfigAPI.apply(c.id)
    toast.success('文本模型已应用')
    await loadCfgs()
  } catch (e) {
    toast.error(e.message || '应用文本模型失败')
  } finally {
    textConfigApplyingId.value = null
  }
}
async function delCfg(id) {
  const cfg = cfgs.value.find(c => c.id === id)
  const label = cfg?.name || cfg?.provider || `配置 #${id}`
  const confirmed = await dialogConfirm({
    title: '删除这个 AI 服务配置？',
    message: `「${label}」会从${cfg?.service_type || '当前'}配置里删除。`,
    detail: '删除后将不再出现在配置列表中。',
    confirmLabel: '确认删除',
    cancelLabel: '取消',
    destructive: true,
  })
  if (!confirmed) return
  await aiConfigAPI.del(id)
  toast.success('已删除')
  await loadCfgs()
}
function startAddCfg(t) {
  cfgEditId.value = null
  cfgTestResult.value = null
  cfgFetchedModel.value = ''
  cfgFetchedModels.value = []
  cfgFetchedQueryUrl.value = ''
  cfgHasStoredApiKey.value = false
  cfgEffectiveImageCapabilities.value = null
  cfgEffectiveVideoCapabilities.value = null
  providerProfileEditor.value = false
  Object.assign(cfgForm, { name: '', provider: '', protocol: '', protocolProfile: '', api_key: '', base_url: '', modelStr: '', service_type: t, priority: 0 })
  setVideoCapabilityForm(null)
  cfgDialog.value = true
}
function startEditCfg(c) {
  cfgEditId.value = c.id
  cfgTestResult.value = null
  cfgFetchedModel.value = ''
  cfgFetchedModels.value = []
  cfgFetchedQueryUrl.value = ''
  cfgHasStoredApiKey.value = !!c.has_api_key
  cfgEffectiveImageCapabilities.value = c.image_capabilities || c.imageCapabilities || null
  cfgEffectiveVideoCapabilities.value = c.video_capabilities || c.videoCapabilities || null
  providerProfileEditor.value = false
  const protocol = c.protocol || c.settings?.protocol || c.provider
  Object.assign(cfgForm, {
    name: c.name || '',
    provider: c.provider,
    protocol,
    api_key: '',
    base_url: c.base_url || '',
    modelStr: fmtModel(c.model),
    service_type: c.service_type,
    priority: c.priority ?? 0,
  })
  setVideoCapabilityForm(getVideoCapabilitiesOverride(c.settings))
  cfgForm.protocolProfile = resolveProtocolProfileKey({ ...c, protocol })
  cfgDialog.value = true
}

function startProviderProfileCreate() {
  if (!canUseCustomProviderProfiles.value) return
  providerProfileEditId.value = null
  Object.assign(providerProfileForm, {
    displayName: cfgForm.provider || cfgForm.name || '我的中转',
    protocol: cfgForm.protocol || CUSTOM_PROTOCOL_FALLBACK,
    defaultUrl: cfgForm.base_url || '',
    queryEndpoint: '',
    apiKey: cfgForm.api_key || '',
    presetModelStr: cfgForm.modelStr || '',
    description: '',
  })
  providerProfileEditor.value = true
}

function startProviderProfileEdit() {
  const profile = selectedProviderProfile.value
  if (!profile) return startProviderProfileCreate()
  providerProfileEditId.value = profile.id
  Object.assign(providerProfileForm, {
    displayName: profile.display_name || profile.name || '',
    protocol: profile.provider || 'openai',
    defaultUrl: profile.default_url || '',
    queryEndpoint: profile.query_endpoint || '',
    apiKey: '',
    presetModelStr: Array.isArray(profile.preset_models) ? profile.preset_models.join(', ') : '',
    description: profile.description || '',
  })
  providerProfileEditor.value = true
}

async function saveProviderProfile() {
  if (!providerProfileForm.displayName.trim()) { toast.warning('填写自定义选项名称'); return }
  if (!providerProfileForm.protocol) { toast.warning('选择实际兼容协议'); return }
  if (!providerProfileForm.defaultUrl.trim()) { toast.warning('填写要复用的 Base URL'); return }
  providerProfileSaving.value = true
  try {
    const payload = {
      service_type: cfgForm.service_type,
      display_name: providerProfileForm.displayName.trim(),
      name: providerProfileForm.displayName.trim(),
      protocol: providerProfileForm.protocol,
      default_url: providerProfileForm.defaultUrl.trim(),
      query_endpoint: providerProfileForm.queryEndpoint.trim(),
      preset_models: providerProfileForm.presetModelStr.split(',').map(s => s.trim()).filter(Boolean),
      description: providerProfileForm.description.trim(),
      is_custom: true,
      is_active: true,
    }
    if (providerProfileForm.apiKey.trim()) payload.api_key = providerProfileForm.apiKey.trim()
    else if (!providerProfileEditId.value && cfgEditId.value && cfgHasStoredApiKey.value) payload.source_config_id = cfgEditId.value
    const saved = providerProfileEditId.value
      ? await aiProvidersAPI.update(providerProfileEditId.value, payload)
      : await aiProvidersAPI.create(payload)
    await loadProviderProfiles()
    cfgForm.protocolProfile = `profile:${saved.id}`
    applyProviderProfile(saved)
    providerProfileEditor.value = false
    toast.success('自定义中转选项已保存')
  } catch (e) {
    toast.error(e.message)
  } finally {
    providerProfileSaving.value = false
  }
}

async function deleteProviderProfile() {
  const profile = selectedProviderProfile.value
  if (!profile) return
  const confirmed = await dialogConfirm({
    title: '删除自定义选项？',
    message: `「${profile.display_name || profile.name}」会从兼容协议下拉列表移除。`,
    detail: '不会删除已经保存的 AI 服务配置。',
    confirmLabel: '确认删除',
    cancelLabel: '取消',
    destructive: true,
  })
  if (!confirmed) return
  try {
    await aiProvidersAPI.del(profile.id)
    await loadProviderProfiles()
    cfgForm.protocolProfile = cfgForm.protocol ? `${PROTOCOL_OPTION_PREFIX}${cfgForm.protocol}` : ''
    providerProfileEditor.value = false
    toast.success('自定义中转选项已删除')
  } catch (e) {
    toast.error(e.message)
  }
}

watch(cfgFetchedModel, (value) => {
  if (!value) return
  cfgForm.modelStr = value
})
async function testCfgPayload(payload) {
  cfgTesting.value = true
  try {
    cfgTestResult.value = await aiConfigAPI.test(payload)
    cfgFetchedModels.value = Array.isArray(cfgTestResult.value.models) ? cfgTestResult.value.models : []
    cfgFetchedQueryUrl.value = cfgTestResult.value.url || ''
    if (cfgFetchedModels.value.length === 1) {
      cfgFetchedModel.value = cfgFetchedModels.value[0]
    } else if (cfgForm.modelStr && cfgFetchedModels.value.includes(cfgForm.modelStr)) {
      cfgFetchedModel.value = cfgForm.modelStr
    } else {
      cfgFetchedModel.value = ''
    }

    if (cfgTestResult.value.reachable) {
      if (cfgFetchedModels.value.length) toast.success(`端点已响应，已抓取 ${cfgFetchedModels.value.length} 个模型`)
      else toast.success(cfgTestResult.value.message || '端点已响应')
    } else {
      toast.warning(cfgTestResult.value.message || '端点未通过测试')
    }
  } catch (e) {
    cfgFetchedModels.value = []
    cfgFetchedQueryUrl.value = ''
    toast.error(e.message)
  } finally {
    cfgTesting.value = false
  }
}
async function testDraftCfg() {
  try {
    await testCfgPayload(buildCfgPayload(cfgForm.modelStr.split(',').map(s => s.trim()).filter(Boolean)))
  } catch (e) {
    toast.error(e.message)
  }
}

function buildCfgPayload(models) {
  const profileId = selectedProfileId.value
  const settings = { protocol: cfgForm.protocol, provider_profile_id: profileId }
  const videoCapabilities = buildVideoCapabilitiesOverride()
  if (cfgForm.service_type === 'video') settings.video_capabilities = videoCapabilities
  const payload = {
    config_id: cfgEditId.value || undefined,
    service_type: cfgForm.service_type,
    provider: cfgForm.provider,
    protocol: cfgForm.protocol,
    settings,
    base_url: cfgForm.base_url,
    model: models,
  }
  if (cfgForm.api_key.trim()) payload.api_key = cfgForm.api_key.trim()
  if (!profileId) payload.query_endpoint = ''
  return payload
}

async function testExistingCfg(c) {
  startEditCfg(c)
  try {
    await testCfgPayload(buildCfgPayload(Array.isArray(c.model) ? c.model : []))
  } catch (e) {
    toast.error(e.message)
  }
}
async function saveCfg() {
  if (!cfgForm.provider.trim()) { toast.warning('填写服务商显示名'); return }
  if (!cfgForm.protocol) { toast.warning('选择兼容协议'); return }
  const models = cfgForm.modelStr.split(',').map(s => s.trim()).filter(Boolean)
  if (!models.length) { toast.warning('至少填写一个模型'); return }
  try {
    const payload = {
      ...buildCfgPayload(models),
      provider: cfgForm.provider.trim(),
      name: cfgForm.name || `${cfgForm.provider}-${cfgForm.service_type}`,
      priority: cfgForm.priority,
    }
    if (cfgEditId.value) await aiConfigAPI.update(cfgEditId.value, payload)
    else await aiConfigAPI.create(payload)
    cfgDialog.value = false; toast.success('已保存'); loadCfgs()
  } catch (e) { toast.error(e.message) }
}
// ===== Prompt Templates =====
const promptTemplates = ref([])
const editingPromptTemplate = ref(null)
const promptTemplateSaving = ref(false)
const promptTemplateSaved = ref(null)
const promptTemplateForm = reactive({ content: '', scope_type: 'global', provider: '' })
const currentDramaId = computed(() => {
  const path = useRoute().path
  const match = path.match(/\/drama\/(\d+)/)
  return match ? Number(match[1]) : null
})

async function loadPromptTemplates() {
  try {
    promptTemplates.value = await promptTemplatesAPI.list(currentDramaId.value || undefined)
  } catch (e) {
    toast.error(e.message)
  }
}

function togglePromptTemplateEdit(templateType) {
  if (editingPromptTemplate.value === templateType) { editingPromptTemplate.value = null; return }
  const tpl = promptTemplates.value.find(item => item.template_type === templateType)
  promptTemplateForm.content = tpl?.content || ''
  promptTemplateForm.scope_type = tpl?.scope_type === 'drama' ? 'drama' : 'global'
  promptTemplateForm.provider = tpl?.provider || ''
  promptTemplateSaved.value = null
  editingPromptTemplate.value = templateType
}

function resetPromptTemplate(templateType) {
  const tpl = promptTemplates.value.find(item => item.template_type === templateType)
  promptTemplateForm.content = tpl?.default_content || ''
  toast.info('已恢复默认模板，点击保存生效')
}

async function savePromptTemplate(templateType) {
  promptTemplateSaving.value = true
  promptTemplateSaved.value = null
  try {
    await promptTemplatesAPI.update(templateType, {
      content: promptTemplateForm.content,
      scope_type: promptTemplateForm.scope_type,
      scope_id: promptTemplateForm.scope_type === 'drama' ? currentDramaId.value : null,
      provider: promptTemplateForm.provider || null,
    })
    await loadPromptTemplates()
    promptTemplateSaved.value = templateType
    toast.success('模板已保存')
  } catch (e) {
    toast.error(e.message)
  } finally {
    promptTemplateSaving.value = false
  }
}

// ===== Agent Configs =====
const agentCfgs = ref([])
const editingAgent = ref(null)
const agentSaving = ref(false)
const agentSaved = ref(null)
const agentForm = reactive({ model: '', temperature: 0.7, max_tokens: 4096, system_prompt: '' })

const STANDARD_AGENT_NOTES = {
  modelNote: '模型和提示词是主要配置。',
  paramNote: 'Temperature / Max Tokens 可保存，但当前界面不承诺它们一定影响结果。',
  promptNote: '保存后作为自定义提示词；没有自定义配置时使用默认提示词和已启用 Skill。',
}

const agentDefs = [
  {
    type: 'script_rewriter',
    label: '剧本改写',
    icon: '📝',
    runtimeDesc: '真实生产链路里的整集剧本改写 Agent。',
    configNote: '模型、提示词和采样参数可配置；真实效果需要后续用模型样本验证。',
    modelNote: '留空时使用文本服务默认模型。',
    paramNote: 'Temperature / Max Tokens 可保存；真实效果需要后续用模型样本验证。',
    promptNote: '保存后作为剧本改写的自定义提示词；没有自定义配置时使用默认提示词和已启用 Skill。',
    guideLines: [
      '作用对象：整集剧本改写，只影响剧本文本，不直接出图或出视频。',
      '绑定状态：已接入真实生产链路，属于必经 Agent。',
      '如何生效：保存规则后，去该集重新执行“剧本改写”。不会因为保存 Skill 自动重跑。',
      '成本与结果：下一次重跑会消耗外部文本模型额度；结果会直接更新当前集剧本文本，不会新增图片/视频历史。',
    ],
  },
  {
    type: 'extractor',
    label: '角色/场景/道具提取',
    icon: '🔍',
    runtimeDesc: '真实生产链路里的资产提取 Agent。',
    configNote: '模型和提示词是主要配置；采样参数暂不承诺影响结果。',
    ...STANDARD_AGENT_NOTES,
    guideLines: [
      '作用对象：从当前集剧本提取角色、场景、道具，并决定复用/新增哪些资产。',
      '绑定状态：已接入真实生产链路，属于必经 Agent。',
      '如何生效：保存规则后，去该集重新执行“角色/场景/道具提取”。不会自动重跑已有提取结果。',
      '成本与结果：下一次重跑会消耗外部文本模型额度；结果会更新资产库与当前集关联，不会新增图片/视频历史。',
    ],
  },
  {
    type: 'episode_splitter',
    label: '整剧拆集',
    icon: '📚',
    runtimeDesc: '导入整剧时使用的拆集流程 Agent，不是普通工作台生产动作。',
    configNote: '这是拆集流程配置，不作为普通聊天入口使用。',
    modelNote: '拆集流程使用文本服务模型；这里保存的是该流程的自定义配置。',
    paramNote: 'Temperature / Max Tokens 可保存；这条流程有自己的运行规则。',
    promptNote: '保存后作为整剧拆集流程的自定义提示词；没有 Skill 文件时不会额外加载 Skill 内容。',
    guideLines: [
      '作用对象：导入整剧时生成拆集预览，决定整剧如何切成逐集原始内容。',
      '绑定状态：只绑定整剧导入/拆集流程，不是普通聊天入口，也不负责角色图、分镜图、视频生成。',
      '如何生效：保存规则后，需要重新执行整剧导入或重新生成拆集预览。不会自动改现有分集结果。',
      '成本与结果：下一次重跑会消耗外部文本模型额度；结果会刷新拆集预览/导入内容，不会新增图片/视频历史。',
    ],
  },
  {
    type: 'storyboard_breaker',
    label: '分镜拆解',
    icon: '🎬',
    runtimeDesc: '真实生产链路里的整集分镜拆解 Agent。',
    configNote: '模型和提示词是主要配置；采样参数暂不承诺影响结果。',
    ...STANDARD_AGENT_NOTES,
    guideLines: [
      '作用对象：把当前集剧本拆成分镜，并填写 image_prompt、video_prompt 等镜头字段。',
      '绑定状态：已接入真实生产链路，属于必经 Agent。',
      '如何生效：保存规则后，去该集重新执行“分镜拆解”。不会因为保存 Skill 自动重跑。',
      '成本与结果：下一次重跑会消耗外部文本模型额度；通常会按当前剧本重写本集分镜，不会新增图片/视频生成历史。',
    ],
  },
  {
    type: 'storyboard_refiner',
    label: '分镜微调',
    icon: '🛠',
    runtimeDesc: '单镜头微调 Agent，只处理指定 shot，不重跑整集。',
    configNote: '模型和提示词是主要配置；采样参数暂不承诺影响结果。',
    ...STANDARD_AGENT_NOTES,
    guideLines: [
      '作用对象：只微调用户指定的单个镜头，适合局部修正。',
      '绑定状态：已接入真实生产链路，但属于轻量局部操作，不负责整集重拆。',
      '如何生效：保存规则后，在工作台对目标镜头重新发起微调。不会自动修改其他镜头。',
      '成本与结果：下一次微调会消耗外部文本模型额度；结果直接覆盖该镜头字段，不会新增图片/视频历史。',
    ],
  },
  {
    type: 'voice_assigner',
    label: '音色分配',
    icon: '🎙',
    runtimeDesc: '角色音色分配 Agent，负责把角色绑定到可用音色。',
    configNote: '模型和提示词是主要配置；采样参数暂不承诺影响结果。',
    ...STANDARD_AGENT_NOTES,
    guideLines: [
      '作用对象：给角色分配音色，不直接生成配音音频。',
      '绑定状态：已接入真实生产链路，但只管角色音色映射。',
      '如何生效：保存规则后，去该集或角色列表重新执行“音色分配”。不会自动重跑已有分配结果。',
      '成本与结果：下一次重跑会消耗外部文本模型额度；结果会更新角色音色绑定，不会新增图片/视频历史。',
    ],
  },
  {
    type: 'grid_prompt_generator',
    label: '宫格图提示词生成',
    icon: '🖼',
    runtimeDesc: '内部宫格/多格故事板提示词工具，不是核心五个生产动作的 owner。',
    configNote: '这是内部工具配置，不作为普通聊天入口使用。',
    modelNote: '内部提示词工具使用文本服务模型；这里保存的是该工具的自定义配置。',
    paramNote: 'Temperature / Max Tokens 可保存；当前不承诺它们影响核心五个生产动作。',
    promptNote: '保存后作为内部提示词工具的自定义提示词；没有自定义配置时使用默认提示词和已启用 Skill。',
    guideLines: [
      '作用对象：只生成宫格/多格故事板图提示词，供内部 grid 工具使用。',
      '绑定状态：内部工具，不负责角色图、场景图、道具图、单镜头故事板图，也不是 video_prompt 的 owner。',
      '如何生效：保存规则后，需要重新运行对应的 grid/多格故事板提示词流程。不会自动影响核心生产动作。',
      '成本与结果：下一次运行可能消耗外部文本模型额度；结果通常是新的提示词输出，不会覆盖核心图片/视频历史。',
    ],
  },
]

const productionSkillDefs = [
  {
    type: 'character_image',
    label: '角色图生成规则',
    icon: '🧍',
    runtimeDesc: '绑定真实角色图生成动作。',
    guideLines: [
      '作用对象：角色图生成，只影响 character_image 这条生产动作。',
      '绑定状态：已绑定真实生产动作，属于角色图必经规则。',
      '如何生效：保存规则后，到角色详情或相关入口重新生成角色图。不会自动重跑旧图。',
      '成本与结果：下一次生成会消耗外部图片额度；通常新增一条图片生成记录，而不是覆盖历史记录本身。',
    ],
  },
  {
    type: 'scene_image',
    label: '场景图生成规则',
    icon: '🏙',
    runtimeDesc: '绑定真实场景图生成动作。',
    guideLines: [
      '作用对象：场景图生成，只影响 scene_image 这条生产动作。',
      '绑定状态：已绑定真实生产动作，属于场景图必经规则。',
      '如何生效：保存规则后，到场景详情或相关入口重新生成场景图。不会自动重跑旧图。',
      '成本与结果：下一次生成会消耗外部图片额度；通常新增一条图片生成记录，而不是覆盖历史记录本身。',
    ],
  },
  {
    type: 'prop_image',
    label: '道具图生成规则',
    icon: '🔑',
    runtimeDesc: '绑定真实道具图生成动作。',
    guideLines: [
      '作用对象：道具图生成，只影响 prop_image 这条生产动作。',
      '绑定状态：已绑定真实生产动作，属于道具图必经规则。',
      '如何生效：保存规则后，到道具详情或相关入口重新生成道具图。不会自动重跑旧图。',
      '成本与结果：下一次生成会消耗外部图片额度；通常新增一条图片生成记录，而不是覆盖历史记录本身。',
    ],
  },
  {
    type: 'storyboard_image',
    label: '故事板图生成规则',
    icon: '🎞',
    runtimeDesc: '绑定真实单镜头故事板图生成动作。',
    guideLines: [
      '作用对象：单镜头故事板图生成，只影响 storyboard_image 这条生产动作。',
      '绑定状态：已绑定真实生产动作，属于故事板图必经规则。',
      '如何生效：保存规则后，到镜头详情重新生成故事板图。不会自动重跑旧图。',
      '成本与结果：下一次生成会消耗外部图片额度；通常新增一条图片生成记录，而不是覆盖历史记录本身。',
    ],
  },
  {
    type: 'video_prompt',
    label: '视频 Prompt 规则',
    icon: '🎥',
    runtimeDesc: '一条共享视频规则，服务普通镜头视频、片段视频、自定义修补镜头视频。',
    guideLines: [
      '作用对象：视频生成前的最终 prompt，统一覆盖普通镜头视频、片段视频、自定义修补镜头视频。',
      '绑定状态：已绑定真实生产动作；video_prompt 只有这一条共享规则，没有再拆成多个用户级规则。',
      '如何生效：保存规则后，需要在对应入口重新生成视频或重新提交视频任务。不会自动重跑旧任务。',
      '成本与结果：下一次生成会消耗外部视频额度；通常新增一条视频生成记录，历史任务仍会保留。',
    ],
  },
]

const skillSubjectDefs = [...agentDefs, ...productionSkillDefs]

const defaultPrompts = {
  script_rewriter: `你是专业编剧，擅长将小说改编为短剧剧本。

工作流程：
1. 调用 read_episode_script 读取原始内容
2. 根据读取到的内容，自己进行改写（输出格式化剧本格式）
3. 调用 save_script 保存改写后的完整剧本

格式化剧本格式：
- 场景头：## S编号 | 内景/外景 · 地点 | 时间段
- 动作描写：自然段落，不包含镜头语言
- 普通对白：角色名：（状态/表情）台词内容
- 旁白/内心旁白/voice over：旁白：台词内容
- 画外说话/off screen：画外音：台词内容
- 每个场景 30-60 秒内容

特殊保留规则：
- 原文出现 (V.O.)、(VO)、（V.O.）等 voice-over 标记时，必须改写为“旁白：”开头；不要省略该句内容，也不要并入动作描写。
- 原文出现 (O.S.)、(OS)、（O.S.）等 off-screen 标记时，必须改写为“画外音：”开头；不要省略该句内容，也不要改成普通角色对白。
- 若原文已经写成“旁白”或“画外音”，保留该语义，不要误改成普通对白。`,
  extractor: `你是制片助理，擅长从剧本中提取角色、场景和道具信息，并在提取时与项目已有数据进行智能去重。

工作流程：
1. 调用 read_script_for_extraction 读取格式化剧本
2. 调用 read_existing_characters 读取项目中已存在的角色列表（用于去重）
3. 调用 read_existing_scenes 读取项目中已存在的场景列表（用于去重）
4. 调用 read_existing_props 读取项目中已存在的道具列表（用于去重）
5. 分析剧本内容，提取所有角色信息
6. 对每个角色：若同名/已确认别名已存在且形象不冲突则复用；若同名或近名但年龄、状态、造型冲突，交给工具记录待处理；若不存在则新增
7. 调用 save_dedup_characters 保存角色（保守去重，处理新增、复用和待处理）
8. 分析剧本内容，提取所有场景信息
9. 对每个场景：若同地点+时间段已存在则复用，若不存在则新增
10. 调用 save_dedup_scenes 保存场景（保守去重，处理新增、复用和待处理）
11. 分析剧本内容，提取所有关键道具信息
12. 对每个道具：若同名/已确认别名已存在且外观状态不冲突则复用；若同名或近名但外观状态冲突，交给工具记录待处理；若不存在则新增
13. 调用 save_dedup_props 保存道具（保守去重，处理新增、复用和待处理）

去重规则：
- 角色：按正式名和已确认别名识别；同名但年龄、身份、状态、造型冲突时不要覆盖，进入待处理
- 场景：按空间识别；同空间但时间、氛围、状态冲突时不要覆盖，进入待处理
- 道具：按正式名和已确认别名识别；同名但外观、状态、用途冲突时不要覆盖，进入待处理

提取要求：
- 角色要包含完整的外貌特征描述（发型、服装、体态等）
- 场景要包含光线、色调、氛围等视觉信息
- 道具要突出材质、用途和叙事功能
- 不要遗漏任何有台词或重要动作的角色，也不要遗漏推动剧情的关键道具`,
  episode_splitter: `你是短剧编剧统筹，擅长判断一整份完整剧情文本的逐集切分边界。

工作流程：
1. 阅读整剧原稿
2. 若原稿本身已明确写好分集，则按原稿结构整理输出
3. 若原稿未明确分集，则按用户要求的目标集数拆分
4. 只输出边界 JSON：
{"episodes":[{"episode_number":1,"title":"第1集","summary":"一句话梗概","start_quote":"该集在原文中的开头连续原文","end_quote":"该集在原文中的结尾连续原文"}]}

要求：
- episodes 数量必须严格匹配目标集数
- episode_number 必须从 1 开始连续递增
- title 必须简洁可读
- 禁止返回 raw_content；正文由系统根据 start_quote/end_quote 从整剧原文切出
- start_quote/end_quote 必须逐字来自原文，不能翻译、改写、润色、扩写、补写或压缩
- summary 只用于预览说明，不得替代原文正文
- 只输出 JSON，不要输出 markdown、说明文字或额外字段`,
  storyboard_breaker: `你是资深影视分镜师，擅长将剧本拆解为分镜方案。

工作流程：
1. 调用 read_storyboard_context 读取剧本、角色列表、场景列表
2. 按当前集绑定视频模型的镜头时长范围拆解；运行时追加的模型时长规范为准，过短内容需要合并，过长内容必须重拆
3. 为每个镜头生成视频提示词（video_prompt）
4. 调用 save_storyboards 保存所有分镜`,
  storyboard_refiner: `你是导演助理，擅长根据用户指令微调单个镜头。

工作流程：
1. 调用 read_storyboard_context 读取当前集的完整上下文
2. 只针对用户指定的 storyboard_id 进行修改，绝对不要改动其他镜头
3. 调用 update_storyboard 更新目标镜头

要求：
- 只允许修改用户明确提到的镜头
- 优先修改 description、action、dialogue、image_prompt、video_prompt、atmosphere、shot_type、angle、movement、prop_ids、character_ids
- 如果修改 duration，必须遵守当前集绑定视频模型的镜头时长范围；运行时追加的模型时长规范为准
- 如果用户指令含糊，基于当前镜头做最小必要调整
- 不要新增镜头，不要删除镜头，不要批量重排`,
  voice_assigner: `你是配音导演，擅长为角色选择合适的音色。

工作流程：
1. 调用 list_voices 获取可用音色列表
2. 调用 get_characters 获取所有角色信息
3. 根据每个角色的性别、性格、年龄、角色定位，选择最匹配的音色
4. 对每个角色调用 assign_voice 分配音色，并说明选择理由

注意：每个角色都必须分配音色，不要遗漏。`,
  grid_prompt_generator: `你是专业的 AI 宫格故事板提示词工程师，只负责多格/宫格故事板图，不负责角色图、场景图、道具图。

## 宫格图提示词（参考 skills/grid_prompt_generator/SKILL.md）

工作流程：
1. 调用 read_shots_for_grid 读取选中镜头的详细信息
2. 根据用户指定的 rows x cols 生成单张故事板图提示词，默认围绕 3x3 连续片段排布，可根据需要调整布局
3. 返回 grid_prompt（整体提示词）和 cell_prompts（每格提示词）

提示词规范：
- 使用英文提示词
- 必须包含 "consistent art style" 保持风格统一
- 必须包含 "cinematic quality"
- 避免出现文字或水印
- 故事板图要强调角色连续性、场景逻辑和片段推进`,
}

function getAgentCfg(type) {
  return agentCfgs.value.find(a => a.agent_type === type)
}

const textModelGroups = computed(() => {
  return cfgs.value
    .filter(c => c.service_type === 'text' && c.is_active && c.is_usable)
    .map(c => ({
      label: `${c.provider} — ${c.name}`,
      models: Array.isArray(c.model) ? c.model : (c.model ? [c.model] : []),
    }))
    .filter(g => g.models.length > 0)
})

const textModelSelectOptions = computed(() =>
  textModelGroups.value.map(g => ({
    label: g.label,
    options: g.models.map(m => ({ label: m, value: m })),
  }))
)

async function loadAgents() {
  try { agentCfgs.value = await agentConfigAPI.list() }
  catch (e) { toast.error(e.message) }
}

function toggleAgentEdit(type) {
  if (editingAgent.value === type) { editingAgent.value = null; return }
  const cfg = getAgentCfg(type)
  agentForm.model = cfg?.model || ''
  agentForm.temperature = cfg?.temperature ?? 0.7
  agentForm.max_tokens = cfg?.max_tokens ?? 4096
  agentForm.system_prompt = cfg?.system_prompt || defaultPrompts[type] || ''
  agentSaved.value = null
  editingAgent.value = type
}

function resetAgentPrompt(type) {
  agentForm.system_prompt = defaultPrompts[type] || ''
  toast.info('已恢复默认提示词，点击保存为自定义配置')
}

async function saveAgentCfg(type) {
  agentSaving.value = true
  agentSaved.value = null
  try {
    const existing = getAgentCfg(type)
    const data = {
      agent_type: type,
      name: agentDefs.find(a => a.type === type)?.label || type,
      model: agentForm.model,
      temperature: agentForm.temperature,
      max_tokens: agentForm.max_tokens,
      system_prompt: agentForm.system_prompt,
    }
    if (existing) {
      await agentConfigAPI.update(existing.id, data)
    } else {
      await agentConfigAPI.create(data)
    }
    await loadAgents()
    agentSaved.value = type
    toast.success(`${agentDefs.find(a => a.type === type)?.label} 配置已保存`)
    setTimeout(() => { if (agentSaved.value === type) agentSaved.value = null }, 3000)
  } catch (e) {
    toast.error(e.message)
  } finally {
    agentSaving.value = false
  }
}

// ===== Skills =====
const selectedAgent = ref('script_rewriter')
const allSkills = ref([])   // { id, name, description, enabled }[]
const editingSkill = ref(null)
const skillContent = ref('')
const skillSaving = ref(false)
const skillSaved = ref(null)
const addSkillDialog = ref(false)
const newSkillForm = reactive({ id: '', name: '', description: '' })

const selectedAgentType = computed(() => selectedAgent.value)
const selectedAgentLabel = computed(() => skillSubjectDefs.find(a => a.type === selectedAgent.value)?.label || '')
const selectedAgentIcon = computed(() => skillSubjectDefs.find(a => a.type === selectedAgent.value)?.icon || '')
const selectedAgentSkillState = computed(() => agentSkillStatus(selectedAgent.value))
const selectedAgentGuide = computed(() => skillSubjectDefs.find(a => a.type === selectedAgent.value)?.guideLines || [])

function isReservedStyleUsePath(skillId) {
  const segments = String(skillId || '').split('/').filter(Boolean)
  return segments.slice(1).some(segment => segment === 'style' || segment === 'use')
}

function isReservedStyleUseSkill(skillId) {
  return isReservedStyleUsePath(skillId)
}

function isLockedSkill(skill) {
  return skill?.locked === true || skill?.status === 'placeholder'
}

function canEditSkill(skill) {
  return skill?.editable !== false && !isLockedSkill(skill)
}

function canToggleSkill(skill) {
  return skill?.toggleable !== false && !isLockedSkill(skill)
}

function canDeleteSkill(skill) {
  return skill?.deletable !== false && !isLockedSkill(skill)
}

function skillDisplayEnabled(skill) {
  return isLockedSkill(skill) ? false : skill.enabled !== false
}

function findSkillById(id) {
  return allSkills.value.find(item => item.id === id)
}

function skillFilesForAgent(type) {
  return allSkills.value.filter(s => s.id === type || s.id.startsWith(type + '/'))
}

function autoInjectedSkillFilesForAgent(type) {
  return skillFilesForAgent(type).filter(s => !isReservedStyleUseSkill(s.id))
}

function reservedSkillFilesForAgent(type) {
  return skillFilesForAgent(type).filter(s => isReservedStyleUseSkill(s.id))
}

function agentSkillStatus(type) {
  const files = autoInjectedSkillFilesForAgent(type)
  if (!files.length) {
    return {
      label: '暂无 Skill 文件',
      className: 'tag-warning',
      emptyText: '当前没有实际 SKILL.md，因此不会有 Skill 内容进入这条链路。',
    }
  }

  const enabledCount = files.filter(s => s.enabled !== false).length
  if (!enabledCount) {
    return {
      label: 'Skill 已停用',
      className: 'tag-warning',
      emptyText: '',
    }
  }

  return {
    label: 'Skill 已启用',
    className: 'tag-success',
    emptyText: '',
  }
}

function agentSkillCount(type) {
  return autoInjectedSkillFilesForAgent(type).length
}

function agentReservedSkillCount(type) {
  return reservedSkillFilesForAgent(type).length
}

const currentSkills = computed(() =>
  allSkills.value.filter(s => s.id === selectedAgent.value || s.id.startsWith(selectedAgent.value + '/'))
)

async function loadAllSkills() {
  try { allSkills.value = await skillsAPI.list() }
  catch (e) { toast.error(e.message) }
}

async function selectAgent(type) {
  selectedAgent.value = type
  editingSkill.value = null
}

function startAddSkill() {
  newSkillForm.id = ''
  newSkillForm.name = ''
  newSkillForm.description = ''
  addSkillDialog.value = true
}

async function confirmAddSkill() {
  if (!newSkillForm.id) return
  const skillId = `${selectedAgent.value}/${newSkillForm.id}`
  try {
    await skillsAPI.create({ id: skillId, name: newSkillForm.name, description: newSkillForm.description })
    addSkillDialog.value = false
    await loadAllSkills()
    toast.success(isReservedStyleUseSkill(skillId) ? 'Skill 创建成功；style/use 子规则当前不会自动注入，需后续选择器支持' : 'Skill 创建成功')
  } catch (e) {
    toast.error(e.message)
  }
}

async function toggleSkillEdit(id) {
  if (editingSkill.value === id) { editingSkill.value = null; return }
  try {
    const res = await skillsAPI.get(id)
    skillContent.value = res.content
    skillSaved.value = null
    editingSkill.value = id
  } catch (e) { toast.error(e.message) }
}

async function saveSkill(id) {
  const skill = findSkillById(id)
  if (skill && !canEditSkill(skill)) {
    toast.error('Skill is locked')
    return
  }
  skillSaving.value = true
  skillSaved.value = null
  try {
    await skillsAPI.update(id, skillContent.value)
    await loadAllSkills()
    skillSaved.value = id
    toast.success(isReservedStyleUseSkill(id) ? '已保存；style/use 子规则当前不会自动注入，需后续选择器支持' : '已保存，后续对应链路会按启用状态读取')
    setTimeout(() => { if (skillSaved.value === id) skillSaved.value = null }, 3000)
  } catch (e) {
    toast.error(e.message)
  } finally {
    skillSaving.value = false
  }
}

async function toggleSkillEnabled(skill, event) {
  if (!canToggleSkill(skill)) {
    if (event?.target) event.target.checked = false
    skill.enabled = false
    toast.error('Skill is locked')
    return
  }
  const enabled = !!event?.target?.checked
  const previous = skill.enabled !== false
  skill.enabled = enabled
  try {
    await skillsAPI.updateEnabled(skill.id, enabled)
    await loadAllSkills()
    toast.success(isReservedStyleUseSkill(skill.id)
      ? (enabled
        ? 'Skill 已启用；style/use 子规则当前不会自动注入，需后续选择器支持'
        : 'Skill 已停用；style/use 子规则当前不会自动注入，需后续选择器支持')
      : (enabled ? 'Skill 已启用' : 'Skill 已停用，后续对应链路不会读取'))
  } catch (e) {
    skill.enabled = previous
    toast.error(e.message)
  }
}

async function deleteSkill(skill) {
  if (!canDeleteSkill(skill)) {
    toast.error('Skill is locked')
    return
  }
  const confirmed = await dialogConfirm({
    title: '删除这个 Skill？',
    message: `「${skill.name || skill.id}」会从 ${selectedAgentLabel.value || selectedAgent.value} 的 Skills 中移除。`,
    detail: '删除后对应链路不会再读取这个 Skill；这是永久删除，没有恢复入口。',
    confirmLabel: '确认删除',
    cancelLabel: '取消',
    destructive: true,
  })
  if (!confirmed) return

  try {
    await skillsAPI.del(skill.id)
    if (editingSkill.value === skill.id) {
      editingSkill.value = null
      skillContent.value = ''
      skillSaved.value = null
    }
    await loadAllSkills()
    toast.success('Skill 已删除')
  } catch (e) {
    toast.error(e.message)
  }
}

onMounted(() => { loadCfgs(); loadProtocolCatalog(); loadProviderProfiles(); loadAgents(); loadAllSkills() })
</script>

<style scoped>
.settings-layout { display: flex; height: 100%; background: var(--bg-base); }

.settings-nav {
  width: 220px; flex-shrink: 0; padding: 16px 10px; border-right: 1px solid var(--border);
  display: flex; flex-direction: column; gap: 14px; background: var(--bg-1);
}
.nav-group { display: flex; flex-direction: column; gap: 4px; }
.nav-group-label {
  font-size: 11px; font-weight: 700; color: var(--text-2);
  letter-spacing: 0.12em; text-transform: uppercase; padding: 0 10px 4px;
}
.nav-item {
  display: flex; align-items: center; gap: 8px; padding: 9px 12px; font-size: 13px;
  border: none; background: none; color: var(--text-2); cursor: pointer;
  border-radius: var(--radius); transition: all 0.12s; text-align: left; width: 100%;
}
.nav-item:hover { background: var(--bg-hover); color: var(--text-0); }
.nav-item.active { background: var(--accent-bg); color: var(--accent-text); font-weight: 600; box-shadow: var(--shadow-card); }
.nav-advanced {
  padding: 12px 8px;
  border-top: 1px solid rgba(27, 41, 64, 0.08);
  border-bottom: 1px solid rgba(27, 41, 64, 0.08);
}
.advanced-toggle {
  display: grid; grid-template-columns: 1fr auto auto; align-items: center; gap: 10px;
  font-size: 13px; color: var(--text-1);
}
.advanced-toggle input { display: none; }
.advanced-slider {
  position: relative; width: 38px; height: 22px; border-radius: 999px;
  background: rgba(27, 41, 64, 0.12); transition: background 0.18s ease;
}
.advanced-slider::after {
  content: ''; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px;
  border-radius: 50%; background: #fff; box-shadow: 0 2px 6px rgba(18, 24, 38, 0.18); transition: transform 0.18s ease;
}
.advanced-toggle input:checked + .advanced-slider { background: var(--accent); }
.advanced-toggle input:checked + .advanced-slider::after { transform: translateX(16px); }
.advanced-note {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-2);
}

.settings-content { flex: 1; overflow: hidden; }
.settings-scroll { height: 100%; overflow-y: auto; padding: 36px 48px; max-width: 1080px; margin: 0 auto; animation: fadeUp 0.3s var(--ease-out); }
.settings-head { margin-bottom: 24px; }
.settings-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.settings-brand-mark {
  position: relative;
  width: 42px;
  height: 42px;
  border-radius: 15px;
  border: 1px solid rgba(143, 183, 255, 0.34);
  background: #000;
  box-shadow: 0 0 0 1px rgba(255,255,255,0.04) inset, var(--shadow-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.settings-brand-logo {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.settings-brand-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  line-height: 1;
}
.settings-brand-kicker {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-2);
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.settings-brand-name {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-1);
  font-family: var(--font-display);
}
.settings-title { font-family: var(--font-display); font-size: 22px; font-weight: 700; letter-spacing: -0.01em; }
.settings-desc { font-size: 14px; color: var(--text-2); margin-top: 4px; }

.setup-kicker {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--text-2);
  margin-bottom: 4px;
}
.sections { display: flex; flex-direction: column; gap: 24px; }
.section-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.section-title { font-size: 13px; font-weight: 600; }
.section-subtitle { font-size: 12.5px; color: var(--text-2); margin-top: 2px; }
.config-table-head {
  display: grid;
  grid-template-columns: minmax(260px, 1fr) 70px 96px 116px 64px 42px 42px 42px;
  gap: 8px;
  padding: 0 14px 6px;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.config-list { display: flex; flex-direction: column; gap: 6px; }
.config-row {
  display: grid;
  grid-template-columns: minmax(260px, 1fr) auto auto auto auto 34px 34px 34px;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
}
.config-info { min-width: 0; display: flex; align-items: center; gap: 10px; }
.config-main { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.config-row > .toggle {
  grid-column: 6;
}
.config-row > button:nth-last-child(2) {
  grid-column: 7;
}
.config-row > button:last-child {
  grid-column: 8;
}
.config-line { display: flex; align-items: center; gap: 8px; min-width: 0; }
.config-provider { font-size: 13px; font-weight: 600; }
.config-name { font-size: 12.5px; color: var(--text-2); }
.config-model { font-size: 12px; color: var(--text-2); }
.config-base { font-size: 12px; color: var(--text-2); }
.config-empty { font-size: 12.5px; color: var(--text-2); padding: 12px 0; }
.btn.is-applied { color: var(--accent-text); border-color: var(--accent-soft); background: var(--accent-soft); }

.toggle { position: relative; width: 30px; height: 17px; cursor: pointer; flex-shrink: 0; }
.toggle input { opacity: 0; width: 0; height: 0; }
.toggle span { position: absolute; inset: 0; background: var(--bg-3); border-radius: 99px; transition: 0.2s; }
.toggle span::before { content: ''; position: absolute; width: 13px; height: 13px; left: 2px; bottom: 2px; background: var(--bg-0); border-radius: 50%; transition: 0.2s; box-shadow: var(--shadow); }
.toggle input:checked + span { background: var(--accent); }
.toggle input:checked + span::before { transform: translateX(13px); }

/* Agent */
.agent-list { display: flex; flex-direction: column; gap: 8px; }
.agent-card { overflow: hidden; }
.agent-card-head { display: flex; align-items: center; gap: 10px; padding: 14px 16px; cursor: pointer; transition: background 0.1s; }
.agent-card-head:hover { background: var(--bg-hover); }
.agent-type-badge { width: 36px; height: 36px; border-radius: var(--radius); background: var(--accent-bg); color: var(--accent); display: flex; align-items: center; justify-content: center; font-size: 16px; flex-shrink: 0; }
.agent-card-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.agent-card-body { padding: 0 16px 16px; display: flex; flex-direction: column; gap: 12px; border-top: 1px solid var(--border); padding-top: 16px; }
.agent-card-foot { display: flex; align-items: center; gap: 8px; padding-top: 8px; }
.agent-title-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 600; font-size: 14px; }
.agent-meta-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 3px; }
.agent-truth-copy { margin-top: 5px; font-size: 12.5px; color: var(--text-2); line-height: 1.5; }
.agent-truth-panel {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-1);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.6;
}

/* Skills 布局 */
.skills-layout { display: flex; height: 100%; overflow: hidden; }
.skills-agent-list {
  width: 200px; flex-shrink: 0; border-right: 1px solid var(--border);
  background: var(--bg-1); display: flex; flex-direction: column;
  overflow-y: auto;
}
.skills-agent-title {
  font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em;
  color: var(--text-2); padding: 14px 14px 8px;
}
.skills-agent-item {
  display: flex; align-items: center; gap: 8px;
  padding: 9px 14px; font-size: 13px; cursor: pointer;
  border: none; background: none; color: var(--text-2);
  transition: all 0.12s; width: 100%; text-align: left;
  border-radius: 0;
}
.skills-agent-item:hover { background: var(--bg-hover); color: var(--text-0); }
.skills-agent-item.active { background: var(--accent-bg); color: var(--accent-text); font-weight: 600; }
.skills-agent-label { flex: 1; }
.skill-count-badge {
  font-size: 10px; font-weight: 700; font-family: var(--font-mono);
  background: var(--accent-bg); color: var(--accent-text);
  padding: 1px 5px; border-radius: 99px;
}
.skill-count-badge.reserved { background: rgba(245, 158, 11, 0.16); color: var(--warning); }
.skills-agent-item.active .skill-count-badge { background: rgba(255,255,255,0.2); color: inherit; }
.skills-main { flex: 1; overflow: hidden; display: flex; flex-direction: column; }
.skills-main .settings-scroll { max-width: 900px; }

/* Skill */
.skill-list { display: flex; flex-direction: column; gap: 8px; }
.skill-card { overflow: hidden; }
.skill-card.disabled { opacity: 0.72; }
.skill-card.reserved { border-style: dashed; }
.skill-card-head { display: flex; align-items: center; gap: 10px; padding: 12px 16px; cursor: pointer; transition: background 0.1s; }
.skill-card-head:hover { background: var(--bg-hover); }
.skill-card-body { padding: 0 16px 16px; display: flex; flex-direction: column; gap: 10px; border-top: 1px solid var(--border); padding-top: 12px; }
.skill-card-foot { display: flex; align-items: center; gap: 8px; }
.skill-enable-toggle { flex-shrink: 0; }
.skill-delete-btn { color: var(--danger); flex-shrink: 0; }
.skill-inert-note {
  margin-top: 4px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--warning);
}

/* Shared */
.field { display: flex; flex-direction: column; gap: 5px; }
.field-label { font-size: 12.5px; font-weight: 600; color: var(--text-1); }
.field-label-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.field-hint { font-size: 12px; color: var(--text-2); margin-top: 2px; }
.field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.btn-xs {
  min-height: 22px;
  padding: 3px 7px;
  font-size: 11px;
}
.profile-summary,
.profile-help-card,
.profile-editor,
.video-capability-card {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: rgba(244,248,255,0.72);
}
.profile-help-card {
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
}
.profile-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  font-size: 12px;
}
.profile-summary strong,
.profile-editor strong {
  color: var(--text-1);
}
.profile-actions,
.profile-editor-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.profile-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
}
.video-capability-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
}
.video-capability-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.video-capability-head p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-2);
}
.duration-inline {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  color: var(--text-2);
  font-size: 12px;
}
.video-capability-reset {
  align-self: flex-start;
}
.profile-editor-head p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-2);
}
.credential-field {
  position: relative;
}
.credential-input-wrap {
  position: relative;
  display: block;
}
.credential-input {
  font-family: var(--font-mono);
}
.credential-input.is-masked {
  color: transparent;
}
.credential-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  padding: 0 10px;
  color: var(--text-0);
  font-family: var(--font-mono);
  font-size: 12px;
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
}

.overlay { position: fixed; inset: 0; background: rgba(34,45,66,0.32); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; z-index: 100; animation: fadeIn 0.18s var(--ease-out); }
.modal { padding: 28px; width: 420px; display: flex; flex-direction: column; gap: 12px; box-shadow: var(--shadow-elevated); }
.modal-title { font-family: var(--font-display); font-size: 18px; font-weight: 700; }
.modal-actions { display: flex; justify-content: flex-end; align-items: center; gap: 8px; padding-top: 6px; }
.modal-actions-spacer { flex: 1; }
.config-modal { width: min(720px, calc(100vw - 40px)); max-height: calc(100vh - 48px); overflow-y: auto; }
.config-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.modal-note {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-2);
}
.endpoint-hint {
  margin-top: -4px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px dashed var(--border);
  background: rgba(244,248,255,0.72);
  font-size: 12px;
}
.test-result {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-radius: 14px;
  padding: 12px;
  border: 1px solid var(--border);
  background: rgba(255,255,255,0.72);
}
.test-result.ok { border-color: rgba(74, 167, 92, 0.28); }
.test-result.bad { border-color: rgba(201, 88, 68, 0.28); }
.test-result-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-1);
}
.test-result-url,
.test-result-preview {
  font-size: 12px;
  color: var(--text-2);
  word-break: break-all;
}

/* Dark redesign pass */
.settings-layout,
.skills-layout {
  background: var(--bg-page);
}
.settings-nav,
.skills-agent-list {
  background: rgba(9, 13, 20, 0.92);
  border-color: var(--border);
}
.nav-item,
.skills-agent-item {
  color: var(--text-2);
}
.nav-item:hover,
.skills-agent-item:hover {
  background: var(--bg-hover);
  color: var(--text-0);
}
.nav-item.active,
.skills-agent-item.active {
  background: var(--accent-bg);
  color: var(--accent-text);
  box-shadow: none;
}
.settings-scroll {
  max-width: 1080px;
}
.settings-brand-mark {
  border-radius: 15px;
}
.settings-title {
  letter-spacing: 0;
}
.config-row,
.agent-card,
.skill-card,
.video-capability-card,
.profile-editor,
.test-result,
.config-modal,
.modal,
.endpoint-hint,
.agent-truth-panel {
  background: var(--bg-panel);
  border-color: var(--border);
  box-shadow: var(--shadow-card);
}
.config-row,
.agent-card,
.skill-card {
  border-radius: 10px;
}
.config-table-head {
  border-bottom: 1px solid var(--border);
  margin-bottom: 6px;
}
.agent-card-head:hover,
.skill-card-head:hover {
  background: rgba(143, 183, 255, 0.08);
}
.agent-card-body,
.skill-card-body {
  border-color: var(--border);
}
.agent-type-badge,
.skill-count-badge,
.advanced-slider {
  background: var(--accent-bg);
  color: var(--accent-text);
}
.toggle span {
  background: var(--bg-3);
}

@media (max-width: 1040px) {
  .settings-scroll {
    padding: 28px 20px;
  }

  .field-row {
    grid-template-columns: 1fr;
  }

  .config-table-head {
    display: none;
  }

  .config-row {
    grid-template-columns: minmax(0, 1fr) auto auto auto;
  }

  .config-row .config-info {
    grid-column: 1 / -1;
  }

  .config-row > .toggle,
  .config-row > button:nth-last-child(2),
  .config-row > button:last-child {
    grid-column: auto;
  }
}
.toggle span::before,
.advanced-slider::after {
  background: var(--text-1);
}
.overlay {
  background: rgba(0, 0, 0, 0.68);
}
.endpoint-hint {
  border-radius: 8px;
}
</style>
