"""Control-plane blueprint for one AgentCore Harness.

The shapes match the current Bedrock AgentCore control API: CreateMemory,
CreateGateway, CreateGatewayTarget, and CreateHarness. The studio runs this
same blueprint in-process. Deploying it creates the resources in AWS.
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OPENAPI_PATH = ROOT / "openapi" / "harbor-ops.json"

MODEL_ID = "global.anthropic.claude-sonnet-5-5"
HARNESS_NAME = "HarborAgent"
MEMORY_NAME = "HarborMemory"
GATEWAY_NAME = "HarborGateway"
TARGET_NAME = "HarborOps"
CREDENTIAL_PROVIDER_NAME = "HarborOpsApiKey"
ALLOWED_CLIENT = "harbor-desk"
ALLOWED_AUDIENCE = "harbor-harness"
API_KEY_HEADER = "x-api-key"
REGION = "us-west-2"

SYSTEM_PROMPT = (
    "You are Harbor, the berth planner for one terminal. "
    "Use the signed-in operator's long-term memory for their vessel, berth, "
    "draft unit, and tide-window preference. Read berths and tides, and queue "
    "linehandlers, only through the gateway tools. Draft limits in tool results "
    "are meters; convert only when the operator prefers feet. "
    "Never invent a vessel for an operator who has none on file. "
    "Never ask for or repeat API keys."
)


def openapi_document(servers_url: str | None = None) -> dict:
    """The Harbor Ops OpenAPI document.

    The file carries no backend URL: the ``servers`` entry is injected at
    deploy time from the deployed Ops endpoint, never hardcoded here, so a
    local or studio URL can never leak into the submitted schema.
    """
    document = json.loads(OPENAPI_PATH.read_text(encoding="utf-8"))
    if servers_url:
        document["servers"] = [{"url": servers_url}]
    return document


def openapi_payload(servers_url: str | None = None) -> str:
    return json.dumps(openapi_document(servers_url), separators=(",", ":"))


def memory_payload() -> dict:
    return {
        "name": MEMORY_NAME,
        "description": "Short-term turns and long-term facts for the Harbor agent.",
        "eventExpiryDuration": 30,
        "memoryStrategies": [
            {
                "semanticMemoryStrategy": {
                    "name": "HarborFacts",
                    "description": "Facts about the operator's vessel and berth.",
                    "namespaceTemplates": ["/operators/{actorId}/facts"],
                }
            },
            {
                "userPreferenceMemoryStrategy": {
                    "name": "HarborPreferences",
                    "description": "How the operator wants drafts and tide windows reported.",
                    "namespaceTemplates": ["/operators/{actorId}/preferences"],
                }
            },
        ],
    }


def gateway_payload(role_arn: str, discovery_url: str) -> dict:
    return {
        "name": GATEWAY_NAME,
        "description": "Harbor ops APIs exposed as MCP tools.",
        "roleArn": role_arn,
        "protocolType": "MCP",
        "authorizerType": "CUSTOM_JWT",
        "authorizerConfiguration": {
            "customJWTAuthorizer": {
                "discoveryUrl": discovery_url,
                "allowedClients": [ALLOWED_CLIENT],
                "allowedAudience": [ALLOWED_AUDIENCE],
            }
        },
        "protocolConfiguration": {
            "mcp": {
                "searchType": "SEMANTIC",
                "supportedVersions": ["2025-03-26"],
            }
        },
        "exceptionLevel": "DEBUG",
    }


def gateway_target_payload(provider_arn: str, servers_url: str) -> dict:
    """OpenAPI target payload for CreateGatewayTarget.

    ``servers_url`` is required: without a ``servers`` entry the managed
    gateway has no backend endpoint for any operation, so the submitted
    schema must carry the deployed Harbor Ops endpoint.
    """
    if not servers_url:
        raise ValueError(
            "A deployed Harbor Ops endpoint URL is required: pass --ops-url to "
            "scripts/deploy.py or set HARBOR_OPS_URL. The managed gateway needs "
            "a servers URL to invoke the API."
        )
    return {
        "name": TARGET_NAME,
        "description": "OpenAPI berth, tide, and linehandler operations.",
        "targetConfiguration": {
            "mcp": {
                "openApiSchema": {
                    "inlinePayload": openapi_payload(servers_url),
                }
            }
        },
        "credentialProviderConfigurations": [
            {
                "credentialProviderType": "API_KEY",
                "credentialProvider": {
                    "apiKeyCredentialProvider": {
                        "providerArn": provider_arn,
                        "credentialLocation": "HEADER",
                        "credentialParameterName": API_KEY_HEADER,
                    }
                },
            }
        ],
    }


def harness_payload(role_arn: str, memory_arn: str, gateway_arn: str, discovery_url: str) -> dict:
    return {
        "harnessName": HARNESS_NAME,
        "executionRoleArn": role_arn,
        "model": {
            "bedrockModelConfig": {
                "modelId": MODEL_ID,
                "maxTokens": 1024,
                "temperature": 0.2,
                "apiFormat": "converse_stream",
            }
        },
        "systemPrompt": [{"text": SYSTEM_PROMPT}],
        "tools": [
            {
                "type": "agentcore_gateway",
                "name": "harbor_ops",
                "config": {"agentCoreGateway": {"gatewayArn": gateway_arn}},
            }
        ],
        "memory": {"agentCoreMemoryConfiguration": {"arn": memory_arn}},
        "maxIterations": 8,
        "maxTokens": 2048,
        "timeoutSeconds": 120,
        "authorizerConfiguration": {
            "customJWTAuthorizer": {
                "discoveryUrl": discovery_url,
                "allowedClients": [ALLOWED_CLIENT],
                "allowedAudience": [ALLOWED_AUDIENCE],
            }
        },
    }


def execution_role_trust(account_id: str, region: str) -> dict:
    return {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Effect": "Allow",
                "Principal": {"Service": "bedrock-agentcore.amazonaws.com"},
                "Action": "sts:AssumeRole",
                "Condition": {
                    "StringEquals": {"aws:SourceAccount": account_id},
                    "ArnLike": {
                        "aws:SourceArn": f"arn:aws:bedrock-agentcore:{region}:{account_id}:harness/*"
                    },
                },
            }
        ],
    }


def execution_role_policy(account_id: str, region: str) -> dict:
    model = MODEL_ID
    return {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Sid": "InvokePinnedModel",
                "Effect": "Allow",
                "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
                "Resource": [
                    f"arn:aws:bedrock:{region}:{account_id}:inference-profile/{model}",
                    f"arn:aws:bedrock:::foundation-model/{model.removeprefix('global.')}",
                ],
            },
            {
                "Sid": "HarborMemory",
                "Effect": "Allow",
                "Action": [
                    "bedrock-agentcore:CreateEvent",
                    "bedrock-agentcore:GetMemory",
                    "bedrock-agentcore:ListMemoryRecords",
                    "bedrock-agentcore:RetrieveMemoryRecords",
                    "bedrock-agentcore:GetEvent",
                ],
                "Resource": f"arn:aws:bedrock-agentcore:{region}:{account_id}:memory/{MEMORY_NAME}*",
            },
            {
                "Sid": "HarborGateway",
                "Effect": "Allow",
                "Action": ["bedrock-agentcore:InvokeGateway"],
                "Resource": f"arn:aws:bedrock-agentcore:{region}:{account_id}:gateway/{GATEWAY_NAME}*",
            },
        ],
    }


# Rules the studio enforces. On AWS they belong in an AgentCore Policy engine
# attached to the gateway. They are not submitted Cedar; write that with the
# policy workflow once the gateway id exists.
GATEWAY_POLICY = [
    {
        "effect": "permit",
        "principal": "role:planner",
        "action": "tools/call",
        "tools": ["get_berth", "list_tide_windows", "request_linehandler"],
    },
    {
        "effect": "permit",
        "principal": "role:auditor",
        "action": "tools/call",
        "tools": ["get_berth", "list_tide_windows"],
    },
    {
        "effect": "forbid",
        "principal": "role:auditor",
        "action": "tools/call",
        "tools": ["request_linehandler"],
        "reason": "Auditors can read berths and tides. They cannot queue a gang.",
    },
]


def public_view(discovery_url: str) -> dict:
    """Blueprint for the studio page. Credential values stay out."""
    return {
        "stack": "Amazon Bedrock AgentCore Harness",
        "loop": "Strands Agents, managed by the harness",
        "modelId": MODEL_ID,
        "region": REGION,
        "harness": {
            "name": HARNESS_NAME,
            "maxIterations": 8,
            "maxTokens": 2048,
            "timeoutSeconds": 120,
            "inbound": "CUSTOM_JWT",
        },
        "memory": {
            "name": MEMORY_NAME,
            "eventExpiryDays": 30,
            "strategies": ["SEMANTIC", "USER_PREFERENCE"],
            "namespaces": [
                "/operators/{actorId}/facts",
                "/operators/{actorId}/preferences",
            ],
        },
        "gateway": {
            "name": GATEWAY_NAME,
            "protocol": "MCP",
            "inbound": "CUSTOM_JWT",
            "outbound": {
                "type": "API_KEY",
                "provider": CREDENTIAL_PROVIDER_NAME,
                "location": "HEADER",
                "parameter": API_KEY_HEADER,
            },
            "policy": GATEWAY_POLICY,
        },
        "identity": {
            "inbound": {
                "authorizer": "customJWTAuthorizer",
                "discoveryUrl": discovery_url,
                "allowedClients": [ALLOWED_CLIENT],
                "allowedAudience": [ALLOWED_AUDIENCE],
            },
            "workload": "CreateGateway issues a workload identity for the gateway.",
            "outbound": "API key credential provider on the OpenAPI target. The key is not returned to the model.",
        },
        "observability": {
            "signals": ["traces", "logs", "service metrics"],
            "destination": "CloudWatch, after Transaction Search is enabled",
            "services": ["Harness", "Memory", "Gateway", "Identity"],
        },
    }
