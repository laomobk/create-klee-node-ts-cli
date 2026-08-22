#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');

const DEFAULT_NAME = 'my-node-ts-cli';

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const CYAN = '\x1b[36m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';

const log = (msg = '') => console.log(msg);
const info = (msg) => console.log(`${CYAN}${msg}${RESET}`);
const success = (msg) => console.log(`${GREEN}${msg}${RESET}`);
const warn = (msg) => console.log(`${YELLOW}${msg}${RESET}`);
const error = (msg) => console.error(`${RED}${msg}${RESET}`);

function printHelp() {
  log(`${BOLD}create-klee-node-ts-cli${RESET} — scaffold a Node.js + TypeScript CLI project`);
  log('');
  log(`${BOLD}Usage:${RESET}`);
  log('  npx create-klee-node-ts-cli [project-name] [options]');
  log('');
  log(`${BOLD}Options:${RESET}`);
  log('  -y, --yes       Skip prompts (use defaults)');
  log('  -f, --force     Overwrite an existing non-empty directory');
  log('  -i, --install           Install dependencies after scaffolding');
  log('  --pm <pnpm|npm>          Package manager to use (prompts if omitted)');
  log('  -h, --help               Show this help');
  process.exit(0);
}

function parseArgs(argv) {
  const opts = { name: undefined, force: false, yes: false, install: false, pm: undefined };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') printHelp();
    else if (arg === '-f' || arg === '--force') opts.force = true;
    else if (arg === '-y' || arg === '--yes') opts.yes = true;
    else if (arg === '-i' || arg === '--install') opts.install = true;
    else if (arg === '--pm' || arg === '--package-manager') {
      const value = argv[i + 1];
      if (!value || value.startsWith('-')) {
        error(`Missing value for ${arg}`);
        process.exit(1);
      }
      opts.pm = value;
      i++;
    } else if (arg.startsWith('--pm=')) {
      opts.pm = arg.slice('--pm='.length);
    } else if (arg.startsWith('--package-manager=')) {
      opts.pm = arg.slice('--package-manager='.length);
    } else if (arg.startsWith('-')) {
      error(`Unknown option: ${arg}`);
      printHelp();
    } else if (opts.name === undefined) {
      opts.name = arg;
    } else {
      error(`Unexpected extra argument: ${arg}`);
      process.exit(1);
    }
  }
  if (opts.pm && opts.pm !== 'pnpm' && opts.pm !== 'npm') {
    error(`Invalid package manager: ${opts.pm} (expected pnpm or npm)`);
    process.exit(1);
  }
  return opts;
}

/** Validate an npm package name. Returns an error message or null. */
function validateName(name) {
  if (!name) return 'project name is required';
  if (name.length > 214) return 'project name must be 214 characters or fewer';
  if (name !== name.toLowerCase()) return 'project name must be lowercase';
  if (name.startsWith('.') || name.startsWith('_')) return 'project name cannot start with "." or "_"';
  if (/\s/.test(name)) return 'project name cannot contain whitespace';
  if (!/^[a-z0-9-~][a-z0-9-._~]*$/.test(name)) return 'project name contains invalid characters';
  return null;
}

import { readFileSync } from 'node:fs';

// Non-TTY (piped) stdin: read everything up front — sequential readline
// question() calls hang on pipes (Node bug), so we consume lines ourselves.
const pipedLines = process.stdin.isTTY ? [] : readFileSync(0, 'utf8').split(/\r?\n/);
let pipedIndex = 0;

async function ask(question, { defaultValue } = {}) {
  const suffix = defaultValue !== undefined ? ` ${DIM}(${defaultValue})${RESET}` : '';
  if (pipedLines.length > 0) {
    process.stdout.write(`${question}${suffix} `);
    const answer = (pipedIndex < pipedLines.length ? pipedLines[pipedIndex++] : '').trim();
    process.stdout.write(`${answer}\n`);
    return answer === '' && defaultValue !== undefined ? defaultValue : answer;
  }
  const rl = readline.createInterface({ input: stdin, output: stdout });
  const answer = (await rl.question(`${question}${suffix} `)).trim();
  rl.close();
  return answer === '' && defaultValue !== undefined ? defaultValue : answer;
}

