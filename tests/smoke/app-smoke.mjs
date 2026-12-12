// Launches the built application with an isolated profile, drives it through the Chrome DevTools
// protocol, visits every section and fails on any renderer error.
//   npm run build; node tests/smoke/app-smoke.mjs <outputDir>
// With GAMEGEM_SMOKE_UNREAL=1 it also opens a real Unreal Editor from the interface, packages the
// game with the buttons and runs the launch check (several minutes; an editor window appears).
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
const output = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), 'gamegem-smoke'));
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'gamegem-smoke-'));
const projects = path.join(profile, 'projects');
await fs.mkdir(output, { recursive: true });
// A private port, so a studio the owner has open is not disturbed.
const externalPort = 49000 + Math.floor(Math.random() * 900);
const withUnreal = process.env.GAMEGEM_SMOKE_UNREAL === '1';
await fs.writeFile(
  path.join(profile, 'settings.json'),
  JSON.stringify({
    projectsDir: projects,
    external: { enabled: false, port: externalPort },
    // In this throwaway profile only: stands in for the owner pressing "I understand" in the dialog,
    // which is native and would otherwise stop the test when a run is started.
    unreal: { noticeAccepted: true },
  }),
);

const port = 9300 + Math.floor(Math.random() * 500);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const app = spawn(electron, [root, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let mainLog = '';
app.stdout.on('data', (d) => (mainLog += d));
app.stderr.on('data', (d) => (mainLog += d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
const errors = [];
const check = (condition, what) => {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${what}`);
  if (!condition) failures.push(what);
};

let socket;
try {
  let page;
  for (let i = 0; i < 100 && !page; i += 1) {
    await sleep(200);
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = targets.find((t) => t.type === 'page' && t.url.startsWith('gg-app://'));
    } catch {
      // Not listening yet.
    }
  }
  if (!page) throw new Error(`The window did not appear.\n${mainLog}`);

  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let sequence = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    } else if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push(message.params.args.map((a) => a.value ?? a.description).join(' '));
    } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      errors.push(`${message.params.entry.text} ${message.params.entry.url ?? ''}`);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++sequence;
      waiting.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description);
    return reply.result.result.value;
  };
  const until = async (expression, what, timeout = 30000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await evaluate(expression)) return check(true, what);
      await sleep(250);
    }
    check(false, what);
  };
  const shot = async (name) => {
    await sleep(350);
    const reply = await send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(path.join(output, `${name}.png`), Buffer.from(reply.result.data, 'base64'));
  };
  const click = (text, scope = 'button') =>
    evaluate(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(scope)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (!b) return false; b.click(); return true; })()`);
  const bodyHas = (text) => `document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`;

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  const nav = (text) => click(text, '.side-item');
  const home = () => click('New creation', '.new-chat');
  const tab = (text) => click(text, '.tab');
  const typeInto = (selector, text) =>
    evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(box.constructor.prototype, 'value').set.call(box, ${JSON.stringify(text)}); box.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  /** Picks a value in a <select> the way a person does, so React's handler runs. */
  const chooseIn = (selector, value) =>
    evaluate(`(() => { const s = document.querySelector(${JSON.stringify(selector)}); if (!s) return false; Object.getOwnPropertyDescriptor(s.constructor.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const savedSettings = () => evaluate(`window.studio.invoke('settings:get').then(r => r.value)`);
  const open = async (name, tabName) => {
    await nav(name);
    await until(`document.querySelector('.proj-title strong')?.textContent === ${JSON.stringify(name)}`, `${name} opens`);
    if (tabName) await tab(tabName);
  };

  await until(bodyHas('New project'), 'home renders');
  check(await evaluate(`typeof require === 'undefined' && typeof process === 'undefined'`), 'renderer has no Node access');
  await until(`!document.querySelector('.status-row')?.textContent.includes('Ready') === false || document.querySelector('.status-row') !== null`, 'status chips appear');
  await shot('1-home');
  check(await evaluate(`document.querySelectorAll('.mode').length === 4`), 'home offers 3D game, 2D game, 3D model and 2D art');

  const valid = { name: 'x', prompt: 'long enough prompt', kind: 'game3d', length: 'standard', quality: 'high' };
  const refused = await evaluate(`window.studio.invoke('projects:create', { ...${JSON.stringify(valid)}, attachments: ['C:\\\\Windows\\\\win.ini'] })`);
  check(refused.ok === false, 'attachments not chosen in a dialog are refused');
  const badKind = await evaluate(`window.studio.invoke('projects:create', { ...${JSON.stringify(valid)}, kind: 'nonsense', attachments: [] })`);
  check(badKind.ok === false, 'an unknown project kind is rejected');
  const hijack = await evaluate(`window.studio.invoke('settings:get').then(r => { const s = r.value; s.blender.executable = 'C:\\\\Windows\\\\System32\\\\cmd.exe'; return window.studio.invoke('settings:save', s); })`);
  check(hijack.ok === false, 'the interface cannot set an executable path by itself');
  const invalid = await evaluate(`window.studio.invoke('projects:get', '../../etc')`);
  check(invalid.ok === false, 'invalid identifiers are rejected');
  const badDownload = await evaluate(`window.studio.invoke('assets:download', 'nope', 'nope', 'glb')`);
  check(badDownload.ok === false, 'downloading an unknown asset fails cleanly');
  const badTemplate = await evaluate(`window.studio.invoke('models:generate', 'nope', { template: '../x', params: {}, seed: 1, quality: 'high', name: 'x' })`);
  check(badTemplate.ok === false, 'a recipe name that is not a plain word is rejected');

  // Choosing the agent and its model must work through the real bridge, not only in the mock:
  // a channel missing from the preload's list fails here and nowhere else. Every agent must be
  // offered straight away, without waiting for the search of this computer for installed programs.
  const agentOptions = await evaluate(`[...document.querySelectorAll('select[aria-label="Agent"] option')].map(o => o.value)`);
  check(
    ['claude', 'codex', 'hermes', 'custom'].every((id) => agentOptions.includes(id)),
    `every agent is offered at once (${agentOptions})`,
  );
  check(await chooseIn('select[aria-label="Agent"]', 'codex'), 'the agent dropdown can be used');
  await until(`window.studio.invoke('settings:get').then(r => r.value.activeAgent === 'codex')`, 'choosing an agent is saved');
  check(await chooseIn('select[aria-label="Model"]', 'gpt-5-codex'), 'the model dropdown can be used');
  await until(
    `window.studio.invoke('settings:get').then(r => r.value.agents.codex.model === 'gpt-5-codex')`,
    'choosing a model is saved against that agent',
  );
  check(await chooseIn('select[aria-label="Agent"]', 'claude'), 'Claude Code can be chosen');
  await until(`window.studio.invoke('settings:get').then(r => r.value.activeAgent === 'claude')`, 'Claude Code is saved as the agent');
  await until(`document.querySelector('.agent-state')?.textContent.includes('Claude Code')`, 'the sidebar agrees with the chosen agent');
  const afterPick = await savedSettings();
  check(afterPick.agents.codex.model === 'gpt-5-codex' && afterPick.agents.claude.model === '', 'each agent keeps its own model');
  const claudeModels = await evaluate(`[...document.querySelectorAll('select[aria-label="Model"] option')].map(o => o.value)`);
  check(claudeModels.includes('opus') && claudeModels.includes('claude-opus-5-5'), `Claude Code's models are offered (${claudeModels.length} options)`);

  // Make a 3D game from the home screen, without starting an agent (that would use the owner's plan).
  await click('3D game', '.mode');
  await typeInto('.compose textarea', 'A small third-person island game: collect three lanterns and light the beacon.');
  await click('Short', '.seg button');
  await shot('2-home-filled');
  await click('Create without an agent');
  await until(`document.querySelector('.proj-title strong')?.textContent === 'A small third-person island game collect'`, 'a project is created and opened, named from its description');
  await until(`document.querySelector('.proj-title span')?.textContent.includes('3D game') && document.querySelector('.proj-title span')?.textContent.includes('short')`, 'the header states the type and length');
  const tabs = await evaluate(`[...document.querySelectorAll('.tab')].map(t => t.textContent.replace(/\\d+$/, '').trim())`);
  check(JSON.stringify(tabs) === JSON.stringify(['Chat', 'Models', 'Play', 'Plan and files']), `a 3D game has the right tabs (${tabs})`);
  await until(bodyHas('Open Unreal and connect'), 'the plan tab offers to open Unreal');
  const projects = await evaluate(`window.studio.invoke('overview:get').then(r => r.value.projects)`);
  const game = projects.find((p) => p.kind === 'game3d');
  check(game?.length === 'short' && game?.quality === 'high', 'the chosen length and quality are stored');
  const editor = await evaluate(`window.studio.invoke('unreal:status', '${game.id}')`);
  check(editor.ok && editor.value.editor.state === 'stopped', 'Unreal status is reported');
  const forged = await evaluate(`window.studio.invoke('settings:get').then(r => window.studio.invoke('settings:save', { ...r.value, unreal: { ...r.value.unreal, noticeAccepted: false } }))`);
  check(forged.ok && forged.value.unreal.noticeAccepted === true, 'the interface cannot change whether Epic’s notice was accepted');
  await shot('3-plan');
  await tab('Chat');
  await until(bodyHas('Nothing has been built yet'), 'the chat of a new project invites the agent to start');
  check(await evaluate(`document.querySelector('.composer textarea') !== null && document.querySelector('.msg-user') !== null`), 'the chat shows the brief and a message box');
  await shot('4-chat-empty');

  if (withUnreal) {
    await tab('Plan and files');
    await click('Open Unreal and connect');
    await until(`[...document.querySelectorAll('.panel')].some(p => p.textContent.includes('Unreal Editor') && p.querySelector('.badge')?.textContent === 'Connected')`, 'the app opens Unreal and connects', 480000);
    await shot('u1-connected');
    await tab('Play');
    await until(bodyHas('Package for Windows'), 'preview screen renders');
    await click('Package for Windows');
    await until(`[...document.querySelectorAll('.badge')].some(b => b.textContent === 'Built' || b.textContent === 'Failed')`, 'packaging finishes', 480000);
    check(await evaluate(`[...document.querySelectorAll('.badge')].some(b => b.textContent === 'Built')`), 'the game is packaged from the app');
    await until(`document.body.innerText.includes('.exe')`, 'the build is listed with a Play button');
    await click('Check that it launches');
    await until(bodyHas('Launch check'), 'the launch check reports', 180000);
    check(await evaluate(bodyHas('Launch check passed')), 'the packaged game launches');
    await shot('u2-packaged');
    await tab('Plan and files');
    await until(bodyHas('Save and close Unreal'), 'the app can close Unreal');
    await click('Save and close Unreal');
    await until(bodyHas('Open Unreal and connect'), 'Unreal closes', 180000);
  }

  await tab('Play');
  await until(bodyHas('no playable build'), 'the play tab states that there is no build');
  await until(bodyHas('Package for Windows'), 'the play tab offers packaging');
  // The game window is only shown while the whole play area is on screen, so it must fit unscrolled.
  const stageFits = `(() => { const s = document.querySelector('.stage').getBoundingClientRect(); const v = document.querySelector('.content').getBoundingClientRect(); return s.top >= v.top && s.bottom <= v.bottom && s.width >= 320; })()`;
  await evaluate(`document.querySelector('.content').scrollTo({ top: 0 })`);
  await until(bodyHas('Play current project'), 'the play tab offers playing inside the app');
  check(await evaluate(stageFits), 'the play area fits on screen');
  for (const [width, height] of [[1000, 700], [980, 640], [1920, 1040]]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    check(await evaluate(stageFits), `the play area fits in a ${width} x ${height} window`);
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  await shot('5-play');

  // A 3D model project: the model lab builds a real model with no agent, through Blender.
  const environment = await evaluate(`window.studio.invoke('environment:detect', false).then(r => r.value)`);
  await home();
  await click('3D model', '.mode');
  check(await evaluate(`document.querySelector('.compose-bar').textContent.includes('Detail') && !document.querySelector('.compose-bar').textContent.includes('Length')`), 'a model offers detail levels, not game length');
  await click('Open model lab');
  await until(`document.querySelector('.proj-title strong')?.textContent === 'Untitled' || document.querySelector('.tab.active')?.textContent.startsWith('Models')`, 'the model lab opens');
  const modelTabs = await evaluate(`[...document.querySelectorAll('.tab')].map(t => t.textContent.replace(/\\d+$/, '').trim())`);
  check(JSON.stringify(modelTabs) === JSON.stringify(['Chat', 'Models', 'Details']), `a 3D model has the right tabs (${modelTabs})`);
  await until(bodyHas('Nothing saved yet'), 'the library starts empty');
  if (environment.blender.found) {
    await click('Create without agent');
    await click('Recipes', '.seg button');
    await until(`document.querySelectorAll('.template').length === 9`, 'the nine recipes are listed (Blender starts)', 120000);
    await until(`[...document.images].filter(i => i.closest('.template')).every(i => i.complete && i.naturalWidth > 0)`, 'recipe thumbnails load');
    await shot('6-lab');
    await click('Wooden crate', '.template');
    await click('Standard', '.seg button');
    await typeInto('.param input[type="text"], .param input:not([type])', 'Smoke crate');
    await click('Build model');
    await until(`document.querySelector('.viewer-canvas canvas') !== null && !document.querySelector('.viewer-status') && document.body.innerText.includes('Smoke_crate')`, 'the model is built, checked, exported and shown in the 3D viewer', 240000);
    const viewerText = await evaluate(`document.querySelector('.viewer-stats')?.textContent ?? ''`);
    check(/\d[\d,]* triangles/.test(viewerText), `the viewer reports the triangle count (${viewerText})`);
    await until(bodyHas('Download') + ' && ' + bodyHas('Change or recreate'), 'download and recreate controls are shown');
    check(await evaluate(`[...document.querySelectorAll('.download-bar button')].map(b => b.textContent.trim()).join(',').includes('GLB') && document.body.innerText.includes('FBX')`), 'GLB and FBX downloads are offered');
    await sleep(800);
    await shot('7-model');
  }

  if (environment.blender.found) {
    // Describe it: the sentence is read live, and a model is built from what was understood.
    await tab('Models');
    await click('Create without agent').catch(() => undefined);
    await click('Describe it', '.seg button');
    await typeInto('textarea', 'a tall weathered oak barrel with four iron hoops, very detailed');
    await until(bodyHas('Matched “barrel” to the barrel recipe') + ' && ' + bodyHas('Hoops: 4') + ' && ' + bodyHas('Detail: high'), 'a description is read into a recipe and settings');
    await typeInto('textarea', 'a fire breathing dragon');
    await until(bodyHas('No built-in recipe matches'), 'an unsupported description is refused with a pointer to the alternatives');
    // From a picture: a bottle silhouette is spun into a turned model.
    const png = (width, height, pixel) => {
      const raw = Buffer.alloc((width * 4 + 1) * height);
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) { const [r, g, b] = pixel(x, y); raw.set([r, g, b, 255], y * (width * 4 + 1) + 1 + x * 4); }
      const chunk = (type, data) => { const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type, 4); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data]))); return Buffer.concat([head, data, crc]); };
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr.set([8, 6, 0, 0, 0], 8);
      return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    };
    const bottle = png(120, 180, (x, y) => { const half = y < 20 ? -1 : y < 45 ? 12 : y < 65 ? 12 + (y - 45) * 1.6 : y < 165 ? 44 : y < 172 ? 44 - (y - 165) * 4 : -1; return Math.abs(x - 60) < half ? [40 + y, 90, 200 - y] : [255, 255, 255]; });
    const modelProject = (await evaluate(`window.studio.invoke('overview:get').then(r => r.value.projects)`)).find((p) => p.kind === 'model3d');
    await fs.writeFile(path.join(modelProject.directory, 'references', 'bottle.png'), bottle);
    const made = await evaluate(`window.studio.invoke('models:fromImage', '${modelProject.id}', { image: 'references/bottle.png', method: 'revolve', height: 0.4, depth: 0.2, roundness: 0.7, quality: 'standard', name: 'Smoke bottle' })`);
    check(made.ok && made.value.technical.passed && made.value.origin.includes('revolve'), `a picture becomes a checked, exported model${made.ok ? '' : `: ${made.error}`}`);
    check(made.ok && made.value.technical.stats.triangles > 2000 && Math.abs(Number(made.value.technical.stats.dimensions_m.split(' x ')[2]) - 0.4) < 0.02, 'the model has the requested height and real geometry');
    const traversal = await evaluate(`window.studio.invoke('models:fromImage', '${modelProject.id}', { image: 'references/../../x.png', method: 'revolve', height: 1, depth: 1, roundness: 0.5, quality: 'standard', name: 'x' })`);
    check(traversal.ok === false, 'a picture path that leaves references/ is rejected');
  }

  // 2D game: files written by an agent run offline in the frame, and the studio's own browser sees them.
  await home();
  await click('2D game', '.mode');
  await typeInto('.compose textarea', 'A tiny 2D game used by the smoke test.');
  await click('Create without an agent');
  await until(`document.querySelector('.proj-title span')?.textContent.startsWith('2D game')`, 'a 2D game project opens');
  const twoD = (await evaluate(`window.studio.invoke('overview:get').then(r => r.value.projects)`)).find((p) => p.kind === 'game2d');
  await fs.mkdir(path.join(twoD.directory, 'web'), { recursive: true });
  await fs.writeFile(path.join(twoD.directory, 'web', 'index.html'), '<!doctype html><html><body style="margin:0;background:#123"><canvas id="c" width="320" height="180"></canvas><script src="game.js"></script></body></html>');
  await fs.writeFile(path.join(twoD.directory, 'web', 'game.js'), "const c=document.getElementById('c').getContext('2d');let x=10;addEventListener('keydown',e=>{if(e.key==='ArrowRight')x+=40});function f(){c.fillStyle='#123';c.fillRect(0,0,320,180);c.fillStyle='#3ecf9b';c.fillRect(x,80,30,30);requestAnimationFrame(f)}f();console.log('GAME BOOTED');");
  await tab('Play');
  await until(`document.querySelector('.play2d iframe') !== null`, 'the 2D game appears in its frame');
  await sleep(1500);
  await shot('8-play2d');
  // The frame is a separate process, so it is inspected through its own debugging target.
  let frameTarget;
  for (let i = 0; i < 40 && !frameTarget; i += 1) {
    frameTarget = (await send('Target.getTargets')).result.targetInfos.find((t) => t.type === 'iframe' && t.url.startsWith('gg-game://game/'));
    if (!frameTarget) await sleep(250);
  }
  check(Boolean(frameTarget), 'the frame loads the game from the game protocol');
  if (frameTarget) {
    const sessionId = (await send('Target.attachToTarget', { targetId: frameTarget.targetId, flatten: true })).result.sessionId;
    const inFrame = (expression) =>
      new Promise((resolve) => {
        const id = ++sequence;
        waiting.set(id, resolve);
        socket.send(JSON.stringify({ id, sessionId, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
      }).then((r) => r.result?.result?.value);
    const pixel = await inFrame(`Array.from(document.getElementById('c').getContext('2d').getImageData(1, 1, 1, 1).data).join(',')`);
    check(pixel === '17,34,51,255', `the game is running and drawing inside the frame (pixel ${pixel})`);
  }
  // Outside AI clients drive the same studio over MCP; use that to run the real preview browser.
  await nav('Settings');
  await until(bodyHas('Permissions') + ' && ' + bodyHas('MCP server'), 'settings renders');
  await shot('9-settings');
  check(await evaluate(bodyHas('How closely to guide the agent')), 'settings offers the guidance choice');
  await evaluate(`[...document.querySelectorAll('label.check')].find(l => l.textContent.includes('AI clients on this computer')).querySelector('input').click()`);
  await sleep(200);
  await click('Save changes');
  await until(bodyHas('Copy setup'), 'outside connections can be turned on');
  const info = await evaluate(`window.studio.invoke('mcp:info')`);
  check(info.value.external.url === `http://127.0.0.1:${externalPort}/mcp`, 'the fixed address is served');
  check(!/[a-f0-9]{64}/.test(JSON.stringify(info)), 'the connection key is not given to the interface');
  const status = await fetch(info.value.external.url, { method: 'POST', body: '{}' }).then((r) => r.status);
  check(status === 401, 'a request without the key is refused');
  const token = (await fs.readFile(path.join(profile, 'external-token'), 'utf8')).trim();
  const mcp = new Client({ name: 'smoke', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(info.value.external.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const text = (result) => result.content.find((c) => c.type === 'text')?.text ?? '';
  const image = (result) => result.content.find((c) => c.type === 'image');
  await mcp.callTool({ name: 'studio_open_project', arguments: { projectId: twoD.id } });
  const check2d = await mcp.callTool({ name: 'web_check', arguments: {} });
  check(JSON.parse(text(check2d)).ok === true, 'the studio’s static check passes the 2D game');
  const played = await mcp.callTool({ name: 'web_screenshot', arguments: { wait_ms: 500, inputs: [{ type: 'key', key: 'ArrowRight', ms: 150 }, { type: 'key', key: 'ArrowRight', ms: 150 }] } });
  const shotImage = image(played);
  check(Boolean(shotImage) && shotImage.data.length > 1500, 'the preview browser returns a picture of the running game');
  check(JSON.parse(text(played)).console.some((line) => line.includes('GAME BOOTED')) && JSON.parse(text(played)).errors.length === 0, 'the game’s console output is captured without errors');
  if (shotImage) await fs.writeFile(path.join(output, 'web-screenshot.png'), Buffer.from(shotImage.data, 'base64'));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7cf0c8"/><stop offset="1" stop-color="#0c7a58"/></linearGradient></defs><path d="M25 20 H75 L95 45 L50 92 L5 45 Z" fill="url(#g)" stroke="#06382a" stroke-width="4"/></svg>';
  const saved = await mcp.callTool({ name: 'sprite_save', arguments: { name: 'Smoke gem', svg } });
  const picture = image(saved);
  check(Boolean(picture) && picture.data.length > 1000, 'an SVG is drawn by the preview browser and returned to the agent');
  if (picture) await fs.writeFile(path.join(output, 'sprite.png'), Buffer.from(picture.data, 'base64'));
  const evil = await mcp.callTool({ name: 'sprite_save', arguments: { name: 'Evil', svg: svg.replace('<path', '<script>1</script><path') } });
  check(evil.isError === true, 'SVG containing a script is refused');
  const lab = await mcp.callTool({ name: 'project_next', arguments: {} });
  check(JSON.parse(text(lab)).state === 'needs_specification', 'project_next guides an agent that has just opened a project');
  await mcp.close();
  await open(twoD.name, 'Art');
  await until(bodyHas('Smoke_gem') + ' && document.querySelector(".art-frame img") !== null', 'the saved artwork appears with a picture');
  await until(`[...document.images].every(i => i.complete && i.naturalWidth > 0)`, 'artwork images load');
  await shot('10-art');
  check(await evaluate(`[...document.querySelectorAll('.download-bar button')].map(b => b.textContent.trim()).join(',').includes('SVG')`), 'art can be downloaded as SVG and PNG');

  // A custom model, configured and run entirely through the application, against a local stand-in.
  const asked = [];
  const model = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    asked.push({ url: request.url, auth: request.headers.authorization, body: body ? JSON.parse(body) : null });
    if (request.url.endsWith('/models')) return response.end(JSON.stringify({ data: [{ id: 'stand-in/model' }] }));
    const first = !asked.at(-1).body.messages.some((m) => m.role === 'tool');
    const message = first
      ? { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'project_log', arguments: JSON.stringify({ message: 'The custom model was here', level: 'info' }) } }] }
      : { content: 'The custom model finished its turn.' };
    response.end(JSON.stringify({ choices: [{ message, finish_reason: first ? 'tool_calls' : 'stop' }] }));
  });
  await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${model.address().port}/v1`;
  const testKey = 'smoke-test-key-123456';
  const configured = await evaluate(`window.studio.invoke('settings:get').then(r => { const s = r.value; s.agents.custom = { executable: '', model: 'stand-in/model', baseUrl: '${base}' }; return window.studio.invoke('settings:save', s); })`);
  check(configured.ok, 'a custom base URL and model can be saved');
  const keyed = await evaluate(`window.studio.invoke('secrets:set', 'custom', '${testKey}')`);
  check(keyed.ok && keyed.value.custom.saved === true && !JSON.stringify(keyed).includes(testKey), 'the API key is saved and not returned to the interface');
  const secretsFile = await fs.readFile(path.join(profile, 'secrets.json'), 'utf8').catch(() => '');
  check(secretsFile.includes('custom') && !secretsFile.includes(testKey) && !secretsFile.includes(Buffer.from(testKey).toString('base64')), 'Windows encryption protects the key on disk');
  const listed = await evaluate(`window.studio.invoke('models:list', 'custom')`);
  check(listed.ok && listed.value[0] === 'stand-in/model', 'the app lists the server’s models');
  // Use the 2D game: it needs no Unreal notice, and the guided role is chosen because the agent is not Claude.
  const started = await evaluate(`window.studio.invoke('runs:start', { projectId: '${twoD.id}', agentId: 'custom', message: '', resume: false, untilDone: false })`);
  check(started.ok, `a custom model run starts in the app${started.ok ? '' : `: ${started.error}`}`);
  await open(twoD.name, 'Chat');
  await until(bodyHas('The custom model finished its turn.'), 'the custom model’s reply appears in the chat', 60000);
  await until(`document.querySelector('.send.stop') === null && document.querySelector('.work.live') === null`, 'the run ends and the stop button goes away', 60000);
  check(await evaluate(`document.querySelector('.msg-user')?.textContent.includes('A tiny 2D game used by the smoke test.')`), 'the person’s description is the first chat message');
  await evaluate(`[...document.querySelectorAll('.work > summary')][0]?.click()`);
  await until(bodyHas('Leaving a note'), 'expanding the work shows the tool call in plain words');
  check(asked.some((a) => a.auth === `Bearer ${testKey}` && a.body?.model === 'stand-in/model'), 'the server received the chosen model and key');
  const system = asked.find((a) => a.body?.messages)?.body.messages[0].content ?? '';
  check(system.includes('[GUIDED MODE]') && system.includes('web_screenshot') && !system.includes('unreal_'), 'a non-Claude agent receives step by step, 2D specific instructions');
  await shot('11-chat-run');
  model.closeAllConnections();
  model.close();

  const internet = await evaluate(`window.studio.invoke('settings:get').then(r => { const s = r.value; s.remote = { ...s.remote, hostname: 'gem.example.com', enabled: true, allowBlenderPython: true }; return window.studio.invoke('settings:save', s); })`);
  check(internet.ok && internet.value.remote.enabled === false && internet.value.remote.allowBlenderPython === false, 'the interface cannot switch internet access on by itself');
  const remoteStatus = await evaluate(`window.studio.invoke('remote:status')`);
  check(remoteStatus.ok && remoteStatus.value.url === 'https://gem.example.com/mcp' && remoteStatus.value.tunnel.state === 'off', 'internet status reports the address and that it is off');
  const desktop = await evaluate(`window.studio.invoke('claudeDesktop:status')`);
  check(desktop.ok && desktop.value.configFile.endsWith('claude_desktop_config.json'), 'Claude Desktop’s settings file is located');
  await nav('Settings');
  await until(`document.querySelector('input[placeholder="gem.yourdomain.com"]') !== null`, 'settings shows the hostname box');
  await typeInto('input[placeholder="gem.yourdomain.com"]', 'studio.example.com');
  await sleep(200);
  await click('Save changes');
  await until(`window.studio.invoke('remote:status').then(r => r.value.url === 'https://studio.example.com/mcp')`, 'a hostname typed into settings is saved');
  await until(bodyHas('winget install --id Cloudflare.cloudflared'), 'settings says how to install the tunnel program');
  await shot('12-settings-connect');

  const outside = await evaluate(`fetch('gg-file://project/${twoD.id}/..%2F..%2Fsettings.json').then(r => r.status, () => 'blocked')`);
  check(outside !== 200, 'files outside the project are not served');

  await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false });
  await open(twoD.name, 'Chat');
  await sleep(500);
  check(await evaluate(`document.querySelector('.chat-scroll').scrollWidth <= document.querySelector('.chat-scroll').clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1`), 'no horizontal overflow in a small window');
  await shot('13-small-window');

  // The traversal probe above is expected to log a failed request.
  const unexpected = errors.filter((e) => !e.includes('settings.json'));
  check(unexpected.length === 0, `no renderer errors${unexpected.length ? `:\n${unexpected.join('\n')}` : ''}`);
  // No reply arrives for this one: the connection closes with the browser.
  void send('Browser.close');
} catch (error) {
  failures.push(error.message);
  console.error(error);
} finally {
  socket?.close();
  const exited = await Promise.race([new Promise((r) => (app.exitCode !== null ? r(true) : app.once('exit', () => r(true)))), sleep(8000).then(() => false)]);
  if (!exited) app.kill();
  console.log(exited ? 'ok   application closed cleanly' : 'FAIL application did not close by itself');
  if (!exited) failures.push('did not close');
  await sleep(500);
  await fs.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
}
if (failures.length) {
  console.log(`\n${failures.length} failure(s). Main process log:\n${mainLog.slice(-4000)}`);
  process.exit(1);
}
console.log(`\nAll checks passed. Screenshots: ${output}`);



