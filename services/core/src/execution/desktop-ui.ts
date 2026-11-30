import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { chromium, type Browser, type Page } from 'playwright-core';

import type {
  AgentExecutionOutput,
  AgentExecutor,
} from './runtime.js';

const execFileAsync = promisify(execFile);

export type DesktopUiProfileName = 'workbuddy' | 'doubao';

export interface DesktopUiProfile {
  name: DesktopUiProfileName;
  executablePath: string;
  cdpPort: number;
  pagePattern: RegExp;
  inputSelector: string;
  submit:
    | { kind: 'button'; selector: string }
    | { kind: 'enter' };
  agentSelector?: string;
  responseSelector: string;
}

export interface DesktopUiPage {
  title: string;
  url: string;
}

const profiles: Record<DesktopUiProfileName, DesktopUiProfile> = {
  workbuddy: {
    name: 'workbuddy',
    executablePath: 'D:\\WorkBuddy\\WorkBuddyAI\\WorkBuddyAI.exe',
    cdpPort: 9231,
    pagePattern: /app\.asar[\\/]renderer[\\/]index\.html/iu,
    inputSelector: '[role="textbox"]',
    submit: {
      kind: 'button',
      selector: 'button[aria-label="发送"]',
    },
    agentSelector: '.cr-agent',
    responseSelector: '.cr-markdown',
  },
  doubao: {
    name: 'doubao',
    executablePath: 'D:\\豆包\\Doubao\\Doubao.exe',
    cdpPort: 9232,
    pagePattern: /doubao-chat[\\/]chat/iu,
    inputSelector: '.tiptap.ProseMirror',
    submit: { kind: 'enter' },
    agentSelector: '[data-testid="receive_message"]',
    responseSelector: '[data-testid="receive_message"] .md-box-root',
  },
};

export function getDesktopUiProfile(
  name: DesktopUiProfileName,
): DesktopUiProfile {
  return profiles[name];
}

export function matchDesktopUiPage(
  name: DesktopUiProfileName,
  pages: ReadonlyArray<DesktopUiPage>,
): DesktopUiPage {
  const profile = getDesktopUiProfile(name);
  const page = pages.find((candidate) =>
    profile.pagePattern.test(candidate.url),
  );
  if (!page) {
    throw new Error(
      `${name} expected page was not found in the CDP target list`,
    );
  }
  return page;
}

