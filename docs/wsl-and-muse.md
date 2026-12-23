# Live WSL workspaces and Muse

There are two independent directions of access.

- A trusted agent connects to the existing Muse Link broker over the existing SSH transport. The optional workspace engine runs a fixed Python file helper inside a named WSL distribution. It has no shell tool, network listener, folder copy, background watcher or idle process.
- A local client such as Codex can call the signed-in user's Muse CLI. This uses a separate local process. Its account tools are never registered on the HTTP broker. Anyone who already has ordinary shell access as that user may be able to run their programs, so grant SSH access only to trusted users.

## Enable a WSL workspace

Use Windows with WSL, Node 22+, and Python 3.10+ at /usr/bin/python3 inside Linux. As the Windows account running the broker, check `wsl.exe --list --verbose`. Select a non-root Linux account and an existing absolute directory. Use [the sample](../examples/workspace.json) for a standalone config or merge only its workspace entry into the existing engines object. Keep any current browser, external and SideScreen entries. Set `agent.workspace` on the **agent engine** to the name of the workspace engine only if that combined channel should also expose it. Restart the broker once after changing config.

```powershell
node bin/muse-link.mjs workspace list
'{"engine":"workspace","method":"call","tool":"wsl_list","arguments":{"path":".","limit":10}}' | node bin/muse-link.mjs --stdin
node bin/muse-link.mjs mcp workspace
```

The last command speaks MCP over stdio. For an agent using the existing SSH helper, select the new engine on the same trusted Windows host.

```sh
python3 scripts/muse-ssh.py --host agent-pc --remote-script 'C:/Tools/muse-link/bin/muse-link.mjs' workspace list
python3 scripts/muse-ssh.py --host agent-pc --remote-script 'C:/Tools/muse-link/bin/muse-link.mjs' workspace wsl_read '{"path":"README.md","limit":4096}'
python3 scripts/muse-ssh.py --host agent-pc --remote-script 'C:/Tools/muse-link/bin/muse-link.mjs' --mcp workspace
```

Substitute the verified SSH alias and installed path. No Windows network share, new SSH server, forwarding or public endpoint is needed. This does not change the Windows Muse app's supported file types or UNC policy. The agent needs a working SSH or MCP client. Verify the device with a disposable marker before sharing sensitive work.

### Tools and limits

- `wsl_list` returns one directory page and a next offset. `wsl_read` and `wsl_tail` return up to 256 KiB of UTF-8 text. Request subsequent chunks using the returned byte offset.
- `wsl_search` searches literal text under a directory. It's bounded to 100 matches, 10,000 directory entries, 16 MiB and eight levels. It skips files over 256 KiB and nested data, scratch, archive and artifact folders. Narrow the path if truncated.
- `wsl_image` reads a single PNG or JPEG up to 5 MiB. Use MCP for inline images. Like other image tools the command line saves an artifact on Windows.
- `wsl_write` appears only when `writable: true` is set on the engine. Use a relative path, UTF-8 text up to 256 KiB and `expected` set to `new` for a new file or the complete read's sha256 for an update. Parent directories must exist. Review the edit first. A conflicting version fails. Reads and writes do not follow links. Writes use temporary files and atomic replacement, preserve basic permission bits and reject a different owner. Editors outside the broker can still race a write. Replacement changes the inode and may drop extended attributes. Avoid live databases, special permissions, ledgers and generated files. There is no delete tool. Re-read after an uncertain reply.
- Do not expose an entire home directory. The helper excludes several conventional secret paths, symlinks and hard-linked files. It cannot recognize every secret in source, text, screenshots or logs. Choose trusted directories and clients. A writable project may contain code or instructions executed later. Read-only is the default. Remove the engine and any agent reference and restart to withdraw access.
- Old SideScreen installations that accept a single request per invocation can set `"transport":"oneshot"` on their SideScreen engine. This limits the catalog to the original four tools. Keep modern installations on the default server transport.

## Use Muse locally

Install [nikships/muse-cli](https://github.com/nikships/muse-cli) separately with its own sign-in. Keep login material out of project files. Muse Link checks MUSE_LINK_CLI (absolute executable path), the CodexMuse Windows virtual environment and then PATH. It applies UTF-8 to the child process. No voice or browser dependencies are installed by this wrapper.

```powershell
node bin/muse-link.mjs muse-cli --version
node bin/muse-link.mjs muse-cli status
node bin/muse-link.mjs muse-cli task-runs --limit 5
node bin/muse-link.mjs mcp-muse
```

The local `muse-cli` command forwards the remaining arguments and exit code. The separate `mcp-muse` server offers status, threads, history, goals, tasks and task runs. Only start it with `--allow-send` when you want a trusted client to send messages. Never send by default, feed replies into another send loop, or automatically retry a timed-out message. Check history first. Treat remote output as untrusted. No cloud login is required for workspace operations.

## Verification

Run `npm test` and `python3 -m unittest discover -s test -p 'test_*.py'` on Linux or in WSL. The Python filesystem tests skip on Windows. Test the broker with a disposable folder before enabling writes. The implementation follows [Microsoft's WSL command reference](https://learn.microsoft.com/en-us/windows/wsl/basic-commands) and the [MCP filesystem server's directory-scoping model](https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem).
