/**
 * 解析块 → Markdown 文档（手册导入通道，docs/specs/opportunity-playbooks-admin.md）。
 * Docling 的表格块本身已是 markdown 管线表（research-py `_text_of` → `export_to_markdown`），
 * 这里只做块级拼装：heading 映射层级、table/text 原样成段、figure 不进手册文档。
 * 纯函数，无 IO；统计数字供导入弹层展示。
 */
import type { ParsedBlock } from './chunk.js'

export interface BlockStats {
  headings: number
  tables: number
  paragraphs: number
}

export function blocksToMarkdown(blocks: ParsedBlock[]): string {
  const parts: string[] = []
  for (const block of blocks) {
    const text = (block.text ?? '').trim()
    if (text === '') continue
    if (block.kind === 'heading') {
      const level = Math.min(Math.max(block.level ?? 1, 1), 6)
      parts.push(`${'#'.repeat(level)} ${text}`)
    } else if (block.kind === 'table' || block.kind === 'text') {
      parts.push(text)
    }
    // figure：手册文档不收图（用户端渲染管线不含图床），需要时后续扩展
  }
  return parts.join('\n\n')
}

export function blockStats(blocks: ParsedBlock[]): BlockStats {
  const stats: BlockStats = { headings: 0, tables: 0, paragraphs: 0 }
  for (const block of blocks) {
    if ((block.text ?? '').trim() === '') continue
    if (block.kind === 'heading') stats.headings++
    else if (block.kind === 'table') stats.tables++
    else if (block.kind === 'text') stats.paragraphs++
  }
  return stats
}
