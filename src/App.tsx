import { useMemo, useRef, useState } from 'react';
import { ExamplesSection } from './components/ExamplesSection.tsx';
import { FindingsList } from './components/FindingsList.tsx';
import { HeroScanner } from './components/HeroScanner.tsx';
import { VerdictCard } from './components/VerdictCard.tsx';
import { buildAiReviewPrompt } from './engine/aiPrompt.ts';
import {
  GitHubRateLimitError,
  inspectGitHubSource,
  scanGitHubSubdir,
  type GitHubRepoContext,
} from './engine/github.ts';
import { parseSource } from './engine/parseSource.ts';
import { runMaliciousSampleById, type MaliciousSampleMeta, type RealSkillExample } from './engine/sample.ts';
import type { ScanReport, SkillCandidate } from './engine/types.ts';
import {
  extractDroppedFiles,
  inspectUploadedFiles,
  inspectZipFile,
  scanLocalContext,
  type LocalArchiveContext,
} from './engine/upload.ts';
import { downloadVerdictCardPng } from './utils/exportCardPng.ts';

/** 包裹过机动画的最短时长；减少动态效果时不等待 */
const rideMs = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1900);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 作为 ref 使用：元素一出现就滚进视野 */
const bringIntoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' });

const CHECKS = [
  ['远程执行', '下载后直接运行、隐藏窗口、编码命令'],
  ['提示词注入', '瞒着用户、忽略规则、隐形字符'],
  ['偷数据', '浏览器密码、加密钱包、系统凭据'],
  ['外发与自启', '可疑回传地址、计划任务、安装钩子'],
  ['来源', '新账号、新仓库、仿冒热门名'],
];

type InputMode = 'url' | 'upload';

