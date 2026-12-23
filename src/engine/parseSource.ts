import type { ParsedSource } from './types.ts';

/**
 * Simple shlex-compatible tokenizer for pasted CLI commands like:
 *   npx skills add owner/repo --skill "my-skill"
 */
export function shellSplit(input: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let inQuote: "'" | '"' | null = null;
  let hasToken = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuote) {
      if (ch === inQuote) {
        inQuote = null;
      } else if (ch === '\\' && inQuote === '"' && i + 1 < input.length) {
        cur += input[++i];
      } else {
        cur += ch;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      inQuote = ch;
      hasToken = true;
    } else if (ch === '\\' && i + 1 < input.length) {
      cur += input[++i];
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = '';
        hasToken = false;
      }
    } else {
      cur += ch;
      hasToken = true;
    }
  }

  if (hasToken) {
    tokens.push(cur);
  }
  return tokens;
}

/**
 * Parse a user-pasted skill source (mirrors scripts/skill_check.py parse_source).
 * Accepts:
 *   - npx skills add owner/repo --skill foo
 *   - owner/repo or owner/repo@skill
 *   - https://github.com/owner/repo[/tree/<branch>/<subdir>]
 *   - https://skills.sh/owner/repo[/skill]
 */
export function parseSource(rawSrc: string, explicitSkill?: string | null): ParsedSource {
  let src = rawSrc.trim();
  let skill: string | null = explicitSkill ?? null;

  if (!src) {
    throw new Error('请粘贴安装命令、GitHub 链接、skills.sh 链接或 owner/repo');
  }

  if (src.startsWith('npx ') || ` ${src} `.includes(' skills add ')) {
    const parts = shellSplit(src);
    const addIdx = parts.indexOf('add');
    if (addIdx !== -1) {
      const rest = parts.slice(addIdx + 1);
      let tgt: string | null = null;
      for (let i = 0; i < rest.length; i++) {
        const p = rest[i];
        if (p === '--skill' || p === '-s') {
          if (i + 1 < rest.length) {
            skill = skill || rest[i + 1];
            i++;
          }
          continue;
        }
        if (p.startsWith('--skill=')) {
          skill = skill || p.slice('--skill='.length);
          continue;
        }
        if (p.startsWith('-s=')) {
          skill = skill || p.slice('-s='.length);
          continue;
        }
        if (!p.startsWith('-') && !tgt) {
          tgt = p;
        }
      }
      if (tgt) {
        src = tgt;
      }
    }
  }

  // skills.sh URL
  const skillsShMatch = src.match(/^https?:\/\/(www\.)?skills\.sh\/([\w.-]+)\/([\w.-]+)(?:\/([\w.-]+))?\/?(?:\?.*)?$/);
  if (skillsShMatch) {
    const owner = skillsShMatch[2];
    const repoName = skillsShMatch[3];
    return {
      kind: 'github',
      repo: `${owner}/${repoName}`,
      owner,
      repoName,
      branch: null,
      subdir: null,
      skill: skill || skillsShMatch[4] || null,
    };
  }

  // GitHub URL (including /tree/<branch>/<subdir> and /blob/<branch>/<path>)
  const ghMatch = src.match(
    /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(tree|blob)\/([^/]+)(?:\/(.+?))?)?\/?(?:\?.*)?$/
  );
  if (ghMatch) {
    const owner = ghMatch[1];
    const repoName = ghMatch[2];
    const mode = ghMatch[3] || null;
    const branch = ghMatch[4] || null;
    let subdir = ghMatch[5] ? ghMatch[5].replace(/\/+$/, '') : null;
    if (mode === 'blob' && subdir) {
      const lastSlash = subdir.lastIndexOf('/');
      subdir = lastSlash === -1 ? null : subdir.slice(0, lastSlash);
    }
    return {
      kind: 'github',
      repo: `${owner}/${repoName}`,
      owner,
      repoName,
      branch,
      subdir,
      skill,
    };
  }

  // owner/repo or owner/repo@skill
  const shortMatch = src.match(/^([\w.-]+)\/([\w.-]+)(?:@([\w.-]+))?$/);
  if (shortMatch) {
    const owner = shortMatch[1];
    const repoName = shortMatch[2];
    return {
      kind: 'github',
      repo: `${owner}/${repoName}`,
      owner,
      repoName,
      branch: null,
      subdir: null,
      skill: skill || shortMatch[3] || null,
    };
  }

  throw new Error(
    `认不出这个来源：「${rawSrc.trim().slice(0, 80)}」。支持 npx skills add 命令、owner/repo、GitHub 链接或 skills.sh 链接。`
  );
}
