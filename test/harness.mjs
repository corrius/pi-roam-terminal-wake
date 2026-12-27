// Real disposable Roam session, worker and terminal. Scripted model only; no provider credentials.
import { Native } from "../contract.ts";
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as ctx, sessionOf } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing, Things, makeWorkspace } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  testServer,
  owner,
  callAnswer,
  testModelProvider,
  TEST_MODEL_PROVIDER,
} from "@earendil-works/pi-roam/v1/testing";
// Load only the distributed plugin, not the development copy of Roam in node_modules.
const dir = await mkdtemp(join(tmpdir(), 'terminal-wake-test-'));
let t;
try {
  for (const file of ['plugin.json', 'package.json', 'plugin.ts', 'contract.ts', 'worker.ts', 'server.ts', 'native.ts']) {
    await copyFile(new URL('../' + file, import.meta.url), join(dir, file));
  }
  t = await testServer({ plugins: [dir, TEST_MODEL_PROVIDER] }, ctx);
  const by = await owner(t, ctx);
  // Synthetic input only. Make delivery contingent on a successful cancel and re-registration.
  const code = `
    const {terminal,window}=await tools.pi__terminals__tools__open({
      name:'Probe',command:"exec bash -c 'read -r -t 10 answer || exit 99; echo PTY_ONLY; exit 7'",wait:'none'});
    const follow=()=>tools.terminalwake__tools__follow({terminal,label:'Probe'});
    const first=await follow();
    let rejected=false;
    try { await follow(); } catch { rejected=true; }
    if (!rejected) throw Error('duplicate accepted');
    if (!(await tools.terminalwake__tools__cancel({id:first.id})).cancelled) throw Error('cancel failed');
    const second=await follow();
    await tools.pi__terminals__tools__send({window,keys:['go','Enter'],wait:'none'});
    return second.id;`;
  const pi = await t.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
  const provider = await testModelProvider(
    t,
    { workspace: pi, by, script: [callAnswer("codemode", { code }), "Registered", "Woken"] },
    ctx,
  );
  await t.host.root(async (c) => {
    const machine = (await c.get(OneThing, { kind: ThisDevice.name })).thing.value;
    const { workspace } = await makeWorkspace(
      await c.get(Things, {}),
      SessionWorkspace,
      {
        workspace: pi,
        name: "Wake test",
        input: {
          model: { provider, model: "faux-1", thinking: "off" },
          location: { kind: "folder", location: { machine, folder: t.home } },
        },
        by: { kind: "person", person: by.person },
      },
      c,
    );
    const session = sessionOf(workspace);
    const request = (principal, machineId) =>
      t.host.root(
        async (rpc) => {
          const service = await rpc.get(Native, { session });
          return service.follow({ machine: machineId, terminal: "probe", label: "Probe" }, rpc);
        },
        ctx,
        { principal },
      );
    await assert.rejects(request(by, machine), { code: "forbidden" });
    await assert.rejects(request({ kind: "worker", session: "other" }, machine), { code: "forbidden" });
    await assert.rejects(request({ kind: "worker", session }, "missing"), { code: "forbidden" });
    const control = await c.get(SessionControl, { session: sessionOf(workspace) });
    await control.send(
      {
        author: { kind: "plugin", plugin: "fixture", name: "Fixture" },
        requestId: "probe",
        text: "Run probe",
      },
      c,
    );
    const end = Date.now() + 15000;
    let answer;
    do {
      await new Promise((r) => setTimeout(r, 200));
      answer = await control.answer({ entries: 20 }, c);
    } while (Date.now() < end && answer.answers.length < 2);
    // Give a duplicate queued input a chance to settle, then verify author and count.
    await new Promise((r) => setTimeout(r, 500));
    answer = await control.answer({ entries: 20 }, c);
    await t.host.root(
      async (person) => {
        const convo = await person.get(AgentConversation, {
          session: sessionOf(workspace),
          conversation: "1",
        });
        const page = await convo.entries({ limit: 40 }, person);
        const wakes = page.items.filter((e) => JSON.stringify(e).includes("Terminal Wake ["));
        assert.equal(wakes.length, 1);
        const text = JSON.stringify(wakes[0]);
        assert.match(text, /exit code 7/);
        assert.doesNotMatch(text, /PTY_ONLY/);
      },
      ctx,
      { principal: by },
    );
    assert.deepEqual(
      answer.answers.map((a) => [a.text, a.author?.plugin]),
      [
        ["Registered", "fixture"],
        ["Woken", "terminalwake"],
      ],
    );
  }, ctx);
} finally {
  try { await t?.close(ctx); } finally { await rm(dir, { recursive: true, force: true }); }
}