type PendingSelection =
  { kind: 'github'; context: GitHubRepoContext } | { kind: 'local'; context: LocalArchiveContext };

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
  const stageRef = useRef<HTMLDivElement>(null);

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

  /** 开始过机：把安检机滚到眼前，返回最短动画时长的计时 */
  function startRide(message: string) {
    setLoadingMsg(message);
    stageRef.current?.scrollIntoView({ block: 'center' });
    return wait(rideMs());
  }

  /** 等包裹过完机再亮结论，让屏幕上的结果停留一下，然后滚到明细 */
  async function showReport(next: ScanReport, ride: Promise<unknown>) {
    await ride;
    setLoadingMsg(null);
    setReport(next);
    await wait(rideMs() / 2);
    resultsRef.current?.scrollIntoView({ block: 'start' });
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

    const ride = startRide(`正在连接 GitHub 查询 ${parsed.repo}…`);
    try {
      const outcome = await inspectGitHubSource(rawInput.trim(), parsed, setLoadingMsg);
      if (outcome.status === 'select_skill') {
        setLoadingMsg(null);
        setPendingSelection({ kind: 'github', context: outcome.context });
      } else {
        await showReport(outcome.report, ride);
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
    setReport(null);
    setActiveSampleId(sample.id);
    setActiveRealId(null);
    void showReport(runMaliciousSampleById(sample.id), startRide(`正在扫描 ${sample.title}…`));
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
      const ride = startRide(`正在扫描 ${candidate ? candidate.name : ctx.repoInfo.仓库}…`);
      try {
        const res = await scanGitHubSubdir(
          ctx,
          candidate ? candidate.dir : '',
          candidate ? candidate.name : ctx.repoInfo.仓库,
          setLoadingMsg,
        );
        setPendingSelection(null);
        await showReport(res, ride);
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
        candidate ? candidate.name : undefined,
      );
      setPendingSelection(null);
      await showReport(res, startRide(`正在扫描 ${res.skillName}…`));
    }
  }

  async function handleFilesChosen(files: File[] | FileList | null) {
    if (!files || files.length === 0) return;
    resetResultStates();
    setActiveSampleId(null);
    setActiveRealId(null);
    setReport(null);
    const ride = startRide('正在本地读取文件…');
    try {
      const arr = Array.from(files);
      const outcome =
        arr.length === 1 && arr[0].name.toLowerCase().endsWith('.zip')
          ? await inspectZipFile(arr[0], setLoadingMsg)
          : await inspectUploadedFiles(arr, setLoadingMsg);

      if (outcome.status === 'select_skill') {
        setPendingSelection({ kind: 'local', context: outcome.context });
      } else {
        await showReport(outcome.report, ride);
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
      <header className="wrap topbar">
        <a href="#top" className="brand">
          <svg viewBox="0 0 28 28" aria-hidden="true">
            <path d="M14 1.5 25 5v8.5c0 6.3-4.4 10.9-11 13-6.6-2.1-11-6.7-11-13V5Z" fill="var(--blue)" />
            <path d="M7 13.5h14" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
          Skill 体检
        </a>
        <span className="topbar-note">浏览器本地运行，零上传</span>
      </header>

      <main>
        <section className="wrap hero">
          <div className="hero-text">
            <h1>
              <span>装 Skill 前，</span>
              <span>先过一遍体检</span>
            </h1>
            <p>
              粘贴安装命令或 GitHub / skills.sh 链接，或者直接拖入 .zip / 文件夹 /
              SKILL.md。所有检查都在你的浏览器里完成，不上传任何文件，也不用装 Python。
            </p>
          </div>
          <div ref={stageRef}>
            <HeroScanner
              scanning={Boolean(loadingMsg)}
              sampleId={activeSampleId}
              verdict={report ? report.结论码 : null}
            />
          </div>
        </section>

        <section className="wrap" aria-label="输入检查目标">
          <div className="console">
            <div className="modes" role="group" aria-label="输入方式">
              <button type="button" aria-pressed={mode === 'url'} onClick={() => setMode('url')}>
                粘贴命令 / 链接
              </button>
              <button type="button" aria-pressed={mode === 'upload'} onClick={() => setMode('upload')}>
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
                    支持：整句 <code>npx skills add …</code>、<code>owner/repo</code>、GitHub 链接（含{' '}
                    <code>/tree/分支/子目录</code>）、<code>skills.sh</code> 链接。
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

            {loadingMsg && (
              <div className="status" role="status" aria-live="polite">
                <p>{loadingMsg}</p>
                <div className="scanline" aria-hidden="true" />
              </div>
            )}

            <div className="checks">
              <h2>会查这些</h2>
              <dl>
                {CHECKS.map(([name, detail]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{detail}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        {error && (
          <div ref={bringIntoView} className="wrap" role="alert">
            <div className="error">
              <p className="error-title">{error.rateLimit ? 'GitHub 接口次数用完了' : '无法完成体检'}</p>
              <div>{error.message}</div>
              {error.rateLimit && (
                <div className="error-actions">
                  <a href={error.rateLimit.zipUrl} target="_blank" rel="noreferrer" className="error-link">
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
          </div>
        )}

        {pendingSelection && (
          <section ref={bringIntoView} className="wrap picker" aria-label="选择要体检的 Skill">
            <div className="picker-head">
              <div>
                <h2>
                  这个{pendingSelection.kind === 'github' ? '仓库' : '压缩包/目录'}里有{' '}
                  {pendingSelection.context.candidates.length} 个 Skill
                </h2>
                <p>
                  {pendingSelection.kind === 'github' && pendingSelection.context.parsed.skill
                    ? `没找到叫「${pendingSelection.context.parsed.skill}」的目录，请从下面直接点选一个：`
                    : '点选你要安装的那一个，或者直接扫描整个仓库：'}
                </p>
              </div>
              <button
                type="button"
                className="btn-secondary"
                disabled={Boolean(loadingMsg)}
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
                  disabled={Boolean(loadingMsg)}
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
          <div ref={resultsRef} className="wrap report">
            <div className="report-side">
              <VerdictCard report={report} />

              <div className="actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void handleCopyAiPrompt()}
                  data-testid="btn-copy-ai"
                >
                  {copiedAi ? '已复制，直接粘贴给 AI 即可' : '复制给 AI 复查'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void downloadVerdictCardPng(report)}
                  data-testid="btn-save-png"
                >
                  保存结果卡片图
                </button>
              </div>
            </div>

            <div className="report-main">
              {aiPromptData && (
                <div className="ai-review">
                  <h3>为什么要给 AI 复查？</h3>
                  <p>
                    静态扫描只认关键词，换个写法就能躲过。「复制给 AI 复查」会打包 <code>SKILL.md</code>{' '}
                    与相关脚本（共 {aiPromptData.includedFiles.length} 个文件
                    {aiPromptData.truncatedAny ? '，超长已截断' : ''}），让 AI
                    把它们当纯数据读一遍，回答「运行什么 / 连去哪 / 读哪些文件」。
                  </p>
                  <button
                    type="button"
                    className="btn-text"
                    aria-expanded={showPromptPreview}
                    onClick={() => setShowPromptPreview((v) => !v)}
                  >
                    {showPromptPreview ? '收起提示词预览' : '预览复制内容'}
                  </button>
                  {showPromptPreview && (
                    <pre className="ai-prompt-pre" data-testid="ai-prompt-preview">
                      {aiPromptData.prompt}
                    </pre>
                  )}
                </div>
              )}

              {report.notes && report.notes.length > 0 && (
                <div className="notes">
                  {report.notes.map((n, i) => (
                    <p key={i}>{n}</p>
                  ))}
                </div>
              )}

              {report.仓库信息 && (
                <dl className="meta" aria-label="仓库与作者信息">
                  <div>
                    <dt>GitHub 仓库</dt>
                    <dd className="mono">{report.仓库信息.仓库}</dd>
                  </div>
                  <div>
                    <dt>Star / Fork</dt>
                    <dd>
                      ★ {report.仓库信息.星.toLocaleString()} / {report.仓库信息.fork.toLocaleString()}
                    </dd>
                  </div>
                  <div>
                    <dt>仓库创建 / 最近推送</dt>
                    <dd>
                      <span className="nowrap">{report.仓库信息.仓库创建 || '—'} /</span>{' '}
                      <span className="nowrap">{report.仓库信息.最近推送 || '—'}</span>
                    </dd>
                  </div>
                  <div>
                    <dt>作者账号注册时间</dt>
                    <dd>
                      {report.仓库信息.作者}
                      <span className="nowrap">（{report.仓库信息.作者注册 || '未知'}）</span>
                    </dd>
                  </div>
                  <div>
                    <dt>检查目录</dt>
                    <dd className="mono">{report.查的位置}</dd>
                  </div>
                  <div>
                    <dt>扫描文件数</dt>
                    <dd>{report.文件数} 个</dd>
                  </div>
                </dl>
              )}

              <FindingsList findings={report.问题} fileContents={report.fileContents} />

              {report.文件.length > 0 && (
                <details className="files">
                  <summary>
                    已检查文件列表（共 {report.文件数} 个{report.文件数 > 80 ? '，展示前 80 个' : ''}）
                  </summary>
                  <ul>
                    {report.文件.map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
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
        <div className="wrap">
          <section>
            <h2>隐私声明</h2>
            <p>
              所有检查完全在你的浏览器本地运行，没有后端，上传的 ZIP / 文件夹 / SKILL.md
              不会发送到任何服务器；输入 GitHub 链接时，仅由浏览器直接请求 GitHub 官方公开接口（匿名每小时限
              60 次，超限可改传 ZIP）。
            </p>
          </section>
          <section>
            <h2>免责提醒</h2>
            <p>
              静态扫描只认已知危险特征，不保证绝对安全；混淆代码或运行时二次下载可能绕过规则。装任何第三方
              Skill 前，建议配合「复制给 AI 复查」人工通读 <code>SKILL.md</code> 与自带脚本。
            </p>
          </section>
        </div>
      </footer>
    </div>
  );
}
