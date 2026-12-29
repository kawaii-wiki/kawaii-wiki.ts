<script setup lang="ts">
import { nextTick } from 'vue'
import { useRouter } from 'vue-router'
import type { PageGraph, PageGraphNode } from '@/lib/api'
import { useForceGraph } from '@/composables/useForceGraph'
import { useI18n } from '@/lib/i18n'

const props = withDefaults(
  defineProps<{
    graph: PageGraph
    focusPath?: string | null
    title?: string
    compact?: boolean
  }>(),
  {
    focusPath: null,
    title: undefined,
    compact: false,
  },
)

const { t } = useI18n()
const router = useRouter()
const helpId = `interactive-graph-help-${Math.random().toString(36).slice(2)}`
const nodeElements = new Map<string, SVGGElement>()

const openNode = (node: PageGraphNode): void => {
  if (node.kind === 'missing') router.push({ name: 'new', query: { path: node.path } })
  else router.push('/' + node.path)
}

const nodeTo = (node: PageGraphNode): string | { name: string; query: { path: string } } =>
  node.kind === 'missing' ? { name: 'new', query: { path: node.path } } : '/' + node.path

const nodeAriaLabel = (node: PageGraphNode): string =>
  `${t(node.kind === 'missing' ? 'missingPage' : 'page')}: ${node.title}, /${node.path}`

const setNodeElement = (path: string, element: unknown): void => {
  if (element instanceof SVGGElement) nodeElements.set(path, element)
  else nodeElements.delete(path)
}

const focusNode = (path: string): void => {
  void nextTick(() => nodeElements.get(path)?.focus())
}

const {
  selected,
  showMissing,
  localOnly,
  localDepth,
  linkDistance,
  repulsion,
  nodes,
  width,
  height,
  visibleGraph,
  edges,
  selectedNode,
  incoming,
  outgoing,
  transform,
  selectNode,
  selectNearestNode,
  startNodeDrag,
  moveNodeDrag,
  endNodeDrag,
  startPan,
  movePan,
  endPan,
  onWheel,
  panBy,
  zoomIn,
  zoomOut,
  resetView,
} = useForceGraph(props)

function onNodeKeydown(event: KeyboardEvent, node: PageGraphNode): void {
  if (event.key === 'Enter') {
    event.preventDefault()
    openNode(node)
    return
  }
  const directions = {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
  } as const
  const direction = directions[event.key as keyof typeof directions]
  if (direction) {
    event.preventDefault()
    const next = selectNearestNode(node.path, direction)
    if (next) focusNode(next)
    return
  }
  if (event.key === '+' || event.key === '=') {
    event.preventDefault()
    zoomIn()
  } else if (event.key === '-' || event.key === '_') {
    event.preventDefault()
    zoomOut()
  }
}

function onCanvasKeydown(event: KeyboardEvent): void {
  if (event.target !== event.currentTarget) return
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    panBy(0, 32)
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    panBy(0, -32)
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    panBy(32, 0)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    panBy(-32, 0)
  } else if (event.key === '+' || event.key === '=') {
    event.preventDefault()
    zoomIn()
  } else if (event.key === '-' || event.key === '_') {
    event.preventDefault()
    zoomOut()
  }
}
</script>

