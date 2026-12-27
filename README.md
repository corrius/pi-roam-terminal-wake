# Terminal Wake

Wake a Pi Roam session when a dedicated terminal exits. Beta for Pi Roam 1.12.0. No separate SSH configuration or machine-type detection. Uses the session's current machine, its existing pi-env connection and Roam's normal terminal UI. No HTTP callback, shared temp directory, polling or Python for `follow`.

Requires Harness, Sessions, Environments and Terminals, a machine with retained terminals, and permission to work on it. For a local checkout, run `pi-roam plugin install .` in a **test instance**. Install only one source of this plugin.

## Install (beta)

```sh
pi-roam plugin install git:github.com/corrius/pi-roam-terminal-wake@v0.3.0-beta.1
```

## Native flow (local or SSH)

In one code-mode script, open a **new** terminal, then follow its immutable `terminal` ID, not its reusable window number. Never put passwords, tokens or other secrets in commands or labels. The initial shell must support `exec` and the machine must have Bash for this example. Use a fixed command or properly quote it; do not interpolate untrusted text.

```js
const {terminal} = await tools.pi__terminals__tools__open({
  name: 'Exit test', command: `exec bash -c 'read -r -p "Press Enter to test: " answer; exit 7'`, wait: 'none'
});
return await tools.terminalwake__tools__follow({terminal, label: 'Exit test'});
```

End the turn. When the person presses Enter, expect **one** plugin message in the same session reporting exit code 7. A shell without `exec` normally remains open, so the wake waits for the shell, not the last command typed. The API accepts a terminal only in the calling session and on its current permitted machine. Do not retry commands on registration failure; inspect task state first. `terminalwake__tools__cancel({id})` detaches the observer, not the interactive terminal. A detached connection reports unknown status, not success. No durable wake across a plugin reload or server restart. Registrations expire after 8 hours, max 4 per session and 64 server-wide. A terminal already closed and forgotten cannot be followed.

Delivery is at most once per registration. The most recent 4096 claimed terminal IDs are suppressed for up to eight hours, even on an ambiguous delivery failure or disconnection. No automatic retry: confirm the result independently rather than repeating the command. Like the Roam terminal itself, this trusts the machine to report its own status accurately; it is not proof of what ran.

The implementation relies on **Roam 1.12's internal kept scope and tag convention** (`pi.terminals.kept:<pi>`, `owner.session`, `terminal`). No private modules are imported. Revalidate on upgrades. The server attaches from the current byte offset with a no-op data handler: future PTY bytes reach pi-env but are not parsed, stored or sent by Terminal Wake. This is not a guarantee of zero data transport; the normal terminal UI still displays its output. Never show terminal output in chat as a wake result. The terminal service does not provide an exit-only observer for its visible terminals.

## Local checks

Use `npm ci` and `npm run check`. `npm test` includes the native daemon test when `PI_ENV_TEST_BIN` is an absolute path to the compatible pi-env executable. `bash test/loopback.sh` uses that same variable with an ephemeral loopback SSH daemon, a forced command and temporary keys; it does not change the system sshd. `bash test/smoke.sh` installs into a disposable local Pi (set `PI_ROAM_CLI` if needed). `node test/harness.mjs` verifies a real disposable session with a scripted model (set `PI_ROAM_PI_ENV_DAEMONS` to the compatible daemon directory). Test a visible interactive session and follow-up delivery before deployment.
