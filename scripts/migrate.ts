/**
 * Migration script: reads monthly markdown files from ~/.claude/daily-logs/
 * and outputs individual session files with frontmatter to src/content/docs/.
 *
 * Usage: npx tsx scripts/migrate.ts
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'fs';
import { join, basename } from 'path';
import { homedir } from 'os';

// ─── Configuration ───────────────────────────────────────────────────────────

const SOURCE_DIR = join(homedir(), '.claude', 'daily-logs');
const OUTPUT_DIR = join(import.meta.dirname, '..', 'src', 'content', 'docs');

const KNOWN_REPOS = [
  'front-end', 'railsapp', 'ui', 'claude-config', 'front-end-infra',
  'cli', 'canvas', 'fluid', 'tailwind-config', 'studio-tactics',
  'studio-apps', 'ojos', 'docker-images', 'codemods', 'claude-marketplace',
  'claude-personalities', 'npm-oidc-release', 'fantastic-beasts',
  'npm-conventional-commits',
];

/**
 * Tag keywords — matched against the objective and the "What We Accomplished" section
 * to avoid noise from incidental mentions in challenges/follow-ups.
 */
const TAG_KEYWORDS: Record<string, string[]> = {
  'bug-fix': ['bug', 'fix bug', 'fixed bug', 'regression', 'broken'],
  'feature': ['implement', 'create new', 'add new', 'built new', 'new feature'],
  'refactor': ['refactor', 'migrate', 'migration', 'restructure'],
  'testing': ['cypress', 'spec', 'percy', 'tdd', 'test coverage', 'test infrastructure'],
  'infrastructure': ['github actions', 'docker', 'deployment', 'oidc', 'dependabot', 'ci workflow', 'ci/cd'],
  'eslint': ['eslint', 'lint rule'],
  'design-system': ['storybook', 'ink component', '@movable/ui', 'design system'],
  'api': ['api endpoint', 'controller', 'serializer', 'v4 api', 'rest api'],
  'documentation': ['documentation', 'readme', 'notion page', 'wrote doc'],
  'debugging': ['debug', 'investigate', 'diagnose', 'root cause', 'troubleshoot'],
  'performance': ['performance', 'optimize', 'speed up', 'memory leak'],
  'upgrade': ['upgrade', 'bump', 'modernize', 'mui v7', 'mui v9', 'react 19', 'node 24'],
  'automation': ['automat', 'codemod', 'shortcut sync', 'github action'],
  'multi-repo': ['cross-repo', 'multi-repo', 'across repo', 'multiple repo', 'three repos'],
};

const MONTH_FILE_PATTERN = /^\d{4}-\d{2}\.md$/;

// ─── Types ───────────────────────────────────────────────────────────────────

interface Session {
  date: string;       // YYYY-MM-DD
  sessionNumber: number;
  duration: string;
  objective: string;
  rating: number | null;
  role: string;
  repos: string[];
  tags: string[];
  shortcut: string;
  body: string;
  title: string;
}

// ─── Parsing helpers ─────────────────────────────────────────────────────────

function extractField(text: string, ...patterns: RegExp[]): string {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1].trim();
  }
  return '';
}

function extractDuration(text: string): string {
  return extractField(
    text,
    /\*\*Duration:\*\*\s*(.+?)(?:\s*$|\n)/m,
    /- Duration:\s*(.+?)(?:\s*$|\n)/m,
  );
}

function extractObjective(text: string): string {
  // Try single objective first
  let obj = extractField(
    text,
    /\*\*Main Objective:\*\*\s*(.+?)(?:\s*$|\n)/m,
    /\*\*Objective:\*\*\s*(.+?)(?:\s*$|\n)/m,
  );
  if (obj) return obj;

  // Try numbered objectives (take first one)
  const multiMatch = text.match(/\*\*Main Objectives:\*\*\s*\n\s*1\.\s*(.+?)(?:\s*$|\n)/m);
  if (multiMatch) return multiMatch[1].trim();

  return '';
}

