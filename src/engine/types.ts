export type Severity = '高危' | '可疑' | '留意';

export interface RuleEntry {
  severity: Severity;
  category: string;
  message: string;
  pattern: string;
  caseSensitive: boolean;
}

export interface RulesConfig {
  severities: { HIGH: Severity; MED: Severity; LOW: Severity };
  maxFileBytes: number;
  codeRules: RuleEntry[];
  promptRules: RuleEntry[];
  badExt: Record<string, Severity>;
  scriptExt: string[];
  docExt: string[];
  binaryMediaExt: string[];
  allowedHidden: string[];
  ignoredFiles: string[];
  skipDirs: string[];
  invisibleRanges: [string, string][];
  strongInvisibleRanges: [string, string][];
  patterns: {
    mention: string;
    negated: string;
    longB64: string;
    longHex: string;
    htmlComment: string;
    allowedToolsWildcard: string;
    b64SafeContext: string;
  };
  repoChecks: {
    newAuthorSince: string;
    newRepoSince: string;
    lowStarsThreshold: number;
    suspiciousRepoSuffix: string;
  };
}

export interface Finding {
  等级: Severity;
  类别: string;
  说明: string;
  文件: string | null;
  行: number | null;
  片段: string | null;
}

export interface RepoInfo {
  仓库: string;
  星: number;
  fork: number;
  仓库创建: string;
  最近推送: string;
  作者: string;
  作者注册: string;
  作者公开仓库数: number | null;
  作者粉丝: number | null;
  是fork: boolean;
  已归档: boolean;
  默认分支?: string;
}

export type VirtualEntry =
  | {
      kind: 'file';
      /** POSIX path relative to repo/archive root (no leading slash) */
      path: string;
      bytes: Uint8Array;
    }
  | {
      kind: 'skipped_dir';
      /** POSIX path relative to root (e.g. "node_modules" or "sub/node_modules") */
      path: string;
      dirName: string;
      fileCount: number;
    }
  | {
      kind: 'symlink';
      path: string;
      target: string;
      escapesRoot: boolean;
    };

export interface SkillCandidate {
  name: string;
  dir: string; // "" for root, or "skills/pdf"
  skillMdPath: string;
  description?: string;
}

export interface ScanReport {
  来源: string;
  skillName: string;
  查的位置: string;
  仓库信息: RepoInfo | null;
  仓库里的skill: string[];
  文件数: number;
  文件: string[];
  结论码: 0 | 1 | 2;
  结论: string;
  问题: Finding[];
  /** Decoded UTF-8 text of scanned text files, keyed by relative path */
  fileContents: Record<string, string>;
  /** Warnings about skipped/truncated files (e.g. GitHub fetch limits) */
  notes?: string[];
  isSample?: boolean;
}

export interface ParsedSource {
  kind: 'github';
  repo: string; // "owner/repo"
  owner: string;
  repoName: string;
  branch: string | null;
  subdir: string | null;
  skill: string | null;
}
