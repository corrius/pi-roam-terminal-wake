import type { KeptTerminals } from "@earendil-works/pi-roam/v1/server/environments";

export interface Observation {
  exited: Promise<number>;
  detach(): void;
}

// Roam 1.12's kept-terminal scope/tag convention. Tags identify candidates, never grant access.
export async function observe(
  terminals: KeptTerminals,
  pi: string,
  session: string,
  terminal: string,
): Promise<Observation> {
  const scope = `pi.terminals.kept:${pi}`;
  const list = await terminals.list(scope);
  const rows = list.filter((row) => {
    const t = row?.tag as { owner?: { kind?: string; session?: string }; terminal?: string } | null;
    return t?.owner?.kind === "session" && t.owner.session === session && t.terminal === terminal;
  });
  const row = rows[0];
  if (
    rows.length !== 1 ||
    !row ||
    typeof row.id !== "string" ||
    !row.id ||
    list.some((other) => other !== row && other?.id === row.id) ||
    (row.exitCode !== null && !Number.isSafeInteger(row.exitCode)) ||
    !Number.isSafeInteger(row.end) ||
    row.end < 0
  )
    throw new Error("No unique retained terminal for this session and machine");
  if (row.exitCode !== null) return { exited: Promise.resolve(row.exitCode), detach() {} };
  // No history requested. pi-env still delivers future bytes: never decode, retain or publish them.
  const attachment = await terminals.attach({ scope, id: row.id, from: row.end, onData() {} });
  return { exited: attachment.exited, detach: () => attachment.detach() };
}

export function outcome(code: number): string {
  if (!Number.isSafeInteger(code) || code < 0 || code > 255) return "ended with unknown status";
  // A shell may also return these numbers explicitly. Do not claim a signal as a fact.
  return (
    `ended with exit code ${code}` + (code > 128 && code <= 192 ? " (possible signal or forced close)" : "")
  );
}

// A single synchronous claim wins over cancellation, timeout and late events.
export function bind(
  watch: Observation,
  claim: () => boolean,
  send: (status: string) => Promise<void>,
  report: (error: unknown) => void,
) {
  const finish = (status: string) => {
    if (claim()) return send(status);
  };
  void watch.exited
    .then(
      (code) => finish(outcome(code)),
      () => finish("lost its attachment; exit status unknown. Do not retry the command automatically"),
    )
    .catch(report);
}
