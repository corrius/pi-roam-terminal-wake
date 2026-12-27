import { agentTool, contribute, defineFacet, obj } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
  SessionHarness,
  defineTool,
  switchedTools,
  switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  Native,
  follow,
  followed,
  addon,
  cancelled,
  names,
  taskId,
  Tools,
} from "./contract.ts";

export default defineFacet((host) => {
  contribute(host, addon.id("agent"), (self) => {
    const { session } = self.registry(WorkerRuntime).value;
    const harness = self.registry(SessionHarness);
    switchesTools(self, Tools, {
      names,
      seed: "Terminal Wake",
      scope: "main",
      description: "Use follow with a dedicated terminal on local or SSH machines.",
    });
    switchedTools(self, Tools, [
      defineTool({
        name: agentTool(Tools.name, "follow"),
        parameters: follow,
        description:
          "Wake on exit of a dedicated terminal on the current machine, including SSH. In one script open a NEW terminal with wait:none and exec bash -c followed by the safely shell-quoted command, then pass its terminal ID here. Never include secrets. End the turn; do not read terminal input or output. Without exec the shell stays open. Wakes expire silently after 8 hours or on reload. If registration fails do not repeat the command.",
        structuredOutputSchema: followed,
        execute: async (args, api, context) => {
          const location = await harness.value?.location(conversationKey(api.conversationId), context);
          if (!location) throw new Error("This session has no machine");
          const result = await chord(
            async (ctx) =>
              (await ctx.get(Native, { session })).follow({ ...args, machine: location.machine }, ctx),
            context,
          );
          return {
            output: [{ type: "text", text: `Exit wake registered: ${result.id}` }],
            structuredOutput: result,
          };
        },
      }),
      defineTool({
        name: agentTool(Tools.name, "cancel"),
        parameters: obj({ id: taskId }),
        description: "Cancel a pending wake in this session without stopping the command.",
        structuredOutputSchema: cancelled,
        execute: async (args, _api, context) => {
          const result = await chord(
            async (ctx) => (await ctx.get(Native, { session })).cancel(args, ctx),
            context,
          );
          return {
            output: [
              {
                type: "text",
                text: result.cancelled
                  ? "Wake cancelled."
                  : "No pending wake found for this ID in this session.",
              },
            ],
            structuredOutput: result,
          };
        },
      }),
    ]);
  });
});