function shellQuote(arg) {
  // Only quote when needed; safe for the fixed command args this tool uses.
  if (/^[A-Za-z0-9_\-./:=@^]+$/.test(arg)) return arg;
  if (process.platform === 'win32') return `"${arg.replace(/"/g, '\\"')}"`;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

function run(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    // Pass a single command string with shell to avoid the DEP0190 warning
    // and work with .cmd/.exe shims on Windows.
    const command = [cmd, ...args.map(shellQuote)].join(' ');
    const child = spawn(command, { cwd, stdio: 'inherit', shell: true });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

function hasCommand(cmd) {
  return new Promise((resolve) => {
    const child = spawn(`${cmd} --version`, { stdio: 'ignore', shell: true });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

/** Ensure pnpm is available; install it globally via npm when missing. */
async function ensurePnpm() {
  if (await hasCommand('pnpm')) return true;
  info('pnpm not found. Installing pnpm globally via npm…');
  try {
    await run('npm', ['install', '-g', 'pnpm'], process.cwd());
  } catch (err) {
    error(`Failed to install pnpm: ${err.message}`);
    return false;
  }
  if (!(await hasCommand('pnpm'))) {
    error('pnpm was installed but is not on PATH. Open a new terminal and try again.');
    return false;
  }
  return true;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  log(`${CYAN}create-klee-node-ts-cli${RESET} — scaffold a Node.js + TypeScript CLI project`);
  log('');

  // ---- resolve project name ----
  let projectName = opts.name;
  if (!projectName) {
    if (opts.yes) {
      projectName = DEFAULT_NAME;
    } else {
      projectName = (await ask('Project name', { defaultValue: DEFAULT_NAME })).trim();
    }
  }

  let invalid = validateName(projectName);
  while (invalid && !opts.yes) {
    warn(`Invalid project name: ${invalid}`);
    projectName = (await ask('Project name', { defaultValue: DEFAULT_NAME })).trim();
    invalid = validateName(projectName);
  }
  if (invalid) {
    error(`Invalid project name: ${invalid}`);
    process.exit(1);
  }

  // "." scaffolds into the current directory
  const inPlace = projectName === '.' || projectName === './';
  const targetDir = inPlace
    ? path.resolve(process.cwd())
    : path.resolve(process.cwd(), projectName);
  if (inPlace) projectName = path.basename(targetDir);

  // ---- handle existing directory ----
  if (existsSync(targetDir)) {
    let entries = [];
    try {
      entries = await readdir(targetDir);
    } catch {
      /* ignore */
    }
    if (entries.length > 0 && !opts.force) {
      const overwrite = opts.yes
        ? false
        : (await ask(`Directory "${projectName}" already exists and is not empty. Remove and recreate? (y/N)`, { defaultValue: 'N' })).toLowerCase() === 'y';
      if (!overwrite) {
        warn('Aborted.');
        process.exit(1);
      }
      await rm(targetDir, { recursive: true, force: true });
    }
  }

  // ---- scaffold ----
  await mkdir(targetDir, { recursive: true });
  await mkdir(path.join(targetDir, 'src'), { recursive: true });

  await cp(path.join(TEMPLATES_DIR, 'tsconfig.json'), path.join(targetDir, 'tsconfig.json'));
  await cp(path.join(TEMPLATES_DIR, '.gitignore'), path.join(targetDir, '.gitignore'));
  await cp(path.join(TEMPLATES_DIR, 'pnpm-workspace.yaml'), path.join(targetDir, 'pnpm-workspace.yaml'));
  await cp(path.join(TEMPLATES_DIR, 'src', 'index.ts'), path.join(targetDir, 'src', 'index.ts'));

  const pkgTemplate = await readFile(path.join(TEMPLATES_DIR, 'package.json'), 'utf8');
  await writeFile(path.join(targetDir, 'package.json'), pkgTemplate.replaceAll('{{name}}', projectName));

  success(`✓ Created project "${projectName}" at ${targetDir}`);

  // ---- optional install ----
  let doInstall = opts.install;
  let pm = opts.pm; // 'pnpm' | 'npm' | undefined
  if (!opts.install && !opts.yes) {
    doInstall = (await ask('Install dependencies? (y/N)', { defaultValue: 'N' })).toLowerCase() === 'y';
  }
  if (doInstall && !pm) {
    if (opts.yes) {
      pm = 'pnpm';
    } else {
      const usePnpm = (await ask('Use pnpm? (y/N)', { defaultValue: 'N' })).toLowerCase() === 'y';
      pm = usePnpm ? 'pnpm' : 'npm';
    }
  }
  if (doInstall) {
    let ready = true;
    if (pm === 'pnpm') {
      ready = await ensurePnpm();
      if (!ready) warn('pnpm is unavailable; falling back to npm.');
    }
    const cmd = pm === 'pnpm' && ready ? 'pnpm' : 'npm';
    info(`Installing dependencies with ${cmd}…`);
    try {
      await run(cmd, ['install'], targetDir);
    } catch (err) {
      warn(`Dependency install failed: ${err.message}`);
      warn(`You can install manually later: cd <project> && ${cmd} install`);
    }
  }

  // ---- next steps ----
  const pmCmd = doInstall ? (pm === 'npm' ? 'npm' : 'pnpm') : (opts.pm || 'pnpm');
  log('');
  success('Done! Next steps:');
  log(`  ${CYAN}cd ${inPlace ? '.' : projectName}${RESET}`);
  if (!doInstall) {
    log(`  ${CYAN}pnpm install${RESET}  (or npm install)`);
  }
  log(`  ${CYAN}${pmCmd === 'npm' ? 'npm run dev' : 'pnpm run dev'}${RESET}   # run src/index.ts with tsx`);
  log(`  ${CYAN}${pmCmd === 'npm' ? 'npx tsc' : 'pnpm tsc'}${RESET}       # compile to ./dist`);
  log('');
  log(`${DIM}Tip: use --yes to skip prompts, --install to install deps, --pm npm|pnpm to pick the package manager.${RESET}`);
}

main().catch((err) => {
  error(`Failed: ${err.message}`);
  process.exit(1);
});