<template>
  <section class="interactive-graph" :class="{ 'interactive-graph-compact': compact }">
    <div class="interactive-graph-head">
      <div>
        <h2>{{ title ?? t('interactiveGraph') }}</h2>
        <p v-if="!compact">{{ t('graphNodeCount', { count: visibleGraph.nodes.length }) }} / {{ t('graphLinkCount', { count: visibleGraph.edges.length }) }}</p>
      </div>
      <div class="interactive-graph-actions">
        <button class="btn-ghost" type="button" :title="t('resetView')" :aria-label="t('resetGraphView')" @click="resetView">{{ t('reset') }}</button>
        <RouterLink v-if="compact" to="/_graph" class="btn-ghost" :title="t('openGraph')">{{ t('open') }}</RouterLink>
      </div>
    </div>

    <div v-if="!compact" class="interactive-graph-controls">
      <label>
        <input v-model="localOnly" type="checkbox" :disabled="!focusPath" />
        {{ t('graphLocal') }}
      </label>
      <label>
        <input v-model="showMissing" type="checkbox" />
        {{ t('graphMissing') }}
      </label>
      <label>
        {{ t('graphDepth') }}
        <input v-model.number="localDepth" class="graph-range" type="range" min="1" max="4" />
      </label>
      <label>
        {{ t('graphLinkDistance') }}
        <input v-model.number="linkDistance" class="graph-range" type="range" min="60" max="220" />
      </label>
      <label>
        {{ t('graphForce') }}
        <input v-model.number="repulsion" class="graph-range" type="range" min="800" max="6200" />
      </label>
    </div>

    <p v-if="!compact" :id="helpId" class="sr-only">
      {{ t('graphHelp') }}
    </p>

    <svg
      class="interactive-graph-canvas"
      :viewBox="`0 0 ${width} ${height}`"
      role="img"
      :aria-label="t('graphCanvas')"
      :aria-describedby="compact ? undefined : helpId"
      tabindex="0"
      @pointerdown="startPan"
      @pointermove="movePan"
      @pointerup="endPan"
      @pointercancel="endPan"
      @wheel="onWheel"
      @keydown="onCanvasKeydown"
    >
      <rect class="interactive-graph-bg" :width="width" :height="height" />
      <g :transform="transform">
        <line
          v-for="edge in edges"
          :key="`${edge.source}-${edge.target}-${edge.kind}`"
          :x1="edge.sourceNode.x"
          :y1="edge.sourceNode.y"
          :x2="edge.targetNode.x"
          :y2="edge.targetNode.y"
          :class="[
            'interactive-graph-edge',
            edge.kind === 'markdown' ? 'interactive-graph-edge-markdown' : '',
            selected && (edge.source === selected || edge.target === selected) ? 'interactive-graph-edge-active' : ''
          ]"
        />

        <g
          v-for="node in nodes"
          :key="node.path"
          class="interactive-graph-node"
          :class="{
            'interactive-graph-node-active': node.path === selected,
            'interactive-graph-node-focus': node.path === focusPath,
            'interactive-graph-node-missing': node.kind === 'missing'
          }"
          :ref="(element) => setNodeElement(node.path, element)"
          :transform="`translate(${node.x}, ${node.y})`"
          tabindex="0"
          focusable="true"
          role="button"
          :aria-label="nodeAriaLabel(node)"
          @click="selectNode(node.path)"
          @dblclick="openNode(node)"
          @focus="selectNode(node.path)"
          @keydown="onNodeKeydown($event, node)"
          @pointerdown="startNodeDrag($event, node)"
          @pointermove="moveNodeDrag($event, node)"
          @pointerup="endNodeDrag"
          @pointercancel="endNodeDrag"
        >
          <circle :r="node.radius" />
          <text v-if="!compact || node.path === selected || node.path === focusPath" :y="node.radius + 14" text-anchor="middle">
            {{ node.title }}
          </text>
        </g>
      </g>
    </svg>

    <div v-if="selectedNode && !compact" class="interactive-graph-detail">
      <div>
        <p class="interactive-graph-kicker">{{ t(selectedNode.kind === 'missing' ? 'missingPage' : 'page') }}</p>
        <h3>{{ selectedNode.title }}</h3>
        <p class="font-mono">/{{ selectedNode.path }}</p>
      </div>
      <button class="btn-primary" type="button" @click="openNode(selectedNode)">
        {{ t(selectedNode.kind === 'missing' ? 'createPage' : 'openPage') }}
      </button>
      <div>
        <h4>{{ t('linksTo') }}</h4>
        <button v-for="edge in outgoing" :key="`${edge.source}-${edge.target}-${edge.kind}`" class="quiet-link" type="button" @click="selectNode(edge.target)">
          /{{ edge.target }}
        </button>
        <p v-if="!outgoing.length">{{ t('noOutgoingLinks') }}</p>
      </div>
      <div>
        <h4>{{ t('linkedFrom') }}</h4>
        <button v-for="edge in incoming" :key="`${edge.source}-${edge.target}-${edge.kind}`" class="quiet-link" type="button" @click="selectNode(edge.source)">
          /{{ edge.source }}
        </button>
        <p v-if="!incoming.length">{{ t('noBacklinks') }}</p>
      </div>
    </div>

    <nav v-if="!compact" class="sr-only" :aria-label="t('graphPagesAsLinks')">
      <ul>
        <li v-for="node in visibleGraph.nodes" :key="`fallback:${node.path}`">
          <RouterLink :to="nodeTo(node)">
            {{ node.title }}<span v-if="node.kind === 'missing'"> {{ t('missingSuffix') }}</span>
          </RouterLink>
        </li>
      </ul>
    </nav>
  </section>
</template>