function extractRating(text: string): number | null {
  // **Success Rating:** N/10 or ### Session Rating: N/10
  const match = text.match(/(?:\*\*Success Rating:\*\*|### Session Rating:)\s*(\d+)\/10/);
  if (match) return parseInt(match[1], 10);
  return null;
}

function extractRole(text: string): string {
  const humanLine = text.match(/\*\*Human(?:\s*\([^)]*\))?:\*\*\s*(.+?)(?:\s*$|\n)/m);
  if (!humanLine) return '';

  const desc = humanLine[1].toLowerCase();
  if (/\bdirect/i.test(desc)) return 'directing';
  if (/\breview/i.test(desc)) return 'reviewing';
  if (/\bcollaborat|pair/i.test(desc)) return 'collaborating';
  if (/\blearn/i.test(desc)) return 'learning';
  if (/\btroubleshoot/i.test(desc)) return 'troubleshooting';
  if (/\bdebug/i.test(desc)) return 'debugging';
  return 'collaborating';
}

function extractRepos(text: string): string[] {
  const repos = new Set<string>();

  // Match movableink/repo-name patterns
  const orgMatches = text.matchAll(/movableink\/([a-z][-a-z0-9]*)/gi);
  for (const m of orgMatches) {
    const repoName = m[1].toLowerCase();
    if (KNOWN_REPOS.includes(repoName)) {
      repos.add(repoName);
    }
  }

  // Match nicksteffens/repo-name patterns
  const personalMatches = text.matchAll(/nicksteffens\/([a-z][-a-z0-9]*)/gi);
  for (const m of personalMatches) {
    const repoName = m[1].toLowerCase();
    if (KNOWN_REPOS.includes(repoName)) {
      repos.add(repoName);
    }
  }

  // Match @movable/ui or @movable/eslint-plugin-ui
  if (/@movable\/ui/i.test(text) || /movable\/ui/i.test(text)) {
    repos.add('ui');
  }

  // Check for known repo references in context
  const lowerText = text.toLowerCase();
  if (/\bstudio\b/.test(lowerText) && /\bfront-end\b/.test(lowerText)) {
    repos.add('front-end');
  }
  if (/\brails\b/.test(lowerText) && /\bbackend\b/.test(lowerText)) {
    repos.add('railsapp');
  }
  // Check for PR patterns: PR #NNNN in front-end
  if (/front-end\/pull/i.test(text) || /front-end\/#/i.test(text)) {
    repos.add('front-end');
  }
  if (/movableink\/pull/i.test(text) || /movableink\/#/i.test(text)) {
    repos.add('railsapp');
  }

  return [...repos].sort();
}

function extractShortcut(text: string): string {
  const match = text.match(/[sS][cC]-(\d+)/);
  return match ? `sc-${match[1]}` : '';
}

function generateTags(text: string, objective: string): string[] {
  const tags = new Set<string>();

  // Use objective + title + "What We Accomplished" section for tag matching
  // to avoid noise from incidental keyword mentions in challenges/follow-ups
  const accomplishedMatch = text.match(/### What We Accomplished[\s\S]*?(?=###|$)/i);
  const relevantText = [
    objective,
    accomplishedMatch ? accomplishedMatch[0] : '',
  ].join('\n').toLowerCase();

  for (const [tag, keywords] of Object.entries(TAG_KEYWORDS)) {
    for (const kw of keywords) {
      if (relevantText.includes(kw)) {
        tags.add(tag);
        break;
      }
    }
  }

  // Also derive a tag from the objective if it's clearly a bug fix
  const lowerObj = objective.toLowerCase();
  if (/\bfix\b/.test(lowerObj) || /\bbug\b/.test(lowerObj)) {
    tags.add('bug-fix');
  }
  if (/\bresearch\b|\binvestigat\b|\baudit\b/.test(lowerObj)) {
    tags.add('research');
  }
  if (/\breview\b|\bpr review\b/.test(lowerObj)) {
    tags.add('review');
  }

  return [...tags].sort();
}

function truncateTitle(objective: string, maxLen = 80): string {
  if (!objective) return 'Session log';
  // Strip SC ticket references and parenthetical details for the title
  let title = objective
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s*-\s*sc-\d+/gi, '')
    .replace(/\s*sc-\d+\s*/gi, '')
    .trim();

  if (title.length > maxLen) {
    title = title.substring(0, maxLen - 3).replace(/\s+\S*$/, '') + '...';
  }
  return title || 'Session log';
}

/**
 * Strip session overview/metadata blocks from the body content.
 * Removes:
 * - ### Session Overview / ### Session N Overview headings
 * - ### Afternoon Session / ### Evening Session / etc. headings
 * - ### Session N - Description headings
 * - Metadata lines: Duration, Main Objective, Objective, Success Rating
 * - ### Session Rating lines
 * - ### Follow-Up Session headings that are session-start markers
 *
 * Keeps the heading if it carries meaningful non-metadata content.
 */
function stripOverviewBlock(body: string): string {
  const lines = body.split('\n');
  const result: string[] = [];
  let skipping = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Detect start of overview block — any session-start heading
    if (
      /^###\s+(Session\s+\d*\s*Overview|Session Overview)/i.test(line) ||
      /^###\s+(Afternoon|Evening|Morning|Follow-Up|Follow Up)\s+Session/i.test(line) ||
      /^###\s+Session\s+\d+\s*[-–]/i.test(line)
    ) {
      skipping = true;
      continue;
    }

    // Also detect standalone metadata headers (some sessions start with **Session Overview** instead of ###)
    if (/^\*\*Session Overview\*\*/i.test(trimmed)) {
      skipping = true;
      continue;
    }

    // While in overview block, skip metadata lines and blank lines
    if (skipping) {
      if (
        /^\*\*Duration:\*\*/i.test(trimmed) ||
        /^\*\*Main Objective[s]?:\*\*/i.test(trimmed) ||
        /^\*\*Objective:\*\*/i.test(trimmed) ||
        /^\*\*Success Rating:\*\*/i.test(trimmed) ||
        /^- Duration:/i.test(trimmed) ||
        /^- Session Overview/i.test(trimmed) ||
        /^\s*$/.test(line) ||
        /^\s*\d+\.\s/.test(trimmed) // numbered list items under Main Objectives
      ) {
        continue;
      }
      // Hit a non-metadata line, stop skipping
      skipping = false;
    }

    // Also strip standalone Session Rating lines
    if (/^###\s+Session Rating:/i.test(line)) {
      continue;
    }

    result.push(line);
  }

  // Clean up leading/trailing whitespace
  let cleaned = result.join('\n');
  // Remove leading blank lines
  cleaned = cleaned.replace(/^\n+/, '');
  // Remove trailing blank lines
  cleaned = cleaned.replace(/\n+$/, '');
  return cleaned;
}

