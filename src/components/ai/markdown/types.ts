// ============================================================================
// Markdown 块级 AST 类型
// ============================================================================

export type TableAlign = 'left' | 'center' | 'right' | null;

export type MarkdownBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; lang: string; content: string }
  | { type: 'hr' }
  | { type: 'blockquote'; blocks: MarkdownBlock[] }
  | { type: 'list'; ordered: boolean; start: number; items: MarkdownBlock[][] }
  | {
    type: 'table';
    align: TableAlign[];
    header: string[];
    rows: string[][];
  };
