# Testing the KYC Origination Inspector in your browser

Two ways to drive the app yourself: the **SDK basic-host** (a tiny web page that calls
your tools and renders the MCP App UI) and **Claude Desktop**. There's also a static
**design preview** for looking at the UI without any host.

---

## 0. Prerequisites (one-time)

- The docker `mysql` container must be running with the loaded data
  (`kyc_workflow_db.inbox`, reached on IPv6 `::1`). Check:
  ```bash
  docker exec mysql mysql -uroot -proot -e "SELECT COUNT(*) FROM kyc_workflow_db.inbox;"
  ```
  Expect `5000`. (Real data is reconstructed into ~859 sessions.)
- Node 22+. From the repo root:
  ```bash
  cp .env.example .env   # first time only; edit if needed
  npm install
  npm run build
  ```
  The build produces `dist/mcp-app.html` — a **single self-contained HTML file** with all
  JS and CSS inlined via `vite-plugin-singlefile`. This is required for the MCP App UI to
  render inside the basic-host sandbox; without it the UI area appears blank.

---

## 1. Start the MCP server

```bash
cd <repo>            # /Users/tungnguyen/TYME/Sources/MCP-Apps
npm run build        # typecheck + bundle UI → dist/mcp-app.html (single file, ~418 kB)
PORT=3001 npm run serve
```
You should see: `KYC Origination Inspector MCP server on http://localhost:3001/mcp (auth: dev)`.

Quick sanity check (real data):
```bash
curl -s -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -X POST http://localhost:3001/mcp \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_originations","arguments":{}}}' \
  | tr -d '\r' | grep '^data:' | sed 's/^data: //' | head
```
Look for `"source":"db"` and ~859 results.

---

## 2. Run the browser host (SDK basic-host)

The reference host is in the MCP ext-apps repo. One-time setup:
```bash
git clone --branch "v$(npm view @modelcontextprotocol/ext-apps version)" --depth 1 \
  https://github.com/modelcontextprotocol/ext-apps.git /tmp/mcp-ext-apps
cd /tmp/mcp-ext-apps/examples/basic-host
npm install --ignore-scripts
NODE_ENV=development INPUT=index.html   npx vite build
NODE_ENV=development INPUT=sandbox.html npx vite build
```
Run it (pointed at your server):
```bash
SERVERS='["http://localhost:3001/mcp"]' npx tsx serve.ts
```
Then open **http://localhost:8080**.

### Drive it
1. **Server** = `KYC Origination Inspector` (auto-selected).
2. Pick a **Tool**, put JSON in **Input**, click **Call Tool**. The MCP App UI renders
   above the form; inside it you can click list rows and the **Explain this decision**
   button (those call back into the server).

| Tool | Example input | What you'll see |
|------|---------------|-----------------|
| `search_originations` | `{}` or `{"tenant":"GOTYME_PH"}` | Master list of real sessions (clickable) |
| `get_origination_workflow` | `{"workflowId":"<id>"}` | Detail: journey timeline + AML + decision |
| `explain_decision` | `{"workflowId":"<id>"}` | DMN rule-path trace (inputs → matched rule) |

### Real session IDs to try
- APPROVED: `97737466-bb35-45ba-9b8e-9dbce69aa8a2`, `4238d5bb-3d0e-4486-bb01-62aef3a03cd6`
- IN_PROGRESS: `43e28603-a3e5-4762-9d39-e060883bd602`, `189dbfc2-1268-44d1-bb57-c939bb037077`
- Screening run, APPROVED: `43393b95-de71-4261-a720-971e9f73eedf`

(Get more anytime by calling `search_originations` with `{}`. The staging slice is all
GoTyme PH / SmartApp, statuses APPROVED + IN_PROGRESS. To see MANUAL_REVIEW/REJECTED/REFER
visuals, run against synthetic data — see §5.)

---

## 3. Test the PII redaction tier

The dev caller has `kyc.pii.read`, so masked contact (`k•••@…`, `+63 •• ••• ••55`) shows.
Restart the server with a reduced scope to verify the gate:
```bash
DEV_SCOPES="kyc.read" PORT=3001 npm run serve
```
Now `get_origination_workflow` returns `•••• (PII — requires kyc.pii.read)` for email/phone.
Even at the privileged tier, **raw** PII is never returned — it is masked in the
repository (rule DATA-01). Restore full view by dropping `DEV_SCOPES` (defaults include
`kyc.pii.read`).

---

## 4. Test in Claude Desktop

Already registered as `kyc-origination-inspector` (stdio). To (re)apply:
**fully quit and reopen** Claude Desktop, then ask:
- "Search KYC originations for GoTyme PH"
- "Show me origination 43393b95-de71-4261-a720-971e9f73eedf"
- "Explain the decision for that origination"

> The **tools** work in any MCP host. The interactive **UI** only renders in a host that
> supports the MCP Apps (ext-apps) extension; otherwise you get the text result.

---

## 5. Static design preview (no host, synthetic fixtures)

> **Not yet implemented.** Requires `app/preview.html` and `app/src/fixtures.ts` (synthetic
> fixture data covering MANUAL_REVIEW/REFER/REJECTED statuses not present in the staging DB).
> Once added, build and serve with:
> ```bash
> NODE_ENV=development INPUT=preview.html npx vite build
> npx --yes http-server dist -p 4123 -s   # then open http://localhost:4123/preview.html
> ```

---

## Troubleshooting

- **`search_originations` returns 0 / `"source":"mock"`** — the DB isn't reachable. The
  repo connects to **IPv6 `::1`** (the docker container). Confirm the container is up and
  `KYC_DB_HOST=::1`. The native mysqld on `127.0.0.1` is a *different* DB and is not used.
- **Host shows no tools** — make sure the server is running on `:3001` and `SERVERS`
  matches `http://localhost:3001/mcp`.
- **UI area blank in basic-host** — the bundle is not self-contained. Run `npm run build`
  again and confirm `dist/mcp-app.html` is ~418 kB (not ~0.4 kB). If small, `vite-plugin-singlefile`
  may not be installed — run `npm install` first.
- **UI doesn't render in a host** — that host may not support MCP Apps; the tool text
  result still works.
- **Port already in use** — set a different `PORT` (server) / `HOST_PORT` (basic-host).
