import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { bind, outcome, observe } from "../native.ts";
import type { KeptTerminals } from "@earendil-works/pi-roam/v1/server/environments";

const tag = { owner: { kind: "session", session: "s" }, terminal: "t" };
const row = { tag, id: "kept", end: 32, exitCode: 7, pid: 1, startedAt: 1, cols: 80, rows: 24 };
function fixture(rows: unknown[]) {
  return {
    list: async () => rows,
    attach: () => {
      throw Error("unexpected attachment");
    },
  } as unknown as KeptTerminals;
}
test("session and immutable ID, no guesses on missing or ambiguous tag", async () => {
  for (const rows of [[], [row, row], [{ ...row, tag: null }]])
    await assert.rejects(observe(fixture(rows), "p", "s", "t"), /unique/);
  await assert.rejects(observe(fixture([row]), "p", "another", "t"), /unique/);
  await assert.rejects(observe(fixture([row]), "p", "s", "another"), /unique/);
});
test("already finished before registration", async () => {
  assert.equal(await (await observe(fixture([row]), "p", "s", "t")).exited, 7);
});
test("no replay, detach observer only", async () => {
  let detached = false;
  const t = fixture([{ ...row, exitCode: null }]);
  Object.assign(t, {
    attach: async (options: Parameters<KeptTerminals["attach"]>[0]) => {
      assert.equal(options.from, 32);
      assert.equal(options.id, "kept");
      assert.equal(options.scope, "pi.terminals.kept:p");
      options.onData(new Uint8Array([42]), 32);
      return {
        exited: Promise.resolve(0),
        detach() {
          detached = true;
        },
      };
    },
  });
  const watcher = await observe(t, "p", "s", "t");
  watcher.detach();
  assert.ok(detached);
});
const bin = process.env.PI_ENV_TEST_BIN;
test(
  "pi-env: PTY remains interactive with second attachment, exit and late registration",
  { skip: !bin, timeout: 15000 },
  async () => {
    const { Connection, openTerminal, attachTerminal, listTerminals, closeTerminal } = await import(
      "@earendil-works/pi-env"
    );
    const c = new Connection({ command: [bin!] });
    const terminals: KeptTerminals = {
      open: (o) => openTerminal(c, o),
      attach: (o) => attachTerminal(c, o),
      list: (s) => listTerminals(c, s),
      close: (s, id) => closeTerminal(c, s, id),
    };
    const pi = randomUUID(),
      scope = `pi.terminals.kept:${pi}`;
    try {
      for (const code of [0, 7, 143]) {
        const p = await terminals.open({
          cwd: process.cwd(),
          argv: [
            "bash",
            "-c",
            `read -r answer; test "$answer" = go || exit 99; ${code === 143 ? "kill -TERM $$" : `exit ${code}`}`,
          ],
          cols: 80,
          rows: 24,
          keep: { scope, tag },
          onData() {},
        });
        try {
          const cancelled = await observe(terminals, pi, "s", "t");
          const rejected = assert.rejects(cancelled.exited);
          cancelled.detach();
          await rejected;
          if (code === 7) {
            // Drop only the observer transport; the original terminal must remain usable.
            const other = new Connection({ command: [bin!] });
            try {
              const lost = await observe(
                {
                  ...terminals,
                  list: (s) => listTerminals(other, s),
                  attach: (o) => attachTerminal(other, o),
                },
                pi,
                "s",
                "t",
              );
              const notice = Promise.withResolvers<string>();
              bind(
                lost,
                () => true,
                async (status) => notice.resolve(status),
                notice.reject,
              );
              await other.close();
              assert.match(await notice.promise, /lost.*unknown/);
            } finally {
              await other.close();
            }
          }
          const watcher = await observe(terminals, pi, "s", "t");
          p.write("go\r");
          assert.deepEqual(await Promise.all([p.exited, watcher.exited]), [code, code]);
          assert.equal(await (await observe(terminals, pi, "s", "t")).exited, code);
        } finally {
          await terminals.close(scope, p.kept!);
        }
      }
    } finally {
      await c.close();
    }
  },
);

test("invalid exit, ambiguous signal and disconnect cannot imply success", async () => {
  for (const n of [-1, NaN, Infinity, 256, 1.5]) assert.match(outcome(n), /unknown/);
  assert.match(outcome(137), /possible signal/);
  const received = Promise.withResolvers<string>();
  bind(
    { exited: Promise.reject(Error("private bytes")), detach() {} },
    () => true,
    async (x) => received.resolve(x),
    received.reject,
  );
  const status = await received.promise;
  assert.match(status, /lost.*unknown/);
  assert.doesNotMatch(status, /private|exit code 0/);
});
test("cancellation wins against queued delivery and detach rejection", async () => {
  const events: string[] = [];
  for (const exited of [Promise.resolve(0), Promise.reject(Error("aborted"))]) {
    bind(
      { exited, detach() {} },
      () => false,
      async (s) => {
        events.push(s);
      },
      () => events.push("error"),
    );
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, []);
});
test("missing or malformed exit status is not a completion", async () => {
  for (const exitCode of [undefined, "0", NaN]) {
    await assert.rejects(observe(fixture([{ ...row, exitCode }]), "p", "s", "t"), /unique/);
  }
});

test("ambiguous kept id and bad offsets fail closed", async () => {
  for (const rows of [[row, { ...row, tag: null }], [{ ...row, end: -1 }], [{ ...row, id: "" }]])
    await assert.rejects(observe(fixture(rows), "p", "s", "t"), /unique/);
});