async function readTargets(port: number): Promise<DesktopUiPage[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json`, {
    signal: AbortSignal.timeout(1_000),
  });
  if (!response.ok) {
    throw new Error(`CDP target probe returned ${response.status}`);
  }
  const values = (await response.json()) as Array<{
    title?: unknown;
    url?: unknown;
    type?: unknown;
  }>;
  return values
    .filter(
      (value) =>
        value.type === 'page' &&
        typeof value.title === 'string' &&
        typeof value.url === 'string',
    )
    .map((value) => ({
      title: value.title as string,
      url: value.url as string,
    }));
}

async function processIsRunning(executablePath: string): Promise<boolean> {
  const name = path.basename(executablePath);
  try {
    const { stdout } = await execFileAsync(
      path.join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32',
        'tasklist.exe',
      ),
      ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'],
      {
        timeout: 3_000,
        windowsHide: true,
        maxBuffer: 64 * 1024,
      },
    );
    return stdout.toLowerCase().includes(name.toLowerCase());
  } catch {
    return false;
  }
}

async function waitForTargets(
  profile: DesktopUiProfile,
  timeoutMs: number,
): Promise<DesktopUiPage[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await readTargets(profile.cdpPort);
      matchDesktopUiPage(profile.name, targets);
      return targets;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  throw new Error(
    `${profile.name} CDP page did not become available on loopback port ${profile.cdpPort}`,
  );
}

async function ensureApplication(profile: DesktopUiProfile): Promise<void> {
  try {
    await waitForTargets(profile, 800);
    return;
  } catch {
    if (await processIsRunning(profile.executablePath)) {
      throw new Error(
        `${profile.name} is already running without its loopback automation port; close that instance before retrying`,
      );
    }
  }

  const { spawn } = await import('node:child_process');
  const child = spawn(
    profile.executablePath,
    [
      '--force-renderer-accessibility',
      `--remote-debugging-port=${profile.cdpPort}`,
    ],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    },
  );
  child.unref();
  await waitForTargets(profile, 20_000);
}

async function stableResponse(
  page: Page,
  selector: string,
  baselineCount: number,
  timeoutMs: number,
): Promise<string> {
  const locator = page.locator(selector);
  const deadline = Date.now() + timeoutMs;
  let previous = '';
  let stableSamples = 0;
  while (Date.now() < deadline) {
    const count = await locator.count();
    if (count > baselineCount) {
      const text = (await locator.nth(count - 1).innerText()).trim();
      if (text.length > 0 && text === previous) {
        stableSamples += 1;
        if (stableSamples >= 3) {
          return text;
        }
      } else {
        previous = text;
        stableSamples = 0;
      }
    }
    await page.waitForTimeout(350);
  }
  throw new Error(
    `${getProfileNameFromSelector(selector)} response did not stabilize before timeout`,
  );
}

function getProfileNameFromSelector(selector: string): string {
  return selector === '.cr-markdown' ? 'workbuddy' : 'doubao';
}

export interface DesktopUiExecutorOptions {
  profile: DesktopUiProfileName;
  timeoutMs?: number;
}

export function createDesktopUiExecutor(
  options: DesktopUiExecutorOptions,
): AgentExecutor {
  const profile = getDesktopUiProfile(options.profile);
  return {
    agentId:
      options.profile === 'workbuddy'
        ? 'agent.workbuddy-desktop'
        : 'agent.doubao-desktop',
    adapterId: `desktop-cdp-${options.profile}`,
    requiredPermissions: ['desktop.interact'],
    async execute(request): Promise<AgentExecutionOutput> {
      await ensureApplication(profile);
      request.onActivity?.({
        phase: 'started',
        detail: `${profile.name}: application ready`,
      });
      const targets = await readTargets(profile.cdpPort);
      matchDesktopUiPage(profile.name, targets);
      let browser: Browser | null = null;
      try {
        browser = await chromium.connectOverCDP(
          `http://127.0.0.1:${profile.cdpPort}`,
        );
        const page = browser
          .contexts()
          .flatMap((context) => context.pages())
          .find((candidate) => profile.pagePattern.test(candidate.url()));
        if (!page) {
          throw new Error(`${profile.name} target page disconnected`);
        }

        const responses = page.locator(profile.responseSelector);
        const baselineCount = await responses.count();
        const input = page.locator(profile.inputSelector).last();
        await input.click();
        await page.keyboard.press('Control+A');
        await page.keyboard.press('Backspace');
        await page.keyboard.insertText(request.instruction);
        request.onActivity?.({
          phase: 'input',
          detail: `${profile.name}: task text entered`,
        });

        if (profile.submit.kind === 'button') {
          await page.locator(profile.submit.selector).click();
        } else {
          await page.keyboard.press('Enter');
        }
        request.onActivity?.({
          phase: 'sent',
          detail: `${profile.name}: task submitted`,
        });
        request.onActivity?.({
          phase: 'waiting',
          detail: `${profile.name}: waiting for response`,
        });

        const summary = await stableResponse(
          page,
          profile.responseSelector,
          baselineCount,
          options.timeoutMs ?? 120_000,
        );
        request.onActivity?.({
          phase: 'completed',
          detail: `${profile.name}: response received`,
        });
        return {
          summary,
          artifacts: [],
          testResults: [
            `desktop-cdp-${profile.name}: response stabilized from local desktop UI`,
          ],
          usage: {
            trust: 'unavailable',
            inputTokens: null,
            outputTokens: null,
            costUsd: null,
            durationMs: 0,
          },
        };
      } finally {
        await browser?.close();
      }
    },
  };
}
