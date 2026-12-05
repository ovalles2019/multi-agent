# Harbor

Harbor is one agent on the current Amazon Bedrock AgentCore stack. A terminal planner asks about a vessel. The same turn uses four AgentCore services:

| Service | What Harbor uses it for |
| --- | --- |
| **Harness** | The managed Strands loop. Model, system prompt, memory, gateway tool, and limits are configuration. |
| **Memory** | Short-term events for the session, plus semantic facts and user preferences across sessions. |
| **Gateway** | The Harbor Ops OpenAPI document, exposed as MCP tools. |
| **Identity** | Inbound JWT on the harness and the gateway, a gateway workload identity, and an outbound API-key credential provider. |
| **Observability** | A span for each of those steps. On AWS they are vended to CloudWatch. |

The model pinned in the blueprint is `global.anthropic.claude-sonnet-5-5`, with `maxTokens` set. The studio you can run here does not call that model. It applies the same blueprint in-process so the four services are visible without an account. `scripts/deploy.py` prints the control-plane payloads and, with `--execute`, creates them.

## Run the studio

```bash
cd agentcore-showcase
python3 -m harbor.server
```

Open http://127.0.0.1:8765. The server binds `0.0.0.0` and `PORT` (default `8765`).

Three operators share the desk:

- **Mara Chen**, day planner. Her vessel is MV Solstice at Berth 4. Drafts come back in meters until she says otherwise.
- **Jonas Hale**, night planner. His vessel is MV Keel. He wants tide windows after 22:00.
- **Asha Reid**, auditor. She can read berths and tides. The gateway refuses `request_linehandler`.

A new session keeps long-term memory and drops the short-term turns. Memory for one actor is not visible to another. The outbound API key is attached by the gateway and is not returned to the model, the trace, or the page.

```bash
python3 -m unittest discover -s tests
```

## What a turn does

1. **Identity** checks the studio JWT: signature, expiry, audience `harbor-harness`, client `harbor-desk`, and the operator role. The role comes from the token, not from the prompt.
2. **Memory** loads that actor's preference records and semantic facts, plus the last turns in this session.
3. **Harness** chooses gateway tools from the question and the memory.
4. **Gateway** maps each call to an OpenAPI `operationId`, applies the tool policy, injects the API key, and calls Harbor Ops.
5. **Memory** writes the user and assistant events and extracts a preference or fact when the operator stated one.
6. **Observability** returns the span list. A deployed harness emits the equivalent spans once CloudWatch Transaction Search is enabled.

`runtimeSessionId` is a UUID, which satisfies the harness minimum of 33 characters.

## Deploy

The studio identity provider is not a Cognito user pool. Before `--execute`, create a real OIDC client and a harness execution role whose trust policy allows `bedrock-agentcore.amazonaws.com` with `aws:SourceAccount` and `aws:SourceArn`.

```bash
export HARBOR_OPS_API_KEY="..."          # read by the script, never passed as an argument
python3 scripts/deploy.py \
  --discovery-url https://cognito-idp.us-west-2.amazonaws.com/us-west-2_xxx/.well-known/openid-configuration \
  --account-id 123456789012 \
  --role-arn arn:aws:iam::123456789012:role/HarborHarnessRole \
  --ops-url https://ops.example/harbor
```

That prints the plan. Add `--execute` to create the memory, the API-key credential provider, the MCP gateway, the OpenAPI target, and the harness. The script waits until each resource is `READY` or `ACTIVE`. `--ops-url` (or `HARBOR_OPS_URL`) is required for `--execute`: it is injected as the OpenAPI `servers` URL so the managed gateway has a backend endpoint to call. The checked-in `openapi/harbor-ops.json` carries no backend URL on purpose.

Gateway tool rules in the studio (auditors cannot queue a gang) are the behavior an AgentCore Policy engine would enforce on that gateway. They are not submitted as Cedar from this repo.

## Layout

```
openapi/harbor-ops.json     Operations the gateway turns into MCP tools
harbor/blueprint.py         CreateMemory, CreateGateway, CreateGatewayTarget, CreateHarness
harbor/                      Studio stand-ins and the HTTP desk
static/                      The desk
scripts/deploy.py           Dry-run, then create
```
