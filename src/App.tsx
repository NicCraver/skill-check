import { useMemo, useRef, useState } from 'react';
import { ExamplesSection } from './components/ExamplesSection.tsx';
import { FindingsList } from './components/FindingsList.tsx';
import { VerdictCard } from './components/VerdictCard.tsx';
import { buildAiReviewPrompt } from './engine/aiPrompt.ts';
import {
  GitHubRateLimitError,
  inspectGitHubSource,
  scanGitHubSubdir,
  type GitHubRepoContext,
} from './engine/github.ts';
import { parseSource } from './engine/parseSource.ts';
import {
  runMaliciousSampleById,
  type MaliciousSampleMeta,
  type RealSkillExample,
} from './engine/sample.ts';
import type { ScanReport, SkillCandidate } from './engine/types.ts';
import {
  extractDroppedFiles,
  inspectUploadedFiles,
  inspectZipFile,
  scanLocalContext,
  type LocalArchiveContext,
} from './engine/upload.ts';
import { downloadVerdictCardPng } from './utils/exportCardPng.ts';

type InputMode = 'url' | 'upload';

type PendingSelection =
  | { kind: 'github'; context: GitHubRepoContext }
  | { kind: 'local'; context: LocalArchiveContext };

interface ErrorState {
  message: string;
  rateLimit?: {
    repo: string;
    zipUrl: string;
  };
}

