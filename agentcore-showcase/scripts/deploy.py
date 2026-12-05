"""Print, and optionally create, the Harbor AgentCore resources.

Dry-run is the default. `--execute` calls the control plane. The ops API key
is read from HARBOR_OPS_API_KEY and is never printed.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from harbor.blueprint import (  # noqa: E402
    CREDENTIAL_PROVIDER_NAME,
    execution_role_policy,
    execution_role_trust,
    gateway_payload,
    gateway_target_payload,
    harness_payload,
    memory_payload,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Deploy the Harbor AgentCore blueprint")
    parser.add_argument("--region", default=os.environ.get("AWS_REGION", "us-west-2"))
    parser.add_argument("--account-id", default=os.environ.get("AWS_ACCOUNT_ID", "000000000000"))
    parser.add_argument("--role-arn", default=os.environ.get("HARBOR_EXECUTION_ROLE_ARN", ""))
    parser.add_argument("--discovery-url", required=True, help="OIDC discovery URL for inbound JWT")
    parser.add_argument(
        "--ops-url",
        default=os.environ.get("HARBOR_OPS_URL", ""),
        help="Public URL of the deployed Harbor Ops API; injected as the OpenAPI servers URL. Required for --execute.",
    )
    parser.add_argument("--execute", action="store_true", help="Create the resources. Omit to print the plan.")
    args = parser.parse_args()

    role = args.role_arn or f"arn:aws:iam::{args.account_id}:role/HarborHarnessRole"
    plan = {
        "region": args.region,
        "trustPolicy": execution_role_trust(args.account_id, args.region),
        "executionPolicy": execution_role_policy(args.account_id, args.region),
        "memory": memory_payload(),
        "gateway": gateway_payload(role, args.discovery_url),
        "credentialProvider": {"name": CREDENTIAL_PROVIDER_NAME, "apiKey": "from HARBOR_OPS_API_KEY"},
        "opsEndpoint": args.ops_url or "(not set — pass --ops-url or set HARBOR_OPS_URL before --execute)",
        "harness": harness_payload(
            role,
            f"arn:aws:bedrock-agentcore:{args.region}:{args.account_id}:memory/HarborMemory",
            f"arn:aws:bedrock-agentcore:{args.region}:{args.account_id}:gateway/HarborGateway",
            args.discovery_url,
        ),
    }
    print(json.dumps(plan, indent=2))
    if not args.execute:
        print("\nDry run. Re-run with --execute to create these resources.", file=sys.stderr)
        return

    api_key = os.environ.get("HARBOR_OPS_API_KEY")
    if not api_key:
        raise SystemExit("Set HARBOR_OPS_API_KEY before --execute. The value is not read from the command line.")
    if not args.role_arn:
        raise SystemExit("Pass --role-arn for an existing harness execution role.")
    if not args.ops_url:
        raise SystemExit(
            "Pass --ops-url (or set HARBOR_OPS_URL) with the deployed Harbor Ops endpoint "
            "before --execute. The gateway target needs a servers URL to call."
        )

    import boto3

    control = boto3.client("bedrock-agentcore-control", region_name=args.region)
    memory = control.create_memory(**memory_payload())
    memory_arn = _wait(control.get_memory, {"memoryId": memory["memory"]["id"]}, "memory")
    provider = control.create_api_key_credential_provider(name=CREDENTIAL_PROVIDER_NAME, apiKey=api_key)
    gateway = control.create_gateway(**gateway_payload(args.role_arn, args.discovery_url))
    gateway_id = gateway["gatewayId"]
    # GetGateway exposes gatewayArn, not arn, so _wait must read the
    # resource-specific ARN field once the gateway is READY.
    _wait(control.get_gateway, {"gatewayIdentifier": gateway_id}, "gateway", arn_field="gatewayArn")
    control.create_gateway_target(
        gatewayIdentifier=gateway_id,
        **gateway_target_payload(provider["credentialProviderArn"], args.ops_url),
    )
    created = control.create_harness(**harness_payload(args.role_arn, memory_arn, gateway["gatewayArn"], args.discovery_url))
    _wait(control.get_harness, {"harnessId": created["harnessId"]}, "harness")
    print(json.dumps({"harnessId": created["harnessId"], "gatewayId": gateway_id}, indent=2))


def _wait(getter, params: dict, label: str, arn_field: str = "arn") -> str:
    """Wait until a resource is READY/ACTIVE, then return its ARN.

    Readiness and ARN extraction are separate concerns: most resources
    expose ``arn``, but GetGateway exposes ``gatewayArn``, so callers pass
    the field their resource uses instead of assuming one name.
    """
    for _ in range(60):
        current = getter(**params)
        resource = current.get(label) or current
        status = resource.get("status")
        if status in {"READY", "ACTIVE"}:
            return resource[arn_field]
        if status in {"CREATE_FAILED", "FAILED"}:
            raise SystemExit(f"{label} entered {status}: {resource.get('failureReason') or resource.get('statusReasons')}")
        time.sleep(5)
    raise SystemExit(f"{label} was not ready")


if __name__ == "__main__":
    main()
