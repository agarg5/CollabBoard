import Konva from 'konva'
import { jsPDF } from 'jspdf'
import { useBoardStore } from '../store/boardStore'
import { useUiStore } from '../store/uiStore'
import { useBoardListStore } from '../store/boardListStore'
import type { BoardObject } from '../types/board'

const EXPORT_PADDING = 40

interface BoundingBox {
  x: number
  y: number
  width: number
  height: number
}

export function computeBoundingBox(objects: BoardObject[]): BoundingBox | null {
  if (objects.length === 0) return null

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const obj of objects) {
    const rotation = obj.rotation ?? 0
    const cx = obj.x + obj.width / 2
    const cy = obj.y + obj.height / 2

    if (rotation === 0) {
      const left = Math.min(obj.x, obj.x + obj.width)
      const right = Math.max(obj.x, obj.x + obj.width)
      const top = Math.min(obj.y, obj.y + obj.height)
      const bottom = Math.max(obj.y, obj.y + obj.height)
      minX = Math.min(minX, left)
      minY = Math.min(minY, top)
      maxX = Math.max(maxX, right)
      maxY = Math.max(maxY, bottom)
    } else {
      const rad = (rotation * Math.PI) / 180
      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      const hw = obj.width / 2
      const hh = obj.height / 2
      const corners = [
        [-hw, -hh],
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
      ]
      for (const [dx, dy] of corners) {
        const rx = cx + dx * cos - dy * sin
        const ry = cy + dx * sin + dy * cos
        minX = Math.min(minX, rx)
        minY = Math.min(minY, ry)
        maxX = Math.max(maxX, rx)
        maxY = Math.max(maxY, ry)
      }
    }
  }

  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  }
}

function getExportName(): string {
  const { boardId } = useBoardStore.getState()
  const boardName = useBoardListStore.getState().boards.find((b) => b.id === boardId)?.name
  return (boardName || 'board').replace(/[^a-zA-Z0-9_-]/g, '_')
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

function waitForRender(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve())
    })
  })
}

interface ExportImageOptions {
  transparent: boolean
  pixelRatio: number
}

async function captureStageImage(options: ExportImageOptions): Promise<{
  dataUrl: string
  width: number
  height: number
} | null> {
  const objects = useBoardStore.getState().objects
  if (objects.length === 0) return null

  const bbox = computeBoundingBox(objects)
  if (!bbox) return null

  const exportWidth = bbox.width + EXPORT_PADDING * 2
  const exportHeight = bbox.height + EXPORT_PADDING * 2

  const { setExportMode } = useUiStore.getState()
  const savedSelectedIds = useBoardStore.getState().selectedIds

  // Enter export mode: bypass viewport culling, clear selection handles
  setExportMode(true)
  useBoardStore.getState().setSelectedIds([])

  // Wait for React to re-render with all objects visible
  await waitForRender()

  const stage = Konva.stages[0]
  if (!stage) {
    setExportMode(false)
    useBoardStore.getState().setSelectedIds(savedSelectedIds)
    return null
  }

  // Save stage state
  const savedX = stage.x()
  const savedY = stage.y()
  const savedScaleX = stage.scaleX()
  const savedScaleY = stage.scaleY()
  const savedWidth = stage.width()
  const savedHeight = stage.height()

  // Hide non-content layers (background grid = index 0, cursor layer = last)
  const layers = stage.getLayers()
  const layerVisibility = layers.map((l) => l.visible())
  if (layers.length > 0) layers[0].visible(false)
  if (layers.length > 2) layers[layers.length - 1].visible(false)

  // Hide the transformer in the object layer
  const objectLayer = layers.length > 1 ? layers[1] : null
  const transformer = objectLayer?.findOne('Transformer') as Konva.Transformer | undefined
  const transformerWasVisible = transformer?.visible() ?? false
  transformer?.visible(false)

  // Configure stage for full-content export
  stage.width(exportWidth)
  stage.height(exportHeight)
  stage.x(-bbox.x + EXPORT_PADDING)
  stage.y(-bbox.y + EXPORT_PADDING)
  stage.scaleX(1)
  stage.scaleY(1)

  // Add white background rect if needed
  let bgRect: Konva.Rect | null = null
  if (!options.transparent && objectLayer) {
    bgRect = new Konva.Rect({
      x: bbox.x - EXPORT_PADDING,
      y: bbox.y - EXPORT_PADDING,
      width: exportWidth,
      height: exportHeight,
      fill: 'white',
    })
    objectLayer.add(bgRect)
    bgRect.moveToBottom()
  }

  // Force a synchronous draw
  stage.draw()

  // Capture
  const dataUrl = stage.toDataURL({
    pixelRatio: options.pixelRatio,
    mimeType: 'image/png',
  })

  // Cleanup
  if (bgRect) bgRect.destroy()
  if (transformer) transformer.visible(transformerWasVisible)

  // Restore layer visibility
  layers.forEach((l, i) => l.visible(layerVisibility[i]))

  // Restore stage state
  stage.width(savedWidth)
  stage.height(savedHeight)
  stage.x(savedX)
  stage.y(savedY)
  stage.scaleX(savedScaleX)
  stage.scaleY(savedScaleY)

  stage.batchDraw()

  // Exit export mode, restore selection
  setExportMode(false)
  useBoardStore.getState().setSelectedIds(savedSelectedIds)

  return { dataUrl, width: exportWidth, height: exportHeight }
}

export async function exportToPNG(options: ExportImageOptions): Promise<void> {
  const result = await captureStageImage(options)
  if (!result) {
    alert('Nothing to export — the board is empty.')
    return
  }

  const response = await fetch(result.dataUrl)
  const blob = await response.blob()
  const name = getExportName()
  const suffix = options.pixelRatio > 1 ? `@${options.pixelRatio}x` : ''
  downloadBlob(blob, `${name}${suffix}.png`)
}

export async function exportToPDF(pixelRatio = 2): Promise<void> {
  const result = await captureStageImage({ transparent: false, pixelRatio })
  if (!result) {
    alert('Nothing to export — the board is empty.')
    return
  }

  const pxToMm = 25.4 / 96
  const pageWidth = result.width * pxToMm
  const pageHeight = result.height * pxToMm
  const orientation = pageWidth > pageHeight ? 'landscape' : 'portrait'

  const pdf = new jsPDF({
    orientation,
    unit: 'mm',
    format: [
      orientation === 'landscape' ? pageHeight : pageWidth,
      orientation === 'landscape' ? pageWidth : pageHeight,
    ],
  })

  pdf.addImage(result.dataUrl, 'PNG', 0, 0, pageWidth, pageHeight)
  pdf.save(`${getExportName()}.pdf`)
}
