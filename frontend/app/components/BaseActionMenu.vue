<template>
  <div class="base-action-menu" ref="rootEl">
    <div ref="triggerEl" class="base-action-menu-trigger" @click.stop="toggle">
      <slot name="trigger" :open="isOpen" />
    </div>

    <Teleport to="body">
      <div v-if="isOpen" class="base-action-menu-backdrop" @click="close"></div>
      <div
        v-if="isOpen"
        ref="menuEl"
        :class="['base-action-menu-popover', menuClass]"
        :style="menuStyle"
        @click.stop
      >
        <slot :close="close" />
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps({
  align: { type: String, default: 'end' },
  minWidth: { type: Number, default: 156 },
  offset: { type: Number, default: 8 },
  menuClass: { type: String, default: '' },
})

const isOpen = ref(false)
const rootEl = ref()
const triggerEl = ref()
const menuEl = ref()
const menuStyle = ref({})
let positionFrame = 0
let hasMeasuredWidth = false

function positionMenu() {
  const rect = triggerEl.value?.getBoundingClientRect() || rootEl.value?.getBoundingClientRect()
  if (!rect) return

  const viewportPadding = 12
  const maxWidth = Math.max(props.minWidth, window.innerWidth - viewportPadding * 2)
  const estimatedHeight = Math.min(menuEl.value?.scrollHeight || 220, window.innerHeight - viewportPadding * 2)
  const spaceBelow = window.innerHeight - rect.bottom - props.offset - viewportPadding
  const spaceAbove = rect.top - props.offset - viewportPadding
  const openUpward = spaceBelow < Math.min(estimatedHeight, 220) && spaceAbove > spaceBelow
  const top = openUpward
    ? Math.max(viewportPadding, rect.top - props.offset - estimatedHeight)
    : rect.bottom + props.offset
  const menuWidth = Math.min(
    hasMeasuredWidth ? Math.max(props.minWidth, menuEl.value?.offsetWidth || props.minWidth) : props.minWidth,
    maxWidth,
  )
  let left = props.align === 'start' ? rect.left : rect.right - menuWidth
  left = Math.max(viewportPadding, Math.min(left, window.innerWidth - menuWidth - viewportPadding))
  const maxHeight = openUpward
    ? Math.max(120, rect.top - props.offset - viewportPadding)
    : Math.max(120, window.innerHeight - top - viewportPadding)

  menuStyle.value = {
    position: 'fixed',
    top: `${top}px`,
    left: `${left}px`,
    minWidth: `${props.minWidth}px`,
    width: hasMeasuredWidth ? `${menuWidth}px` : 'auto',
    maxWidth: `${maxWidth}px`,
    maxHeight: `${maxHeight}px`,
  }
  hasMeasuredWidth = true
}

function schedulePositionMenu() {
  if (!isOpen.value) return
  if (positionFrame) cancelAnimationFrame(positionFrame)
  positionFrame = requestAnimationFrame(() => {
    positionFrame = 0
    positionMenu()
  })
}

async function open() {
  isOpen.value = true
  hasMeasuredWidth = false
  await nextTick()
  positionMenu()
  schedulePositionMenu()
}

function close() {
  isOpen.value = false
}

function toggle() {
  if (isOpen.value) {
    close()
    return
  }
  open()
}

function handleKeydown(event) {
  if (event.key === 'Escape') close()
}

watch(isOpen, (openState) => {
  if (openState) {
    window.addEventListener('resize', schedulePositionMenu)
    document.addEventListener('scroll', schedulePositionMenu, true)
    window.addEventListener('keydown', handleKeydown)
    return
  }
  window.removeEventListener('resize', schedulePositionMenu)
  document.removeEventListener('scroll', schedulePositionMenu, true)
  window.removeEventListener('keydown', handleKeydown)
  if (positionFrame) {
    cancelAnimationFrame(positionFrame)
    positionFrame = 0
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', schedulePositionMenu)
  document.removeEventListener('scroll', schedulePositionMenu, true)
  window.removeEventListener('keydown', handleKeydown)
  if (positionFrame) cancelAnimationFrame(positionFrame)
})
</script>

<style scoped>
.base-action-menu {
  position: relative;
  display: inline-flex;
}

.base-action-menu-trigger {
  display: inline-flex;
}

.base-action-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 129;
  background: transparent;
}

.base-action-menu-popover {
  z-index: 130;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  overflow-y: auto;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: #101722;
  box-shadow: var(--shadow-lg);
  max-width: calc(100vw - 24px);
}
</style>
