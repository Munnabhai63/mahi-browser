import type React from 'react';

interface MarkdownViewProps {
  content: string;
  suppressLeadingH1?: boolean;
  theme?: 'dark' | 'light';
}

function isTableLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 2;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!isTableLine(trimmed)) return false;
  const cells = trimmed
    .slice(1, -1)
    .split('|')
    .map((c) => c.trim());
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseTableRow(line: string, rowId: string): { id: string; cells: Array<{ id: string; text: string }> } {
  const rawCells = line
    .trim()
    .slice(1, -1)
    .split('|')
    .map((c) => c.trim());
  let seq = 0;
  return {
    id: rowId,
    cells: rawCells.map((text) => ({
      id: `${rowId}-c${seq++}`,
      text,
    })),
  };
}

export default function MarkdownView({
  content,
  suppressLeadingH1 = false,
  theme = 'dark',
}: MarkdownViewProps) {
  const isLight = theme === 'light';
  const lines = content.split('\n');
  const elements: React.ReactNode[] = [];
  let inCodeBlock = false;
  let codeBlockContent: string[] = [];
  let codeBlockLang = '';
  let listType: 'ul' | 'ol' | null = null;
  let listItems: Array<{ id: string; text: string }> = [];
  let listItemSeq = 0;
  let tableRows: Array<{ id: string; cells: Array<{ id: string; text: string }> }> = [];
  let tableSeq = 0;
  let rowSeq = 0;
  let leadingH1Handled = false;

  const isSafeLinkHref = (href: string): boolean => {
    const trimmed = href.trim();
    return (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('/') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('./') ||
      trimmed.startsWith('../') ||
      trimmed.startsWith('mailto:')
    );
  };

  const renderInlineNodes = (text: string, keyPrefix: string): React.ReactNode[] => {
    const nodes: React.ReactNode[] = [];
    const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
    let lastIndex = 0;
    let tokenIdx = 0;

    for (const match of text.matchAll(tokenRe)) {
      const idx = match.index ?? 0;
      if (idx > lastIndex) {
        nodes.push(text.slice(lastIndex, idx));
      }

      const token = match[0];
      const key = `${keyPrefix}-${tokenIdx++}`;
      if (token.startsWith('`') && token.endsWith('`')) {
        nodes.push(
          <code
            key={key}
            className={
              isLight
                ? 'rounded bg-zinc-200/80 px-1.5 py-0.5 font-mono text-zinc-900 text-xs'
                : 'rounded bg-slate-800 px-1.5 py-0.5 font-mono text-red-300 text-xs'
            }
          >
            {token.slice(1, -1)}
          </code>
        );
      } else if (token.startsWith('**') && token.endsWith('**')) {
        nodes.push(
          <strong key={key} className={isLight ? 'font-semibold text-[#080808]' : 'font-bold text-white'}>
            {token.slice(2, -2)}
          </strong>
        );
      } else if (token.startsWith('*') && token.endsWith('*')) {
        nodes.push(
          <em key={key} className={isLight ? 'italic text-zinc-700' : 'italic text-slate-200'}>
            {token.slice(1, -1)}
          </em>
        );
      } else if (token.startsWith('[')) {
        const splitIdx = token.indexOf('](');
        const label = splitIdx > 0 ? token.slice(1, splitIdx) : token;
        const href = splitIdx > 0 ? token.slice(splitIdx + 2, -1) : '';
        if (isSafeLinkHref(href)) {
          nodes.push(
            <a
              key={key}
              href={href.trim()}
              className={
                isLight
                  ? 'text-[#080808] font-medium underline decoration-zinc-400 hover:decoration-black transition'
                  : 'text-red-400 underline hover:text-red-300 transition'
              }
            >
              {label}
            </a>
          );
        } else {
          nodes.push(label);
        }
      } else {
        nodes.push(token);
      }

      lastIndex = idx + token.length;
    }

    if (lastIndex < text.length) {
      nodes.push(text.slice(lastIndex));
    }

    return nodes;
  };

  const flushList = (key: string) => {
    if (listType && listItems.length > 0) {
      const listClass = isLight
        ? 'my-4 space-y-2 text-[#333333] text-[15px] sm:text-[16px] leading-relaxed pl-5'
        : 'my-4 space-y-1.5 text-slate-300 text-sm sm:text-base leading-relaxed pl-5';
      if (listType === 'ol') {
        elements.push(
          <ol key={key} className={`list-decimal ${listClass}`}>
            {listItems.map((item) => (
              <li key={item.id}>{renderInlineNodes(item.text, item.id)}</li>
            ))}
          </ol>
        );
      } else {
        elements.push(
          <ul key={key} className={`list-disc ${listClass}`}>
            {listItems.map((item) => (
              <li key={item.id}>{renderInlineNodes(item.text, item.id)}</li>
            ))}
          </ul>
        );
      }
      listItems = [];
      listType = null;
    }
  };

  const flushTable = (keyPrefix: string) => {
    if (tableRows.length === 0) return;
    const headerRow = tableRows[0];
    const bodyRows = tableRows.slice(1);
    const tblId = `${keyPrefix}-tbl-${tableSeq++}`;
    elements.push(
      <div
        key={tblId}
        className={
          isLight
            ? 'my-6 overflow-x-auto rounded-xl border border-black/10 bg-white'
            : 'my-6 overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60'
        }
      >
        <table className="w-full text-left border-collapse text-xs sm:text-sm">
          <thead>
            <tr
              className={
                isLight
                  ? 'border-b border-black/10 bg-zinc-50 text-[#080808]'
                  : 'border-b border-slate-800 bg-slate-900/90 text-white'
              }
            >
              {headerRow.cells.map((cell) => (
                <th key={cell.id} className="px-4 py-3 font-semibold">
                  {renderInlineNodes(cell.text, cell.id)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className={isLight ? 'divide-y divide-black/5' : 'divide-y divide-slate-800/80'}>
            {bodyRows.map((row) => (
              <tr
                key={row.id}
                className={isLight ? 'hover:bg-zinc-50/70' : 'hover:bg-slate-900/40'}
              >
                {row.cells.map((cell) => (
                  <td
                    key={cell.id}
                    className={
                      isLight
                        ? 'px-4 py-3 text-zinc-700 align-top'
                        : 'px-4 py-3 text-slate-300 align-top'
                    }
                  >
                    {renderInlineNodes(cell.text, cell.id)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
    tableRows = [];
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      flushTable(`t-${idx}`);
      flushList(`list-${idx}`);
      if (inCodeBlock) {
        elements.push(
          <div
            key={`code-${idx}`}
            className={
              isLight
                ? 'my-5 overflow-x-auto rounded-xl border border-zinc-300 bg-[#141518] p-4 font-mono text-xs text-zinc-100'
                : 'my-5 overflow-x-auto rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-xs text-slate-200'
            }
          >
            {codeBlockLang && (
              <div className="text-[10px] text-slate-400 uppercase tracking-wider mb-2 border-b border-slate-800 pb-1">
                {codeBlockLang}
              </div>
            )}
            <pre className="leading-relaxed">
              <code>{codeBlockContent.join('\n')}</code>
            </pre>
          </div>
        );
        codeBlockContent = [];
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
        codeBlockLang = trimmed.replace(/^```/, '');
      }
      continue;
    }

    if (inCodeBlock) {
      codeBlockContent.push(line);
      continue;
    }

    if (isTableLine(trimmed)) {
      flushList(`list-${idx}`);
      if (!isTableSeparator(trimmed)) {
        tableRows.push(parseTableRow(trimmed, `tr-${rowSeq++}`));
      }
      continue;
    }
    flushTable(`t-${idx}`);

    const orderedMatch = trimmed.match(/^\d+\.\s+(.*)$/);
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      if (listType && listType !== 'ul') flushList(`list-switch-${idx}`);
      listType = 'ul';
      listItems.push({ id: `li-${listItemSeq++}`, text: trimmed.slice(2) });
      continue;
    }
    if (orderedMatch) {
      if (listType && listType !== 'ol') flushList(`list-switch-${idx}`);
      listType = 'ol';
      listItems.push({ id: `li-${listItemSeq++}`, text: orderedMatch[1] });
      continue;
    }
    flushList(`list-${idx}`);

    if (line.startsWith('# ')) {
      if (suppressLeadingH1 && !leadingH1Handled) {
        leadingH1Handled = true;
        continue;
      }
      if (suppressLeadingH1) {
        elements.push(
          <h2
            key={`h2-${idx}`}
            className={
              isLight
                ? "mt-8 mb-3 font-['Spectral',serif] text-2xl sm:text-[30px] font-light tracking-[-0.02em] text-[#080808]"
                : 'mt-7 mb-3 text-xl sm:text-2xl font-bold text-white tracking-tight'
            }
          >
            {line.replace(/^# /, '')}
          </h2>
        );
        continue;
      }
      elements.push(
        <h1
          key={`h1-${idx}`}
          className={
            isLight
              ? "mt-8 mb-4 font-['Spectral',serif] text-3xl sm:text-4xl font-light text-[#080808] tracking-tight border-b border-[#e6e3e3] pb-3"
              : 'mt-8 mb-4 text-2xl sm:text-4xl font-extrabold text-white tracking-tight border-b border-slate-800 pb-3'
          }
        >
          {line.replace(/^# /, '')}
        </h1>
      );
      continue;
    }

    if (line.startsWith('## ')) {
      elements.push(
        <h2
          key={`h2-${idx}`}
          className={
            isLight
              ? "mt-8 mb-3 font-['Spectral',serif] text-2xl sm:text-[28px] font-light tracking-[-0.02em] text-[#080808] pt-2"
              : 'mt-7 mb-3 text-xl sm:text-2xl font-bold text-white tracking-tight'
          }
        >
          {line.replace(/^## /, '')}
        </h2>
      );
      continue;
    }

    if (line.startsWith('### ')) {
      elements.push(
        <h3
          key={`h3-${idx}`}
          className={
            isLight
              ? 'mt-6 mb-2 text-lg sm:text-xl font-semibold text-[#080808]'
              : 'mt-6 mb-2 text-lg sm:text-xl font-semibold text-red-400'
          }
        >
          {line.replace(/^### /, '')}
        </h3>
      );
      continue;
    }

    if (line.startsWith('> ')) {
      elements.push(
        <blockquote
          key={`bq-${idx}`}
          className={
            isLight
              ? 'my-4 border-l-4 border-[#080808] bg-zinc-100 py-3 px-4 text-sm sm:text-[15px] text-zinc-700 italic rounded-r-lg'
              : 'my-4 border-l-4 border-red-500 bg-red-950/20 py-2.5 px-4 text-sm text-slate-300 italic rounded-r-lg'
          }
        >
          <span>{renderInlineNodes(line.replace(/^> /, ''), `bq-${idx}`)}</span>
        </blockquote>
      );
      continue;
    }

    if (!trimmed) {
      continue;
    }

    elements.push(
      <p
        key={`p-${idx}`}
        className={
          isLight
            ? 'my-3 text-[15px] sm:text-[16.5px] text-[#333333] leading-[1.7] font-normal'
            : 'my-3 text-sm sm:text-base text-slate-300 leading-relaxed'
        }
      >
        {renderInlineNodes(line, `p-${idx}`)}
      </p>
    );
  }

  flushTable('t-end');
  flushList('list-end');

  return (
    <div className={isLight ? 'markdown-body max-w-none space-y-2' : 'markdown-body prose prose-invert max-w-none space-y-2'}>
      {elements}
    </div>
  );
}
