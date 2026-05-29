#!/usr/bin/env node
/**
 * agentprep — make any repository "agent-ready".
 *
 * Scans a project, infers its real stack and conventions, and writes:
 *   - AGENTS.md            (cross-tool project context: Codex, Cursor, Copilot…)
 *   - CLAUDE.md            (pointer for Claude Code)
 *   - skills/<name>/SKILL.md  (portable Agent Skills, open SKILL.md format)
 *
 * Zero dependencies. ESM. `npx agentprep`
 * @license MIT
 */
import fs from "node:fs";
import path from "node:path";

/* ── tiny helpers ───────────────────────────────────────────────────────── */
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const root = path.resolve(args.find((a) => !a.startsWith("-")) || ".");
const DRY = flag("--print") || flag("--dry");
const c = {
  d: (s) => `\x1b[2m${s}\x1b[0m`,
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  b: (s) => `\x1b[1m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  cy: (s) => `\x1b[36m${s}\x1b[0m`,
};

const exists = (p) => fs.existsSync(path.join(root, p));
const readJSON = (p) => {
  try { return JSON.parse(fs.readFileSync(path.join(root, p), "utf8")); }
  catch { return null; }
};
const readText = (p) => {
  try { return fs.readFileSync(path.join(root, p), "utf8"); }
  catch { return ""; }
};

/* ── detection ──────────────────────────────────────────────────────────── */
function detect() {
  const pkg = readJSON("package.json") || {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const has = (d) => Object.prototype.hasOwnProperty.call(deps, d);
  const scripts = pkg.scripts || {};

  // package manager / runtime
  let pm = null, runtime = null;
  if (exists("package.json")) {
    runtime = "node";
    if (exists("pnpm-lock.yaml")) pm = "pnpm";
    else if (exists("yarn.lock")) pm = "yarn";
    else if (exists("bun.lockb")) pm = "bun";
    else pm = "npm";
  }
  const py = exists("pyproject.toml") || exists("requirements.txt") || exists("Pipfile");
  if (py) {
    runtime = runtime || "python";
    const pyproject = readText("pyproject.toml");
    if (/\[tool\.poetry\]/.test(pyproject)) pm = pm || "poetry";
    else if (exists("Pipfile")) pm = pm || "pipenv";
    else pm = pm || "pip";
  }
  if (exists("Cargo.toml")) runtime = runtime || "rust";
  if (exists("go.mod")) runtime = runtime || "go";
  if (exists("Gemfile")) runtime = runtime || "ruby";

  // languages by file count
  const exts = {};
  const skip = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage", "vendor", "target", ".venv", "__pycache__"]);
  (function walk(dir, depth) {
    if (depth > 4) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".") && e.name !== ".github") continue;
      if (skip.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else {
        const ext = path.extname(e.name).toLowerCase();
        if (ext) exts[ext] = (exts[ext] || 0) + 1;
      }
    }
  })(root, 0);
  const langMap = { ".ts": "TypeScript", ".tsx": "TypeScript", ".js": "JavaScript", ".jsx": "JavaScript", ".py": "Python", ".rs": "Rust", ".go": "Go", ".rb": "Ruby", ".php": "PHP", ".java": "Java", ".vue": "Vue", ".svelte": "Svelte" };
  const langCount = {};
  for (const [ext, n] of Object.entries(exts)) {
    const l = langMap[ext];
    if (l) langCount[l] = (langCount[l] || 0) + n;
  }
  const languages = Object.entries(langCount).sort((a, b) => b[1] - a[1]).map(([l]) => l);
  const typescript = has("typescript") || exists("tsconfig.json");

  // frameworks
  const frameworks = [];
  const fw = (cond, name) => { if (cond) frameworks.push(name); };
  fw(has("next"), "Next.js");
  fw(has("react") && !has("next"), "React");
  fw(has("nuxt") || has("nuxt3"), "Nuxt");
  fw(has("vue") && !has("nuxt") && !has("nuxt3"), "Vue");
  fw(has("@sveltejs/kit"), "SvelteKit");
  fw(has("svelte") && !has("@sveltejs/kit"), "Svelte");
  fw(has("@angular/core"), "Angular");
  fw(has("astro"), "Astro");
  fw(has("express"), "Express");
  fw(has("fastify"), "Fastify");
  fw(has("@nestjs/core"), "NestJS");
  fw(has("koa"), "Koa");
  fw(has("@remix-run/react") || has("@remix-run/node"), "Remix");
  const pyDeps = (readText("requirements.txt") + " " + readText("pyproject.toml")).toLowerCase();
  fw(/(^|\s|=|")django/.test(pyDeps), "Django");
  fw(/(^|\s|=|")flask/.test(pyDeps), "Flask");
  fw(/(^|\s|=|")fastapi/.test(pyDeps), "FastAPI");

  // tooling
  const testRunner =
    has("vitest") ? "Vitest" :
    has("jest") ? "Jest" :
    has("mocha") ? "Mocha" :
    has("@playwright/test") ? "Playwright" :
    /pytest/.test(pyDeps) ? "pytest" : null;
  const linter = has("eslint") ? "ESLint" : has("@biomejs/biome") ? "Biome" : /ruff/.test(pyDeps) ? "Ruff" : null;
  const formatter = has("prettier") ? "Prettier" : has("@biomejs/biome") ? "Biome" : /black/.test(pyDeps) ? "Black" : null;

  // commands
  const run = (s) => {
    if (!s) return null;
    if (runtime === "node") return `${pm} run ${s}`;
    return s;
  };
  const install =
    pm === "pnpm" ? "pnpm install" :
    pm === "yarn" ? "yarn" :
    pm === "bun" ? "bun install" :
    pm === "npm" ? "npm install" :
    pm === "poetry" ? "poetry install" :
    pm === "pipenv" ? "pipenv install" :
    pm === "pip" ? "pip install -r requirements.txt" :
    runtime === "rust" ? "cargo build" :
    runtime === "go" ? "go mod download" : null;
  const commands = {
    install,
    dev: scripts.dev ? run("dev") : scripts.start ? run("start") : null,
    build: scripts.build ? run("build") : runtime === "rust" ? "cargo build --release" : null,
    test: scripts.test ? run("test") : testRunner === "pytest" ? "pytest" : runtime === "rust" ? "cargo test" : runtime === "go" ? "go test ./..." : null,
    lint: scripts.lint ? run("lint") : linter === "Ruff" ? "ruff check ." : null,
    format: scripts.format ? run("format") : formatter === "Black" ? "black ." : null,
    typecheck: scripts.typecheck ? run("typecheck") : (typescript && scripts["type-check"]) ? run("type-check") : null,
  };

  // structure
  const knownDirs = {
    src: "source code", app: "application code / routes", pages: "routes (file-based)",
    components: "UI components", lib: "shared utilities", utils: "helper functions",
    api: "API routes / handlers", server: "server code", hooks: "React hooks",
    styles: "styling", public: "static assets", assets: "static assets",
    tests: "tests", __tests__: "tests", test: "tests", e2e: "end-to-end tests",
    packages: "monorepo packages", apps: "monorepo apps", scripts: "build/dev scripts",
    docs: "documentation", config: "configuration", types: "type definitions",
  };
  let topDirs = [];
  try {
    topDirs = fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !skip.has(e.name))
      .map((e) => e.name).sort();
  } catch {}
  const monorepo = exists("pnpm-workspace.yaml") || exists("turbo.json") || exists("nx.json") ||
    (Array.isArray(pkg.workspaces) || (pkg.workspaces && pkg.workspaces.packages)) ||
    topDirs.includes("packages") || topDirs.includes("apps");
  const hasTests = topDirs.some((d) => ["tests", "test", "__tests__", "e2e"].includes(d)) ||
    Object.values(exts).length && (exts[".test.ts"] || /test/.test(JSON.stringify(scripts)));

  // name & description (fall back across manifests)
  const m = (txt, re) => { const x = txt.match(re); return x ? x[1].trim() : null; };
  const pyTxt = readText("pyproject.toml");
  const cargoTxt = readText("Cargo.toml");
  const name = pkg.name
    || m(pyTxt, /name\s*=\s*["']([^"']+)["']/)
    || m(cargoTxt, /name\s*=\s*["']([^"']+)["']/)
    || path.basename(root);
  const description = pkg.description
    || m(pyTxt, /description\s*=\s*["']([^"']+)["']/)
    || m(cargoTxt, /description\s*=\s*["']([^"']+)["']/)
    || "";

  return {
    name,
    description,
    runtime, pm, languages, typescript, frameworks,
    testRunner, linter, formatter, commands, topDirs, knownDirs, monorepo, hasTests,
  };
}

/* ── generators ─────────────────────────────────────────────────────────── */
function genAgentsMd(d) {
  const cmd = (label, v) => (v ? `- **${label}:** \`${v}\`\n` : "");
  const stack = [
    d.frameworks.join(" + ") || null,
    d.languages.join(" / ") || null,
    d.runtime ? `${d.runtime}${d.pm ? ` (${d.pm})` : ""}` : null,
  ].filter(Boolean).join(" · ");

  const dirs = d.topDirs
    .filter((x) => d.knownDirs[x])
    .map((x) => `- \`${x}/\` — ${d.knownDirs[x]}`)
    .join("\n") || "- _(no conventional folders detected — describe yours here)_";

  const conventions = [
    d.typescript ? "Written in TypeScript — prefer typed code; avoid `any`." : null,
    d.formatter ? `Code is formatted with ${d.formatter} — match existing style, don't reformat unrelated lines.` : null,
    d.linter ? `Linted with ${d.linter} — keep changes lint-clean.` : null,
    d.testRunner ? `Tests use ${d.testRunner} — add/adjust tests for behavioural changes.` : null,
    d.monorepo ? "This is a monorepo — keep packages decoupled; respect workspace boundaries." : null,
  ].filter(Boolean).map((l) => `- ${l}`).join("\n") || "- _(add your conventions here)_";

  return `# AGENTS.md

> Context for AI coding agents working in **${d.name}**.
> Generated by [agentprep](https://github.com/elonmust26/agentprep) — review and edit freely.

## Project
${d.description ? d.description + "\n\n" : ""}**Stack:** ${stack || "_describe your stack_"}

## Setup & commands
${cmd("Install", d.commands.install)}${cmd("Dev", d.commands.dev)}${cmd("Build", d.commands.build)}${cmd("Test", d.commands.test)}${cmd("Lint", d.commands.lint)}${cmd("Format", d.commands.format)}${cmd("Typecheck", d.commands.typecheck)}
## Project structure
${dirs}

## Conventions
${conventions}

## Working agreements
- Make the smallest change that solves the task; don't refactor unrelated code.
- Match the patterns already in the file you're editing.
- After changes, run the test and lint commands above before declaring done.
- Don't add dependencies without a clear reason.
`;
}

function skill(name, description, body) {
  return {
    dir: name,
    content: `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`,
  };
}

function genSkills(d) {
  const skills = [];

  // 1) build/test/verify loop
  const verifyLines = [
    d.commands.install && `- Install deps: \`${d.commands.install}\``,
    d.commands.dev && `- Run locally: \`${d.commands.dev}\``,
    d.commands.test && `- Run tests: \`${d.commands.test}\``,
    d.commands.lint && `- Lint: \`${d.commands.lint}\``,
    d.commands.typecheck && `- Typecheck: \`${d.commands.typecheck}\``,
    d.commands.build && `- Build: \`${d.commands.build}\``,
  ].filter(Boolean).join("\n");
  skills.push(skill(
    "verify-changes",
    `How to run, test, and verify changes in ${d.name}. Use after editing code, before reporting a task as done.`,
    `# Verify changes\n\nBefore declaring any task complete, verify it the way this project does:\n\n${verifyLines}\n\nIf a command fails, fix the cause rather than skipping the step. Never claim work is done without running the test and lint commands above.`,
  ));

  // 2) conventions
  const convBody = [
    `# Coding conventions for ${d.name}`,
    "",
    `**Stack:** ${[d.frameworks.join(" + "), d.languages.join(" / ")].filter(Boolean).join(" · ") || "see AGENTS.md"}`,
    "",
    "When writing or editing code here:",
    "",
    d.typescript ? "- Use TypeScript. Type everything; avoid `any` and non-null assertions unless unavoidable." : null,
    d.formatter ? `- Formatting is handled by ${d.formatter}. Match it; don't hand-reformat or touch unrelated lines.` : null,
    d.linter ? `- Keep code ${d.linter}-clean.` : null,
    d.frameworks.includes("Next.js") ? "- Respect the Next.js app/pages routing convention already in use; co-locate components sensibly." : null,
    d.frameworks.includes("React") || d.frameworks.includes("Next.js") ? "- Follow the existing component style (function components, hooks). Reuse existing components before creating new ones." : null,
    "- Mirror naming, file layout, and import style from neighbouring files.",
    "- Prefer the smallest diff that solves the problem.",
  ].filter((x) => x !== null).join("\n");
  skills.push(skill(
    "project-conventions",
    `Coding standards, structure, and patterns for ${d.name}. Use when writing or modifying any code in this repo.`,
    convBody,
  ));

  // 3) tests (only if a runner is detected)
  if (d.testRunner) {
    skills.push(skill(
      "write-tests",
      `How tests are written and run in ${d.name} (${d.testRunner}). Use when adding or changing tests.`,
      `# Writing tests\n\nThis project uses **${d.testRunner}**.\n\n- Put tests next to the code or in the existing tests location — match what's already there.\n- Cover the new behaviour and at least one edge case.\n- Run them with \`${d.commands.test || d.testRunner.toLowerCase()}\` and make sure they pass before finishing.\n- Don't weaken or delete existing assertions to make a change pass.`,
    ));
  }

  return skills;
}

/* ── output ─────────────────────────────────────────────────────────────── */
function banner() {
  console.log(`\n  ${c.b("agentprep")} ${c.d("· make this repo agent-ready")}\n  ${c.d(root)}\n`);
}
function row(label, val) {
  console.log(`  ${c.d(label.padEnd(13))} ${val}`);
}

function main() {
  banner();
  if (!exists("package.json") && !exists("pyproject.toml") && !exists("requirements.txt") && !exists("Cargo.toml") && !exists("go.mod")) {
    console.log(`  ${c.y("!")} No project manifest found here. Run agentprep from your project root.\n`);
    process.exit(1);
  }

  const d = detect();

  row("project", c.b(d.name));
  row("stack", [d.frameworks.join(" + "), d.languages.join(" / "), d.runtime && `${d.runtime}/${d.pm}`].filter(Boolean).join("  ") || c.d("—"));
  row("tooling", [d.testRunner, d.linter, d.formatter].filter(Boolean).join(", ") || c.d("none detected"));
  if (d.monorepo) row("layout", "monorepo");
  console.log();

  const agents = genAgentsMd(d);
  const skills = genSkills(d);

  if (DRY) {
    console.log(c.cy("── AGENTS.md ──────────────────────────────────────────────"));
    console.log(agents);
    for (const s of skills) {
      console.log(c.cy(`── skills/${s.dir}/SKILL.md ──`));
      console.log(s.content);
    }
    console.log(c.d("  (--print: nothing written)\n"));
    return;
  }

  const written = [];
  const writeFile = (rel, content) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    written.push(rel);
  };

  writeFile("AGENTS.md", agents);
  writeFile("CLAUDE.md", `# ${d.name}\n\nSee [AGENTS.md](./AGENTS.md) for project context, commands, and conventions.\n\nReusable skills live in \`skills/\`.\n`);
  for (const s of skills) writeFile(`skills/${s.dir}/SKILL.md`, s.content);

  console.log(`  ${c.g("✓ written:")}`);
  for (const w of written) console.log(`     ${c.g("+")} ${w}`);

  console.log(`\n  ${c.b("Next:")}`);
  console.log(`  ${c.d("1.")} Skim ${c.cy("AGENTS.md")} and the skills — fill in anything only you know.`);
  console.log(`  ${c.d("2.")} Skills are portable. Tools look in their own folders, so symlink or copy:`);
  console.log(`        ${c.d("Claude Code →")} ln -s ../../skills .claude/skills`);
  console.log(`        ${c.d("Codex/others →")} ln -s ../skills .agents/skills`);
  console.log(`  ${c.d("3.")} Commit them. Your AI agents now follow ${c.b("your")} conventions.\n`);
}

main();
