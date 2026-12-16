# REME for magpie

Use your [REME](https://reme.day) meetings in the agents you choose in [magpie](https://usemagpie.ai).
Search recordings, read summaries and timestamped transcripts with speaker names, and review to-dos.

## Connect in the app

1. Open **Plugins → Discover** in magpie. REME is under **Unofficial**; click **Install**. You can also
   enter `github:kargnas/reme-magpie-plugin` in the **Have one in mind?** field and click **Install**.
2. Open **Plugins → Installed → REME → Sign in**. Your browser opens REME's consent screen.
3. Sign in to REME and choose what agents may do:
   - **Read only**: search, list and read recordings, transcripts, to-dos, projects and fact-checks.
   - **Read and write**: also edit a recording's details, move it between projects, reassign transcript
     lines to another speaker, update to-dos and fact-checks, write a new summary version, or transcribe a
     recording again. REME bills you for summaries, transcription, automatic project titles and AI calls
     that locate fact-checks in a transcript.

   REME warns that the app registered itself. That is this plugin: it registers with REME the first time
   you sign in. The browser must run on the same computer as magpie.
4. Open **Library → MCP servers** and enable the REME plugin server for each agent that needs it.
   On first install, magpie automatically enables REME only for agents that already use its MCP router.
5. Start a new agent session to use the tools.

You can change the access or disconnect magpie later in REME under **Settings → API & MCP**.

## Connect from a terminal

```sh
magpie plugin add github:kargnas/reme-magpie-plugin
magpie plugin login reme
magpie tools | grep reme_
magpie tool reme_list_recordings
```

After signing in, check the agent assignments in **Library → MCP servers**, then start a new agent session.

## Tool names and access

`magpie tools` lists `reme_search_recordings`. The individual REME server in the Library lists the same
tool as `search_recordings`. [tools.json](tools.json) contains the names, descriptions and arguments from
REME's `tools/list`.

magpie lists the full set of tools. REME checks access on each call. With **Read only**, REME reports
tools that change data as missing. If a tool is missing, check the connection in **Settings → API & MCP**
in REME. If the tool changed on the server, update the plugin. Agents see REME's error message.

## Sign-in and privacy

- magpie keeps the sign-in in `plugin-auth.json` in its config folder, like any plugin's. The plugin keeps
  the client it registered with REME in `reme-oauth-client.json` beside it, so a new sign-in reuses it.
- REME's access token lasts 15 minutes. The plugin renews it before a call, under magpie's renewal lock,
  because REME replaces the refresh token on every renewal. If REME ends the sign-in, a tool call says so
  and asks you to sign in again.
- The plugin sends tool calls to `https://reme.day/api/mcp` by default. You can also use a self-hosted
  REME server. The plugin sends no telemetry.

## Self-hosted REME

Point the plugin at your own REME with its `url` option, then sign in:

```sh
magpie plugin options reme '{"url": "https://reme.example.com"}'
```

Use `https://`, or `http://` on this computer. If you change the server address, sign in again.
The plugin uses each sign-in only with the REME server that issued it.

## Development

```sh
npm test                      # sign-in, renewal and tool calls against a stand-in REME
npm run sync-tools [url]      # rewrite tools.json from REME's tools/list
```

Open the address that `sync-tools` prints. Choose **Read and write**. The command replaces `tools.json`
only after REME lists both read and write tools. Run it when REME adds, removes or renames an MCP tool.
Raise the version in `package.json` and push to `main`. magpie offers the new commit as an update.

Try the plugin in a sandbox, so your own magpie and its sign-ins are left alone:

```sh
sb=$(mktemp -d)
m() { env HOME=$sb XDG_CONFIG_HOME=$sb/.config XDG_CACHE_HOME=$sb/.cache MAGPIE_ADDR=127.0.0.1:3499 magpie "$@"; }
m plugin add ./ </dev/null
m plugin login reme
```

## License

GPL-3.0
