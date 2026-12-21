import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');

const IGNORED_DIRECTORY_NAMES = new Set([
  '.git',
  '.wrangler',
  'assets',
  'dist',
  'models',
  'node_modules',
  'playwright-report',
  'test-results',
]);

const ALLOWED_SINGLE_DECLARATION_FILE = 'types/upstream.d.ts';

const EXTRA_AGENT_RULE_FILENAMES = new Set([
  '.cursorrules',
  '.windsurfrules',
  'AGENTS.override.md',
  'GEMINI.md',
  'copilot-instructions.md',
]);

const OFFLINE_HASH_COMMENT_EXTENSIONS = new Set(['.bash', '.py', '.sh', '.zsh']);
const PYTHON_EXTENSIONS = new Set(['.py']);
const RUST_EXTENSIONS = new Set(['.rs']);

const MAX_CODE_FILE_LINES = 1000;
const MAX_MARKDOWN_FILE_LINES = 800;

const FORBIDDEN_DOCUMENT_PHRASES = [
  '赋能',
  '抓手',
  '心智',
  '底座',
  '颗粒度',
  '全链路',
  '范式',
  '护城河',
  '触达',
  '态势',
  '编排',
  '闭环',
  '沉淀',
  '熵增',
  '组合拳',
  '打法',
  '拉齐',
  '顶层设计',
  '价值感知',
  '生态位',
  '反哺',
  '击穿',
  '破圈',
  '方法论',
  '水合',
  '有界世界系统',
  '有效态',
  '语义意图标记',
  '会话覆盖',
  '外观开发',
  '文档 Ownership',
  'Confirmed Draft',
] as const;

function toPosixRelativePath(absolutePath: string): string {
  return path.relative(REPOSITORY_ROOT, absolutePath).split(path.sep).join('/');
}