// ─── Session splitting ───────────────────────────────────────────────────────

/**
 * Split a day block (everything under `## YYYY-MM-DD` until the next `## `)
 * into individual sessions.
 *
 * Patterns handled:
 * 1. Single session — no `---` separator, no "Session N" markers
 * 2. Sessions separated by `---` horizontal rules
 * 3. Sessions with "### Session N" / "### Afternoon Session" headings
 * 4. Sessions with "### Follow-Up Session" / "### Evening Session" headings
 */
function splitDaySessions(dayBlock: string): string[] {
  const lines = dayBlock.split('\n');
  const sessions: string[] = [];
  let current: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nextNonEmpty = findNextNonEmptyLine(lines, i + 1);

    // Check for `---` separator as session boundary
    if (/^---\s*$/.test(line)) {
      // Only treat as session boundary if followed by a session overview heading
      // or another session-like header
      if (nextNonEmpty && isSessionStart(nextNonEmpty)) {
        if (current.length > 0) {
          sessions.push(current.join('\n'));
          current = [];
        }
        continue;
      }
      // Otherwise skip the --- but don't split
      continue;
    }

    // Check for session headers without preceding ---
    if (isSessionHeader(line) && current.length > 0) {
      // Check if there's already meaningful content (not just blank lines)
      const hasContent = current.some(l => l.trim().length > 0);
      if (hasContent) {
        sessions.push(current.join('\n'));
        current = [line];
        continue;
      }
    }

    current.push(line);
  }

  if (current.length > 0 && current.some(l => l.trim().length > 0)) {
    sessions.push(current.join('\n'));
  }

  return sessions;
}

function findNextNonEmptyLine(lines: string[], startIdx: number): string | null {
  for (let i = startIdx; i < lines.length; i++) {
    if (lines[i].trim().length > 0) return lines[i];
  }
  return null;
}

function isSessionStart(line: string): boolean {
  return /^###\s+(Session\s+\d*\s*Overview|Session Overview)/i.test(line) ||
    /^###\s+(Afternoon|Evening|Morning|Follow-Up|Follow Up)\s+Session/i.test(line) ||
    /^###\s+Session\s+\d+\s*[-–]/i.test(line) ||
    /^\*\*Duration:\*\*/i.test(line);
}

function isSessionHeader(line: string): boolean {
  return /^###\s+(Afternoon|Evening|Morning|Follow-Up|Follow Up)\s+Session/i.test(line) ||
    /^###\s+Session\s+\d+\s*[-–]/i.test(line) ||
    /^###\s+Session\s+\d+\s+Overview/i.test(line);
}

// ─── Day block splitting ─────────────────────────────────────────────────────

interface DayBlock {
  date: string;
  content: string;
}

/**
 * Split a monthly file into day blocks (## YYYY-MM-DD headings).
 */
