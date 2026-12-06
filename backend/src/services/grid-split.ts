import sharp from 'sharp'
import fs from 'fs'
import path from 'path'
import { getAbsolutePath } from '../utils/storage.js'

const DATA_DIR = getAbsolutePath('grid-cells')

type GridOperationHook = (event: 'after-split' | 'after-replace') => void | Promise<void>
let gridOperationHookForTests: GridOperationHook | null = null

interface SplitResult {
  index: number
  localPath: string
}

interface ReplaceCellResult {
  localPath: string
  width: number
  height: number
}

export function __setGridOperationHook_FOR_TESTS(hook: GridOperationHook | null) {
  gridOperationHookForTests = hook
}

async function runGridOperationHook(event: 'after-split' | 'after-replace') {
  if (gridOperationHookForTests) await gridOperationHookForTests(event)
}

export async function splitGridImage(
  imagePath: string,
  rows: number,
  cols: number,
): Promise<SplitResult[]> {
  const absPath = imagePath.startsWith('/')
    ? imagePath
    : getAbsolutePath(imagePath)

  const image = sharp(absPath)
  const meta = await image.metadata()
  if (!meta.width || !meta.height) throw new Error('Cannot read image dimensions')

  const cellW = Math.floor(meta.width / cols)
  const cellH = Math.floor(meta.height / rows)

  const outDir = DATA_DIR
  fs.mkdirSync(outDir, { recursive: true })

  const results: SplitResult[] = []
  const ts = Date.now()

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const index = r * cols + c
      const fileName = `cell_${ts}_${index}.png`
      const outPath = path.join(outDir, fileName)

      await sharp(absPath)
        .extract({ left: c * cellW, top: r * cellH, width: cellW, height: cellH })
        .toFile(outPath)

      results.push({
        index,
        localPath: `static/grid-cells/${fileName}`,
      })
    }
  }

  await runGridOperationHook('after-split')

  return results
}

export async function getGridCellSize(
  imagePath: string,
  rows: number,
  cols: number,
) {
  const absPath = imagePath.startsWith('/')
    ? imagePath
    : getAbsolutePath(imagePath)

  const meta = await sharp(absPath).metadata()
  if (!meta.width || !meta.height) throw new Error('Cannot read image dimensions')
  return {
    width: Math.floor(meta.width / cols),
    height: Math.floor(meta.height / rows),
  }
}

export async function replaceGridCell(
  baseImagePath: string,
  cellImagePath: string,
  rows: number,
  cols: number,
  cellIndex: number,
): Promise<ReplaceCellResult> {
  const baseAbsPath = baseImagePath.startsWith('/')
    ? baseImagePath
    : getAbsolutePath(baseImagePath)
  const cellAbsPath = cellImagePath.startsWith('/')
    ? cellImagePath
    : getAbsolutePath(cellImagePath)

  const meta = await sharp(baseAbsPath).metadata()
  if (!meta.width || !meta.height) throw new Error('Cannot read image dimensions')

  const cellW = Math.floor(meta.width / cols)
  const cellH = Math.floor(meta.height / rows)
  const row = Math.floor(cellIndex / cols)
  const col = cellIndex % cols
  if (row < 0 || row >= rows || col < 0 || col >= cols) {
    throw new Error('cell_index out of range')
  }

  const outDir = getAbsolutePath('grid-composites')
  fs.mkdirSync(outDir, { recursive: true })
  const fileName = `grid_edit_${Date.now()}_${cellIndex}.png`
  const outPath = path.join(outDir, fileName)
  const replacement = await sharp(cellAbsPath)
    .resize(cellW, cellH, { fit: 'cover' })
    .png()
    .toBuffer()

  await sharp(baseAbsPath)
    .composite([{ input: replacement, left: col * cellW, top: row * cellH }])
    .png()
    .toFile(outPath)

  await runGridOperationHook('after-replace')

  return {
    localPath: `static/grid-composites/${fileName}`,
    width: meta.width,
    height: meta.height,
  }
}