export function App() {
  const [mode, setMode] = useState<InputMode>('url');
  const [inputVal, setInputVal] = useState('');
  const [loadingMsg, setLoadingMsg] = useState<string | null>(null);
  const [error, setError] = useState<ErrorState | null>(null);
  const [pendingSelection, setPendingSelection] = useState<PendingSelection | null>(null);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [copiedAi, setCopiedAi] = useState(false);
  const [showPromptPreview, setShowPromptPreview] = useState(false);
  const [activeSampleId, setActiveSampleId] = useState<string | null>(null);
  const [activeRealId, setActiveRealId] = useState<string | null>(null);

  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const singleFileInputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const aiPromptData = useMemo(() => {
    if (!report) return null;
    return buildAiReviewPrompt(report);
  }, [report]);

  function resetResultStates() {
    setError(null);
    setPendingSelection(null);
    setCopiedAi(false);
    setShowPromptPreview(false);
  }

  function scrollToResults() {
    requestAnimationFrame(() => {
      resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  async function handleInspectSource(rawInput: string) {
    resetResultStates();
    setReport(null);

    let parsed;
    try {
      parsed = parseSource(rawInput);
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : String(err) });
      return;
    }

    setLoadingMsg(`正在连接 GitHub 查询 ${parsed.repo}…`);
    try {
      const outcome = await inspectGitHubSource(rawInput.trim(), parsed, setLoadingMsg);
      setLoadingMsg(null);
      if (outcome.status === 'select_skill') {
        setPendingSelection({ kind: 'github', context: outcome.context });
      } else {
        setReport(outcome.report);
        scrollToResults();
      }
    } catch (err) {
      setLoadingMsg(null);
      if (err instanceof GitHubRateLimitError) {
        setError({
          message: err.message,
          rateLimit: { repo: err.repo, zipUrl: err.zipUrl },
        });
      } else {
        setError({
          message: err instanceof Error ? err.message : '拉取 GitHub 时出错，请稍后重试或改用上传 ZIP。',
        });
      }
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    setActiveSampleId(null);
    setActiveRealId(null);
    void handleInspectSource(inputVal);
  }

  function handleSelectMaliciousSample(sample: MaliciousSampleMeta) {
    resetResultStates();
    setLoadingMsg(null);
    setActiveSampleId(sample.id);
    setActiveRealId(null);
    const sampleReport = runMaliciousSampleById(sample.id);
    setReport(sampleReport);
    scrollToResults();
  }

  function handleSelectRealExample(example: RealSkillExample) {
    setMode('url');
    setInputVal(example.source);
    setActiveSampleId(null);
    setActiveRealId(example.id);
    void handleInspectSource(example.source);
  }

  async function handlePickSkill(candidate: SkillCandidate | null) {
    if (!pendingSelection) return;
    setError(null);
    setCopiedAi(false);
    setShowPromptPreview(false);

    if (pendingSelection.kind === 'github') {
      const ctx = pendingSelection.context;
      setLoadingMsg(`正在扫描 ${candidate ? candidate.name : ctx.repoInfo.仓库}…`);
      try {
        const res = await scanGitHubSubdir(
          ctx,
          candidate ? candidate.dir : '',
          candidate ? candidate.name : ctx.repoInfo.仓库,
          setLoadingMsg
        );
        setPendingSelection(null);
        setReport(res);
        scrollToResults();
      } catch (err) {
        setError({ message: err instanceof Error ? err.message : '扫描失败' });
      } finally {
        setLoadingMsg(null);
      }
    } else {
      const ctx = pendingSelection.context;
      const res = scanLocalContext(
        ctx,
        candidate ? candidate.dir : '',
        candidate ? candidate.name : undefined
      );
      setPendingSelection(null);
      setReport(res);
      scrollToResults();
    }
  }

  async function handleFilesChosen(files: File[] | FileList | null) {
    if (!files || files.length === 0) return;
    resetResultStates();
    setActiveSampleId(null);
    setActiveRealId(null);
    setReport(null);
    setLoadingMsg('正在本地读取文件…');
    try {
      const arr = Array.from(files);
      const outcome =
        arr.length === 1 && arr[0].name.toLowerCase().endsWith('.zip')
          ? await inspectZipFile(arr[0], setLoadingMsg)
          : await inspectUploadedFiles(arr, setLoadingMsg);

      if (outcome.status === 'select_skill') {
        setPendingSelection({ kind: 'local', context: outcome.context });
      } else {
        setReport(outcome.report);
        scrollToResults();
      }
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : '读取本地文件失败，请确认文件格式正确。',
      });
    } finally {
      setLoadingMsg(null);
    }
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    const files = await extractDroppedFiles(e.dataTransfer);
    await handleFilesChosen(files);
  }

  async function handleCopyAiPrompt() {
    if (!aiPromptData) return;
    try {
      await navigator.clipboard.writeText(aiPromptData.prompt);
      setCopiedAi(true);
    } catch {
      // Fallback for restricted clipboard contexts
      const ta = document.createElement('textarea');
      ta.value = aiPromptData.prompt;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopiedAi(true);
    }
    setTimeout(() => setCopiedAi(false), 2600);
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <a
            href="#top"
            className="brand"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            <span className="brand-mark" aria-hidden="true">
              SC
            </span>
            <span>Skill 体检</span>
          </a>
          <span className="trust-pill">
            <span className="trust-dot" aria-hidden="true" />
            浏览器本地运行 · 零上传
          </span>
        </div>
      </header>

      <main className="main-container" id="top">
        <section className="hero">
          <h1 className="hero-title">装 Skill 前，先过一遍体检</h1>
          <p className="hero-desc">
            粘贴安装命令或 GitHub / skills.sh 链接，或者直接拖入 .zip / 文件夹 / SKILL.md。所有检查都在你的浏览器里完成，不上传任何文件，也不用装 Python。
          </p>
        </section>

        <section className="console-card" aria-label="输入检查目标">
          <div className="mode-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'url'}
              className={`mode-tab ${mode === 'url' ? 'active' : ''}`}
              onClick={() => setMode('url')}
            >
              粘贴命令 / 链接
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'upload'}
              className={`mode-tab ${mode === 'upload' ? 'active' : ''}`}
              onClick={() => setMode('upload')}
            >
              上传 ZIP / 文件夹 / SKILL.md
            </button>
          </div>

          <div className="console-body">
            {mode === 'url' ? (
              <form onSubmit={handleFormSubmit}>
                <div className="input-row">
                  <input
                    type="text"
                    className="source-input"
                    value={inputVal}
                    onChange={(e) => setInputVal(e.target.value)}
                    placeholder="npx skills add owner/repo --skill foo 或 GitHub / skills.sh 链接"
                    aria-label="安装命令、owner/repo、GitHub 或 skills.sh 链接"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={Boolean(loadingMsg)}
                    data-testid="submit-scan"
                  >
                    {loadingMsg ? '检查中…' : '开始体检'}
                  </button>
                </div>
                <p className="input-hint">
                  支持：整句 <code>npx skills add …</code>、<code>owner/repo</code>、GitHub 链接（含 <code>/tree/分支/子目录</code>）、<code>skills.sh</code> 链接。
                </p>
              </form>
            ) : (
              <div
                className={`dropzone ${isDragging ? 'dragging' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
              >
                <p className="dropzone-title">把 .zip 压缩包、文件夹或 SKILL.md 拖到这里</p>
                <p className="dropzone-sub">文件仅在本地浏览器内存中解压与扫描，绝不上传服务器</p>
                <div className="upload-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => zipInputRef.current?.click()}
                    disabled={Boolean(loadingMsg)}
                  >
                    选择 .zip 压缩包
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => folderInputRef.current?.click()}
                    disabled={Boolean(loadingMsg)}
                  >
                    选择整个文件夹
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => singleFileInputRef.current?.click()}
                    disabled={Boolean(loadingMsg)}
                  >
                    只选 SKILL.md
                  </button>
                </div>

                <input
                  ref={zipInputRef}
                  type="file"
                  accept=".zip,application/zip"
                  className="hidden-input"
                  data-testid="input-zip"
                  onChange={(e) => {
                    void handleFilesChosen(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  webkitdirectory=""
                  className="hidden-input"
                  data-testid="input-folder"
                  onChange={(e) => {
                    void handleFilesChosen(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={singleFileInputRef}
                  type="file"
                  accept=".md,.mdx,.txt,.sh,.py,.js,.ts,.ps1,.json,.yaml,.yml"
                  className="hidden-input"
                  data-testid="input-file"
                  onChange={(e) => {
                    void handleFilesChosen(e.target.files);
                    e.target.value = '';
                  }}
                />
              </div>
            )}
          </div>
        </section>

        {loadingMsg && (
          <div className="status-banner" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <span>{loadingMsg}</span>
          </div>
        )}

        {error && (
          <div className="error-banner" role="alert">
            <p className="error-title">{error.rateLimit ? 'GitHub 接口次数用完了' : '无法完成体检'}</p>
            <div>{error.message}</div>
            {error.rateLimit && (
              <div className="error-actions">
                <a
                  href={error.rateLimit.zipUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="error-link"
                >
                  去 GitHub 下载该仓库 ZIP ↗
                </a>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setMode('upload');
                    setError(null);
                  }}
                >
                  切换到上传 ZIP
                </button>
              </div>
            )}
          </div>
        )}

        {pendingSelection && (
          <section className="picker-card" aria-label="选择要体检的 Skill">
            <div className="picker-header">
              <div>
                <h2 className="picker-title">
                  这个{pendingSelection.kind === 'github' ? '仓库' : '压缩包/目录'}里有{' '}
                  {pendingSelection.context.candidates.length} 个 Skill
                </h2>
                <p className="picker-sub">
                  {pendingSelection.kind === 'github' && pendingSelection.context.parsed.skill
                    ? `没找到叫「${pendingSelection.context.parsed.skill}」的目录，请从下面直接点选一个：`
                    : '点选你要安装的那一个，或者直接扫描整个仓库：'}
                </p>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void handlePickSkill(null)}
              >
                扫描整个仓库
              </button>
            </div>

            <div className="picker-grid">
              {pendingSelection.context.candidates.map((cand) => (
                <button
                  key={cand.skillMdPath}
                  type="button"
                  className="skill-option"
                  onClick={() => void handlePickSkill(cand)}
                >
                  <span className="skill-option-name">{cand.name}</span>
                  <span className="skill-option-path">{cand.dir || '.'}</span>
                  {cand.description && <span className="skill-option-desc">{cand.description}</span>}
                </button>
              ))}
            </div>
          </section>
        )}

        {report && (
          <div ref={resultsRef} style={{ scrollMarginTop: '66px' }}>
            <VerdictCard report={report} />

            <div className="action-bar">
              <button
                type="button"
                className="action-btn action-btn-ai"
                onClick={() => void handleCopyAiPrompt()}
                data-testid="btn-copy-ai"
              >
                {copiedAi ? '✓ 已复制，直接粘贴给 AI 即可' : '复制给 AI 复查'}
              </button>
              <button
                type="button"
                className="action-btn action-btn-img"
                onClick={() => downloadVerdictCardPng(report)}
                data-testid="btn-save-png"
              >
                保存结果卡片图（适合发 X）
              </button>
            </div>

            {aiPromptData && (
              <div className="ai-review-box">
                <div className="ai-review-top">
                  <span>
                    <strong>为什么要给 AI 复查？</strong>
                    静态扫描只认关键词，换个写法就能躲过。点上方按钮会打包 <code>SKILL.md</code> 与相关脚本（共{' '}
                    {aiPromptData.includedFiles.length} 个文件{aiPromptData.truncatedAny ? '，超长已截断' : ''}），让 AI
                    把它们当纯数据读一遍，回答「运行什么 / 连去哪 / 读哪些文件」。
                  </span>
                  <button
                    type="button"
                    className="ai-review-toggle"
                    onClick={() => setShowPromptPreview((v) => !v)}
                  >
                    {showPromptPreview ? '收起提示词预览' : '预览复制内容'}
                  </button>
                </div>
                {showPromptPreview && (
                  <pre className="ai-prompt-pre" data-testid="ai-prompt-preview">
                    {aiPromptData.prompt}
                  </pre>
                )}
              </div>
            )}

            {report.notes && report.notes.length > 0 && (
              <div className="notes-box">
                {report.notes.map((n, i) => (
                  <p key={i}>{n}</p>
                ))}
              </div>
            )}

            {report.仓库信息 && (
              <section className="meta-card" aria-label="仓库与作者信息">
                <div className="meta-grid">
                  <div className="meta-item">
                    <span className="meta-label">GitHub 仓库</span>
                    <span className="meta-val mono">{report.仓库信息.仓库}</span>
                  </div>
                  <div className="meta-item">
                    <span className="meta-label">Star / Fork</span>
                    <span className="meta-val">
                      ★ {report.仓库信息.星.toLocaleString()} / {report.仓库信息.fork.toLocaleString()}
                    </span>
                  </div>
                  <div className="meta-item">
                    <span className="meta-label">仓库创建 / 最近推送</span>
                    <span className="meta-val">
                      {report.仓库信息.仓库创建 || '—'} / {report.仓库信息.最近推送 || '—'}
                    </span>
                  </div>
                  <div className="meta-item">
                    <span className="meta-label">作者账号注册时间</span>
                    <span className="meta-val">
                      {report.仓库信息.作者}（{report.仓库信息.作者注册 || '未知'}）
                    </span>
                  </div>
                  <div className="meta-item">
                    <span className="meta-label">检查目录</span>
                    <span className="meta-val mono">{report.查的位置}</span>
                  </div>
                  <div className="meta-item">
                    <span className="meta-label">扫描文件数</span>
                    <span className="meta-val">{report.文件数} 个</span>
                  </div>
                </div>
              </section>
            )}

            <FindingsList findings={report.问题} fileContents={report.fileContents} />

            {report.文件.length > 0 && (
              <section className="section-card">
                <details className="files-details">
                  <summary>
                    <span>已检查文件列表（共 {report.文件数} 个{report.文件数 > 80 ? '，展示前 80 个' : ''}）</span>
                    <span style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>点击展开</span>
                  </summary>
                  <ul className="files-list">
                    {report.文件.map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>
                </details>
              </section>
            )}
          </div>
        )}

        <ExamplesSection
          activeSampleId={activeSampleId}
          activeRealId={activeRealId}
          disabled={Boolean(loadingMsg)}
          onSelectMalicious={handleSelectMaliciousSample}
          onSelectReal={handleSelectRealExample}
        />
      </main>

      <footer className="site-footer">
        <div className="footer-inner">
          <div>
            <strong>隐私声明：</strong>
            所有检查完全在你的浏览器本地运行，没有后端，上传的 ZIP / 文件夹 / SKILL.md 不会发送到任何服务器；输入 GitHub 链接时，仅由浏览器直接请求 GitHub 官方公开接口（匿名每小时限 60 次，超限可改传 ZIP）。
          </div>
          <div>
            <strong>免责提醒：</strong>
            静态扫描只认已知危险特征，不保证绝对安全；混淆代码或运行时二次下载可能绕过规则。装任何第三方 Skill 前，建议配合「复制给 AI 复查」人工通读 <code>SKILL.md</code> 与自带脚本。
          </div>
        </div>
      </footer>
    </div>
  );
}