function splitIntoDays(fileContent: string): DayBlock[] {
  const lines = fileContent.split('\n');
  const days: DayBlock[] = [];
  let currentDate: string | null = null;
  let currentLines: string[] = [];

  for (const line of lines) {
    const dateMatch = line.match(/^## (\d{4}-\d{2}-\d{2})\s*$/);
    if (dateMatch) {
      if (currentDate && currentLines.length > 0) {
        days.push({ date: currentDate, content: currentLines.join('\n') });
      }
      currentDate = dateMatch[1];
      currentLines = [];
    } else if (currentDate) {
      currentLines.push(line);
    }
  }

  if (currentDate && currentLines.length > 0) {
    days.push({ date: currentDate, content: currentLines.join('\n') });
  }

  return days;
}

// ─── Session construction ────────────────────────────────────────────────────

function buildSession(date: string, sessionNumber: number, rawContent: string): Session {
  const duration = extractDuration(rawContent);
  const objective = extractObjective(rawContent);
  const rating = extractRating(rawContent);
  const role = extractRole(rawContent);
  const repos = extractRepos(rawContent);
  const shortcut = extractShortcut(rawContent);
  const tags = generateTags(rawContent, objective);
  const title = truncateTitle(objective);
  const body = stripOverviewBlock(rawContent);

  return {
    date,
    sessionNumber,
    duration,
    objective,
    rating,
    role,
    repos,
    tags,
    shortcut,
    title,
    body,
  };
}

// ─── File generation ─────────────────────────────────────────────────────────

function sessionToMarkdown(session: Session): string {
  const frontmatter: string[] = ['---'];
  frontmatter.push(`title: "${session.title.replace(/"/g, '\\"')}"`);
  frontmatter.push(`date: ${session.date}`);
  frontmatter.push(`session: ${session.sessionNumber}`);
  if (session.duration) frontmatter.push(`duration: "${session.duration}"`);
  if (session.rating !== null) frontmatter.push(`rating: ${session.rating}`);
  if (session.objective) frontmatter.push(`objective: "${session.objective.replace(/"/g, '\\"')}"`);
  if (session.repos.length > 0) frontmatter.push(`repos: ${JSON.stringify(session.repos)}`);
  if (session.tags.length > 0) frontmatter.push(`tags: ${JSON.stringify(session.tags)}`);
  if (session.role) frontmatter.push(`role: "${session.role}"`);
  if (session.shortcut) frontmatter.push(`shortcut: "${session.shortcut}"`);
  frontmatter.push('---');

  return frontmatter.join('\n') + '\n\n' + session.body + '\n';
}

function writeSession(session: Session): string {
  const [year, month] = session.date.split('-');
  const dir = join(OUTPUT_DIR, year, month);
  mkdirSync(dir, { recursive: true });

  const filename = `${session.date}-session-${session.sessionNumber}.md`;
  const filepath = join(dir, filename);
  const content = sessionToMarkdown(session);
  writeFileSync(filepath, content, 'utf-8');
  return filepath;
}

// ─── Main ────────────────────────────────────────────────────────────────────

function processMonthFile(filepath: string): Session[] {
  const content = readFileSync(filepath, 'utf-8');
  const days = splitIntoDays(content);
  const sessions: Session[] = [];

  // Track how many times we've seen each date to handle duplicate ## headings
  const dateCounts = new Map<string, number>();

  for (const day of days) {
    const rawSessions = splitDaySessions(day.content);

    // Get the base session number offset for duplicate dates
    const prevCount = dateCounts.get(day.date) || 0;
    let sessionOffset = prevCount;

    for (let i = 0; i < rawSessions.length; i++) {
      const session = buildSession(day.date, sessionOffset + i + 1, rawSessions[i]);
      sessions.push(session);
    }

    dateCounts.set(day.date, prevCount + rawSessions.length);
  }

  return sessions;
}

function findMonthFiles(dir: string): string[] {
  const files: string[] = [];

  if (!existsSync(dir)) return files;

  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      // Recurse into year directories
      files.push(...findMonthFiles(fullPath));
    } else if (entry.isFile() && MONTH_FILE_PATTERN.test(entry.name)) {
      files.push(fullPath);
    }
  }

  return files.sort();
}

function main() {
  console.log('=== Daily Log Migration ===\n');
  console.log(`Source: ${SOURCE_DIR}`);
  console.log(`Output: ${OUTPUT_DIR}\n`);

  const monthFiles = findMonthFiles(SOURCE_DIR);
  if (monthFiles.length === 0) {
    console.error('No monthly log files found!');
    process.exit(1);
  }

  let totalSessions = 0;

  for (const filepath of monthFiles) {
    const filename = basename(filepath);
    const sessions = processMonthFile(filepath);

    console.log(`${filename}: ${sessions.length} sessions`);

    for (const session of sessions) {
      const outPath = writeSession(session);
      totalSessions++;
    }
  }

  console.log(`\nTotal: ${totalSessions} session files written to ${OUTPUT_DIR}`);
}

main();
