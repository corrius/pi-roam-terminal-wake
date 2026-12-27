import { randomUUID } from "node:crypto";
import {
  allow,
  constant,
  contribute,
  defineFacet,
  deny,
  invalid,
  reportError,
  type SessionId,
  type PiRoamPrincipal,
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { Things, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
  checkMachine,
  machineAnswer,
  MachineConnections,
  reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { bind, observe } from "./native.ts";
import { Native, addon, names, Tools } from "./contract.ts";
interface ServiceApi {
  follow(
    session: SessionId,
    terminal: string,
    label: string,
    start: () => ReturnType<typeof observe>,
  ): Promise<{ id: string }>;
  cancel(session: SessionId, id: string): boolean;
}
const Service = addon.registry<ServiceApi, ServiceApi | undefined>("service", { version: 1 });
const switches = addon.thingValue(Tools, "switches", switchesValue(names));
const lifetimeMs = 8 * 60 * 60 * 1000;

const admit = ({ session }: { session: SessionId }, principal: PiRoamPrincipal) =>
  constant(
    principal.kind === "worker" && principal.session === session
      ? allow({})
      : deny("Terminal Wake is restricted to this session's worker"),
  );

// Machine errors are untrusted: never copy their message, stack or arbitrary fields into logs.
function reportFailure(stage: string, error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  const safe =
    typeof code === "string" &&
    ["ECONNRESET", "ENOENT", "aborted", "forbidden", "unavailable", "timeout"].includes(code)
      ? code
      : "unknown";
  reportError("terminal-wake " + stage, new Error("Failure: " + safe));
}

export default defineFacet((host) => {
  serveToolSwitches(host, Tools, names, switches);
  contribute(host, addon.id("lifetime"), (self) => {
    const runtime = self.registry(ServerRuntime);
    const pending = new Map<
      string,
      {
        session: string;
        terminal: string;
        close: () => void;
        timeout: ReturnType<typeof setTimeout>;
      }
    >();
    // A replay after a fast exit must not submit another follow-up. Bounded by count and lifetime.
    const completed = new Map<string, number>();
    const lifetime = new AbortController();
    function forget(id: string) {
      const task = pending.get(id);
      if (!task) return;
      pending.delete(id);
      clearTimeout(task.timeout);
      try {
        task.close();
      } catch (error) {
        reportFailure("detach", error);
      }
    }
    self.open(
      async () => lifetime,
      (controller) => {
        controller.abort();
        for (const id of pending.keys()) forget(id);
      },
    );
    function notify(session: SessionId, id: string, label: string, result: string) {
      return runtime.value.host.root(
        async (ctx) => {
          const control = await ctx.get(SessionControl, { session });
          await control.send(
            {
              text: `Terminal Wake [${id}]: ${JSON.stringify(label)} ${result}. Do not request or inspect secrets or terminal input.`,
              author: { kind: "plugin", plugin: addon.name, name: "Terminal Wake" },
              requestId: id,
              whenBusy: "followUp",
            },
            ctx,
          );
        },
        withAbortSignal(lifetime.signal, BACKGROUND_CONTEXT),
      );
    }
    function checkCapacity(session: SessionId, terminal: string) {
      const same = [...pending.values()].filter((p) => p.session === session);
      if (lifetime.signal.aborted || pending.size >= 64 || same.length >= 4)
        throw invalid("args", "Terminal Wake unavailable or at capacity");
      if (same.some((p) => p.terminal === terminal))
        throw invalid("args", "Already following that terminal");
    }
    self.contribute(Service, {
      async follow(session, terminal, label, start) {
        // Roam assigns a never-reused TerminalId, independent of the machine (unlike window numbers).
        const key = JSON.stringify([session, terminal]);
        if ((completed.get(key) ?? 0) > Date.now()) throw invalid("args", "Already reported this terminal");
        checkCapacity(session, terminal);
        const id = randomUUID();
        const timeout = setTimeout(() => forget(id), lifetimeMs);
        timeout.unref();
        let stop = () => {};
        pending.set(id, { session, terminal, timeout, close: () => stop() });
        try {
          const watch = await start();
          const claim = () => {
            if (!pending.has(id)) return false;
            stop = () => {};
            forget(id);
            completed.set(key, Date.now() + lifetimeMs);
            if (completed.size > 4096) completed.delete(completed.keys().next().value!);
            return true;
          };
          bind(
            watch,
            claim,
            (result) => notify(session, id, label, result),
            (error) => reportFailure("delivery", error),
          );
          stop = watch.detach;
          if (!pending.has(id)) {
            stop();
            throw invalid("args", "Registration expired");
          }
          return { id };
        } catch (error) {
          forget(id);
          throw error;
        }
      },
      cancel(session, id) {
        if (pending.get(id)?.session !== session) return false;
        forget(id);
        return true;
      },
    });
  });
  host.serve(Service, { compose: (values) => values[0]?.value });
  host.serve(
    Native,
    ({ session }, _principal, _admitted, self) => {
      const service = self.registry(Service);
      const things = self.get(Things, {});
      const machines = self.registry(MachineConnections);
      return {
        follow: async ({ machine, terminal, label }, ctx) => {
          if (!service.value) throw invalid("args", "Terminal Wake unavailable");
          return service.value.follow(session, terminal, label, async () => {
            const caller = { kind: "agent" as const, session };
            checkMachine(machine, caller, await machineAnswer(things, session, machine, caller, ctx));
            const [at, pi] = await Promise.all([
              reachMachine(things, machines.value, session, machine, ctx),
              things.pi({}, ctx),
            ]).catch((error) => {
              reportFailure("connection", error);
              throw invalid("args", "Cannot reach this machine. Do not repeat the command.");
            });
            if (!at?.terminals) throw invalid("args", "Machine has no retained terminals");
            checkMachine(machine, caller, await machineAnswer(things, session, machine, caller, ctx));
            try {
              return await observe(at.terminals, pi, session, terminal);
            } catch (error) {
              reportFailure("observe", error);
              throw invalid(
                "args",
                "Cannot uniquely observe that terminal here. The command may still be running; do not repeat it.",
              );
            }
          });
        },
        cancel: async ({ id }) => {
          if (!service.value) throw invalid("args", "Terminal Wake is not available");
          return { cancelled: service.value.cancel(session, id) };
        },
      };
    },
    { admit },
  );
});