function countLogicalLines(content: string): number {
  if (content.length === 0) {
    return 0;
  }
  return content.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

function collectWorkspaceFiles(directoryPath: string): string[] {
  const collectedPaths: string[] = [];
  const entries = fs.readdirSync(directoryPath, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRECTORY_NAMES.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(directoryPath, entry.name);
    if (entry.isSymbolicLink()) {
      collectedPaths.push(fullPath);
      continue;
    }
    if (entry.isDirectory()) {
      collectedPaths.push(...collectWorkspaceFiles(fullPath));
      continue;
    }
    if (entry.isFile()) {
      collectedPaths.push(fullPath);
    }
  }
  return collectedPaths;
}

function verifyGovernanceFiles(relativePaths: readonly string[], violations: string[]): void {
  const agentsPath = path.join(REPOSITORY_ROOT, 'AGENTS.md');
  const claudePath = path.join(REPOSITORY_ROOT, 'CLAUDE.md');

  if (!fs.existsSync(agentsPath) || fs.lstatSync(agentsPath).isSymbolicLink()) {
    violations.push('AGENTS.md must exist at repository root as the canonical physical file.');
  }

  if (!fs.existsSync(claudePath) || !fs.lstatSync(claudePath).isSymbolicLink()) {
    violations.push('CLAUDE.md must exist at repository root as a symbolic link to AGENTS.md.');
  } else if (fs.readlinkSync(claudePath) !== 'AGENTS.md') {
    violations.push(
      `CLAUDE.md must point directly to "AGENTS.md", found "${fs.readlinkSync(claudePath)}".`,
    );
  }

  for (const relativePath of relativePaths) {
    const baseName = path.posix.basename(relativePath);
    if (
      (baseName === 'AGENTS.md' && relativePath !== 'AGENTS.md') ||
      (baseName === 'CLAUDE.md' && relativePath !== 'CLAUDE.md') ||
      EXTRA_AGENT_RULE_FILENAMES.has(baseName) ||
      relativePath.startsWith('.cursor/rules/')
    ) {
      violations.push(
        `${relativePath}: secondary agent rule files are prohibited; AGENTS.md is the single constitution.`,
      );
    }
  }

  const gitStatusOutput = execFileSync(
    'git',
    ['status', '--porcelain', '--', 'AGENTS.md', 'CLAUDE.md'],
    {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
    },
  ).trim();

  if (gitStatusOutput.length > 0 && process.env['HUMAN_APPROVED_AGENTS_MD'] !== '1') {
    violations.push(
      'AGENTS.md / CLAUDE.md has uncommitted changes. Modifying AGENTS.md is forbidden without explicit human approval (set HUMAN_APPROVED_AGENTS_MD=1 only when explicitly authorized by a human).',
    );
  }
}

function verifyProhibitedFiles(relativePaths: readonly string[], violations: string[]): void {
  for (const relativePath of relativePaths) {
    if (/\.todo\.[^/]+$/i.test(relativePath)) {
      violations.push(
        `${relativePath}: unimplemented *.todo.* stub files are prohibited; record future plans exclusively in docs/roadmap.md.`,
      );
    }
    if (relativePath.endsWith('.d.ts') && relativePath !== ALLOWED_SINGLE_DECLARATION_FILE) {
      violations.push(
        `${relativePath}: scattered .d.ts files are prohibited; place missing upstream declarations only in ${ALLOWED_SINGLE_DECLARATION_FILE}.`,
      );
    }
  }
}

function detectHashScriptCommentLines(content: string, isPython: boolean): number[] {
  const commentLines: number[] = [];
  let index = 0;
  let line = 1;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let tripleQuoteDelimiter: '"""' | "'''" | null = null;
  let tokenPrecedesExpressionValue = false;

  if (content.startsWith('#!')) {
    const firstNewline = content.indexOf('\n');
    if (firstNewline === -1) {
      return commentLines;
    }
    index = firstNewline + 1;
    line = 2;
  }

  while (index < content.length) {
    const char = content[index];
    const threeChars = content.slice(index, index + 3);

    if (char === '\n') {
      line += 1;
      index += 1;
      if (!inSingleQuote && !inDoubleQuote && tripleQuoteDelimiter === null) {
        tokenPrecedesExpressionValue = false;
      }
      continue;
    }

    if (tripleQuoteDelimiter !== null) {
      if (char === '\\') {
        if (content[index + 1] === '\n') {
          line += 1;
        }
        index += 2;
        continue;
      }
      if (threeChars === tripleQuoteDelimiter) {
        tripleQuoteDelimiter = null;
        index += 3;
        continue;
      }
      index += 1;
      continue;
    }

    if (inSingleQuote) {
      if (char === '\\' && !isPython) {
        index += 1;
        continue;
      }
      if (char === '\\' && isPython) {
        if (content[index + 1] === '\n') {
          line += 1;
        }
        index += 2;
        continue;
      }
      if (char === "'") {
        inSingleQuote = false;
      }
      index += 1;
      continue;
    }

    if (inDoubleQuote) {
      if (char === '\\') {
        if (content[index + 1] === '\n') {
          line += 1;
        }
        index += 2;
        continue;
      }
      if (char === '"') {
        inDoubleQuote = false;
      }
      index += 1;
      continue;
    }

    if (isPython && (threeChars === '"""' || threeChars === "'''")) {
      if (!tokenPrecedesExpressionValue) {
        commentLines.push(line);
      }
      tripleQuoteDelimiter = threeChars;
      tokenPrecedesExpressionValue = true;
      index += 3;
      continue;
    }

    if (char === "'") {
      inSingleQuote = true;
      tokenPrecedesExpressionValue = true;
      index += 1;
      continue;
    }

    if (char === '"') {
      inDoubleQuote = true;
      tokenPrecedesExpressionValue = true;
      index += 1;
      continue;
    }

    if (char === '#') {
      commentLines.push(line);
      const nextNewline = content.indexOf('\n', index);
      if (nextNewline === -1) {
        break;
      }
      index = nextNewline;
      continue;
    }

    if (char !== undefined && !/\s/.test(char)) {
      if (char === ':') {
        tokenPrecedesExpressionValue = false;
      } else {
        tokenPrecedesExpressionValue = true;
      }
    }

    index += 1;
  }

  return commentLines;
}

function matchRustRawStringOpening(content: string, startIndex: number): number | null {
  if (content[startIndex] !== 'r') {
    return null;
  }
  let hashCount = 0;
  let cursor = startIndex + 1;
  while (content[cursor] === '#') {
    hashCount += 1;
    cursor += 1;
  }
  if (content[cursor] === '"') {
    return hashCount;
  }
  return null;
}

function detectRustCommentLines(content: string): number[] {
  const commentLines: number[] = [];
  let index = 0;
  let line = 1;
  let inDoubleQuote = false;
  let rawStringHashCount: number | null = null;
  let inBlockCommentDepth = 0;

  if (content.startsWith('#!/')) {
    const firstNewline = content.indexOf('\n');
    if (firstNewline === -1) {
      return commentLines;
    }
    index = firstNewline + 1;
    line = 2;
  }

  while (index < content.length) {
    const char = content[index];
    const twoChars = content.slice(index, index + 2);

    if (char === '\n') {
      line += 1;
      index += 1;
      continue;
    }

    if (inBlockCommentDepth > 0) {
      if (twoChars === '/*') {
        inBlockCommentDepth += 1;
        index += 2;
        continue;
      }
      if (twoChars === '*/') {
        inBlockCommentDepth -= 1;
        index += 2;
        continue;
      }
      index += 1;
      continue;
    }

    if (rawStringHashCount !== null) {
      if (char === '"') {
        const closingHashes = '#'.repeat(rawStringHashCount);
        if (content.slice(index + 1, index + 1 + rawStringHashCount) === closingHashes) {
          index += 1 + rawStringHashCount;
          rawStringHashCount = null;
          continue;
        }
      }
      index += 1;
      continue;
    }

    if (inDoubleQuote) {
      if (char === '\\') {
        if (content[index + 1] === '\n') {
          line += 1;
        }
        index += 2;
        continue;
      }
      if (char === '"') {
        inDoubleQuote = false;
      }
      index += 1;
      continue;
    }

    const rawHashes = matchRustRawStringOpening(content, index);
    if (rawHashes !== null) {
      rawStringHashCount = rawHashes;
      index += 2 + rawHashes;
      continue;
    }

    if (char === '"') {
      inDoubleQuote = true;
      index += 1;
      continue;
    }

    if (char === "'") {
      if (content[index + 1] === '\\') {
        const closingTick = content.indexOf("'", index + 2);
        if (closingTick !== -1 && closingTick - index <= 12) {
          index = closingTick + 1;
          continue;
        }
      } else if (content[index + 2] === "'") {
        index += 3;
        continue;
      }
      index += 1;
      continue;
    }

    if (twoChars === '//') {
      commentLines.push(line);
      const nextNewline = content.indexOf('\n', index);
      if (nextNewline === -1) {
        break;
      }
      index = nextNewline;
      continue;
    }

    if (twoChars === '/*') {
      commentLines.push(line);
      inBlockCommentDepth = 1;
      index += 2;
      continue;
    }

    index += 1;
  }

  return commentLines;
}

function verifyOfflineScripts(relativePaths: readonly string[], violations: string[]): void {
  for (const relativePath of relativePaths) {
    const extension = path.posix.extname(relativePath);
    const isHashScript = OFFLINE_HASH_COMMENT_EXTENSIONS.has(extension);
    const isRustScript = RUST_EXTENSIONS.has(extension);
    if (!isHashScript && !isRustScript) {
      continue;
    }

    const fullPath = path.join(REPOSITORY_ROOT, relativePath);
    if (fs.lstatSync(fullPath).isSymbolicLink()) {
      continue;
    }
    const content = fs.readFileSync(fullPath, 'utf8');
    const lineCount = countLogicalLines(content);
    if (lineCount > MAX_CODE_FILE_LINES) {
      violations.push(
        `${relativePath}: exceeds ${MAX_CODE_FILE_LINES} lines (${lineCount} lines).`,
      );
    }

    const commentLines = isHashScript
      ? detectHashScriptCommentLines(content, PYTHON_EXTENSIONS.has(extension))
      : detectRustCommentLines(content);

    for (const commentLine of commentLines) {
      violations.push(`${relativePath}:${commentLine}: comments are prohibited.`);
    }
  }
}

interface MarkdownLinkOccurrence {
  readonly lineNumber: number;
  readonly rawTarget: string;
}

function extractMarkdownLinksOutsideCodeFences(content: string): MarkdownLinkOccurrence[] {
  const occurrences: MarkdownLinkOccurrence[] = [];
  const lines = content.split(/\r?\n/);
  let activeFenceMarker: string | null = null;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawLine = lines[lineIndex] ?? '';
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(rawLine);
    if (fenceMatch !== null) {
      const markerChar = fenceMatch[1]?.[0] ?? '`';
      const markerLength = fenceMatch[1]?.length ?? 3;
      if (activeFenceMarker === null) {
        activeFenceMarker = markerChar.repeat(markerLength);
      } else if (
        markerChar === activeFenceMarker[0] &&
        markerLength >= activeFenceMarker.length &&
        /^\s*(`{3,}|~{3,})\s*$/.test(rawLine)
      ) {
        activeFenceMarker = null;
      }
      continue;
    }

    if (activeFenceMarker !== null) {
      continue;
    }

    const lineWithoutInlineCode = rawLine.replace(/`[^`]*`/g, '');
    const linkPattern = /!?\[[^\]]*\]\(([^)]+)\)/g;
    let match = linkPattern.exec(lineWithoutInlineCode);
    while (match !== null) {
      const captured = match[1]?.trim() ?? '';
      const targetToken = captured.split(/\s+/)[0]?.replace(/^<|>$/g, '') ?? '';
      if (targetToken.length > 0) {
        occurrences.push({
          lineNumber: lineIndex + 1,
          rawTarget: targetToken,
        });
      }
      match = linkPattern.exec(lineWithoutInlineCode);
    }
  }

  return occurrences;
}

function isExternalOrAnchorLink(rawTarget: string): boolean {
  return (
    rawTarget.startsWith('#') ||
    rawTarget.startsWith('http://') ||
    rawTarget.startsWith('https://') ||
    rawTarget.startsWith('mailto:') ||
    rawTarget.startsWith('data:') ||
    rawTarget.startsWith('conversation://')
  );
}

function resolveMarkdownRelativeTarget(markdownRelativePath: string, rawTarget: string): string {
  const withoutFragment = rawTarget.split('#')[0]?.split('?')[0] ?? '';
  const decodedTarget = decodeURIComponent(withoutFragment);
  if (decodedTarget.startsWith('/')) {
    return path.join(REPOSITORY_ROOT, decodedTarget.slice(1));
  }
  const markdownDirectory = path.dirname(path.join(REPOSITORY_ROOT, markdownRelativePath));
  return path.resolve(markdownDirectory, decodedTarget);
}

function verifyMarkdownDocumentation(relativePaths: readonly string[], violations: string[]): void {
  const markdownPaths = relativePaths.filter((relativePath) => {
    if (!relativePath.endsWith('.md') || relativePath === 'CLAUDE.md') {
      return false;
    }
    return true;
  });

  const indexedDocPathsInReadme = new Set<string>();
  const readmeAbsolutePath = path.join(REPOSITORY_ROOT, 'README.md');
  if (fs.existsSync(readmeAbsolutePath)) {
    const readmeContent = fs.readFileSync(readmeAbsolutePath, 'utf8');
    for (const link of extractMarkdownLinksOutsideCodeFences(readmeContent)) {
      if (isExternalOrAnchorLink(link.rawTarget)) {
        continue;
      }
      const resolvedPath = resolveMarkdownRelativeTarget('README.md', link.rawTarget);
      indexedDocPathsInReadme.add(toPosixRelativePath(resolvedPath));
    }
  }

  for (const relativePath of markdownPaths) {
    const isRootAllowed = relativePath === 'AGENTS.md' || relativePath === 'README.md';
    const isDocsMember = relativePath.startsWith('docs/');
    if (!isRootAllowed && !isDocsMember) {
      violations.push(
        `${relativePath}: rogue markdown location; documents may only live at AGENTS.md, README.md, or under docs/.`,
      );
    }

    if (isDocsMember && !indexedDocPathsInReadme.has(relativePath)) {
      violations.push(
        `${relativePath}: unindexed domain document; every markdown document under docs/ must be linked in README.md.`,
      );
    }

    const fullPath = path.join(REPOSITORY_ROOT, relativePath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const lineCount = countLogicalLines(content);
    if (lineCount > MAX_MARKDOWN_FILE_LINES) {
      violations.push(
        `${relativePath}: exceeds ${MAX_MARKDOWN_FILE_LINES} lines (${lineCount} lines); keep one domain per document under ${MAX_MARKDOWN_FILE_LINES} lines.`,
      );
    }

    for (const link of extractMarkdownLinksOutsideCodeFences(content)) {
      if (isExternalOrAnchorLink(link.rawTarget)) {
        continue;
      }
      const targetPath = resolveMarkdownRelativeTarget(relativePath, link.rawTarget);
      if (!fs.existsSync(targetPath)) {
        violations.push(
          `${relativePath}:${link.lineNumber}: broken relative link "${link.rawTarget}".`,
        );
      }
    }

    const lines = content.split(/\r?\n/);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const lineText = lines[lineIndex] ?? '';
      for (const phrase of FORBIDDEN_DOCUMENT_PHRASES) {
        if (lineText.includes(phrase)) {
          violations.push(
            `${relativePath}:${lineIndex + 1}: contains prohibited jargon or historical/ceremonial phrase "${phrase}".`,
          );
        }
      }
    }
  }
}

function runRepositoryHygieneCheck(): void {
  const absolutePaths = collectWorkspaceFiles(REPOSITORY_ROOT);
  const relativePaths = absolutePaths.map(toPosixRelativePath).toSorted();
  const violations: string[] = [];

  verifyGovernanceFiles(relativePaths, violations);
  verifyProhibitedFiles(relativePaths, violations);
  verifyOfflineScripts(relativePaths, violations);
  verifyMarkdownDocumentation(relativePaths, violations);

  if (violations.length > 0) {
    process.stderr.write(
      `Repository hygiene check failed with ${violations.length} violation(s):\n`,
    );
    for (const violation of violations) {
      process.stderr.write(`  - ${violation}\n`);
    }
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `pass: Repository hygiene verified across ${relativePaths.length} workspace files\n`,
  );
}

runRepositoryHygieneCheck();
