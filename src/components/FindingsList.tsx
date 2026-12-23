import { useState } from 'react';
import { pySplitLines } from '../engine/scanner.ts';
import type { Finding, Severity } from '../engine/types.ts';

interface FindingsListProps {
  findings: Finding[];
  fileContents: Record<string, string>;
}

type FilterMode = '全部' | Severity;

function severityClass(sev: Severity): string {
  if (sev === '高危') return 'high';
  if (sev === '可疑') return 'med';
  return 'low';
}

export function FindingsList({ findings, fileContents }: FindingsListProps) {
  const [filter, setFilter] = useState<FilterMode>('全部');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const highCount = findings.filter((f) => f.等级 === '高危').length;
  const medCount = findings.filter((f) => f.等级 === '可疑').length;
  const lowCount = findings.filter((f) => f.等级 === '留意').length;

  const visible = filter === '全部' ? findings : findings.filter((f) => f.等级 === filter);

  const filterButtons: { mode: FilterMode; label: string; count: number }[] = [
    { mode: '全部', label: '全部', count: findings.length },
    { mode: '高危', label: '高危', count: highCount },
    { mode: '可疑', label: '可疑', count: medCount },
    { mode: '留意', label: '留意', count: lowCount },
  ];

  function renderContext(f: Finding) {
    if (!f.文件) return null;
    const text = fileContents[f.文件];
    if (text === undefined) {
      return (
        <div className="context-panel">
          <div className="context-head">该条目属于目录或二进制/元信息检查，无文本上下文可展开。</div>
        </div>
      );
    }

    const lines = pySplitLines(text);
    const targetLine = f.行 ?? 1;
    const startIdx = Math.max(0, targetLine - 1 - 3);
    const endIdx = Math.min(lines.length, targetLine - 1 + 4);
    const slice = lines.slice(startIdx, endIdx);
    const sevCls = severityClass(f.等级);

    return (
      <div className="context-panel">
        <div className="context-head">
          {f.文件}
          {f.行 ? ` · 第 ${f.行} 行上下文` : ' · 文件开头预览'}
        </div>
        <div className="code-table">
          {slice.map((lineText, offset) => {
            const lineNum = startIdx + offset + 1;
            const isHit = f.行 !== null && lineNum === f.行;
            return (
              <div key={lineNum} className={isHit ? `code-line hit ${sevCls}` : 'code-line'}>
                <span className="code-ln">{lineNum}</span>
                <span className="code-text">{lineText.slice(0, 320)}</span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <section className="findings" aria-label="检出明细">
      <div className="findings-head">
        <h3>检出明细</h3>
        {findings.length > 0 && (
          <div className="filters" role="group" aria-label="按等级筛选">
            {filterButtons.map((btn) => (
              <button
                key={btn.mode}
                type="button"
                aria-pressed={filter === btn.mode}
                onClick={() => setFilter(btn.mode)}
              >
                {btn.label} <span>{btn.count}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {visible.length === 0 ? (
        <p className="findings-empty">
          {findings.length === 0
            ? '没有命中任何静态规则。建议仍点开「复制给 AI 复查」通读一遍 SKILL.md。'
            : `当前筛选「${filter}」下没有条目。`}
        </p>
      ) : (
        <ul className="finding-list">
          {visible.map((f, idx) => {
            const key = `${f.等级}|${f.类别}|${f.文件 ?? ''}|${f.行 ?? ''}|${idx}`;
            const isExpanded = expandedKey === key;
            const loc = f.文件 ? (f.行 ? `${f.文件}:${f.行}` : f.文件) : null;

            return (
              <li key={key} className={`finding ${severityClass(f.等级)}`}>
                <button
                  type="button"
                  className="finding-trigger"
                  aria-expanded={f.文件 ? isExpanded : undefined}
                  disabled={!f.文件}
                  onClick={() => setExpandedKey(isExpanded ? null : key)}
                >
                  <span className="finding-sev">{f.等级}</span>
                  <span className="finding-main">
                    <span className="finding-msg">{f.说明}</span>
                    <span className="finding-where">
                      {f.类别}
                      {loc && <code>{loc}</code>}
                    </span>
                    {f.片段 && <code className="finding-snippet">{f.片段}</code>}
                  </span>
                </button>
                {isExpanded && renderContext(f)}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
