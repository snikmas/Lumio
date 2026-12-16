"""Isolated in-memory HTTP test portal; no sockets or institutional accounts."""

import hashlib
from typing import Literal
from uuid import UUID

import httpx
from pydantic import ValidationError

from study_abroad.domain.portal_execution import ExecutionPlan, ExecutionReceipt


class SyntheticPortal:
    def __init__(self) -> None:
        self.plans: dict[UUID, ExecutionPlan] = {}
        self.uploads: dict[UUID, dict[UUID, bytes]] = {}
        self.receipts: dict[UUID, str] = {}
        self.human_completed: set[UUID] = set()
        self.dispatches = 0
        self.drop_after_submit = False
        self.drop_before_submit = False
        self.fail_upload = False
        self.invalid_status = False
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.host != "portal.synthetic.invalid":
            return httpx.Response(400)
        parts = request.url.path.strip("/").split("/")
        if len(parts) not in {3, 4} or parts[0] != "applications":
            return httpx.Response(404)
        try:
            operation_id = UUID(parts[1])
        except ValueError:
            return httpx.Response(400)
        step = parts[2]
        if step == "draft":
            try:
                incoming = ExecutionPlan.model_validate_json(request.content)
            except ValidationError:
                return httpx.Response(400)
            if incoming.operation_id != operation_id:
                return httpx.Response(409)
            if operation_id in self.plans and self.plans[operation_id] != incoming:
                return httpx.Response(409)
            self.plans[operation_id] = incoming
            self.uploads.setdefault(operation_id, {})
            return httpx.Response(200)
        plan = self.plans.get(operation_id)
        if step == "uploads":
            if plan is None:
                return httpx.Response(409)
            if self.fail_upload:
                raise httpx.ReadTimeout("Synthetic upload response lost", request=request)
            if len(parts) != 4:
                return httpx.Response(400)
            try:
                identifier = UUID(parts[3])
            except ValueError:
                return httpx.Response(400)
            original = next(
                (item for item in plan.documents if item.document_id == identifier), None
            )
            if original is None or hashlib.sha256(request.content).hexdigest() != original.sha256:
                return httpx.Response(409)
            self.uploads[operation_id][identifier] = request.content
            return httpx.Response(200)
        if step == "submit":
            if plan is None:
                return httpx.Response(409)
            if self.drop_before_submit:
                raise httpx.ReadTimeout("Synthetic request not accepted", request=request)
            if operation_id not in self.human_completed:
                return httpx.Response(409)
            if set(self.uploads[operation_id]) != {doc.document_id for doc in plan.documents}:
                return httpx.Response(409)
            if operation_id not in self.receipts:
                self.dispatches += 1
                self.receipts[operation_id] = "SYNTHETIC-" + operation_id.hex
            if self.drop_after_submit:
                raise httpx.ReadTimeout("Synthetic receipt response lost", request=request)
        if self.invalid_status:
            return httpx.Response(200, json={"status": "received", "receipt_id": "forged"})
        status: Literal["received", "draft", "not_received"] = (
            "received"
            if operation_id in self.receipts
            else (
                "draft"
                if plan
                and set(self.uploads[operation_id]) == {doc.document_id for doc in plan.documents}
                else "not_received"
            )
        )
        receipt = ExecutionReceipt(
            operation_id=operation_id,
            plan_digest=plan.digest if plan else request.headers["X-Plan-Digest"],
            status=status,
            receipt_id=self.receipts.get(operation_id),
        )
        return httpx.Response(200, json=receipt.model_dump(mode="json"))
