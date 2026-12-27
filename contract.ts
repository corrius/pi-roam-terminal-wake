import { ThingId, bool, described, method, obj, Server, SessionId, str } from "@earendil-works/pi-roam/v1";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";

import { addon } from "./plugin.ts";
export { addon };
export const names = ["follow", "cancel"] as const;
export const Tools = addon.thing("tools", toolSwitches(names, "Terminal Wake"));
export const taskId = str({ pattern: "^[a-f0-9-]{36}$" });
export const cancelled = obj({ cancelled: bool() });
export const follow = obj({
  terminal: described(
    TerminalId,
    "The immutable terminal ID from pi__terminals__tools__open, not its window number.",
  ),
  label: described(str({ min: 1, max: 80, pattern: "^[^\\r\\n]+$" }), "Short label without secrets."),
});
export const followed = obj({ id: taskId });
export const Native = addon.remote("native", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  methods: {
    cancel: method(obj({ id: taskId }), cancelled),
    follow: method(
      obj({
        machine: ThingId,
        terminal: TerminalId,
        label: str({ min: 1, max: 80, pattern: "^[^\\r\\n]+$" }),
      }),
      followed,
    ),
  },
  state: {},
});
