"""HTTP implementation of the isolated synthetic contract; never an institutional adapter."""

from uuid import UUID

import httpx
from pydantic import ValidationError

from study_abroad.application.portal_execution import PortalTransportError
from study_abroad.domain.portal_execution import ExecutionPlan, ExecutionReceipt


class SyntheticPortalHttpAdapter:
    """Caller supplies a transport. No default network client, credentials or live route."""

    def __init__(self, transport: httpx.BaseTransport) -> None:
        self.transport = transport

    def _request(
        self,
        plan: ExecutionPlan,
        method: str,
        suffix: str,
        *,
        content: bytes | None = None,
        payload: bytes | None = None,
    ) -> httpx.Response:
        url = f"{plan.destination}/applications/{plan.operation_id}{suffix}"
        try:
            with httpx.Client(
                transport=self.transport, follow_redirects=False, trust_env=False
            ) as client:
                response = client.request(
                    method,
                    url,
                    content=content if content is not None else payload,
                    headers={"X-Plan-Digest": plan.digest},
                    timeout=15,
                )
                response.raise_for_status()
                return response
        except httpx.HTTPError:
            raise PortalTransportError(
                "Synthetic portal transport could not confirm the outcome."
            ) from None

    def _receipt(self, plan: ExecutionPlan, response: httpx.Response) -> ExecutionReceipt:
        try:
            return ExecutionReceipt.model_validate_json(response.content)
        except ValidationError:
            raise PortalTransportError("Synthetic portal response was invalid.") from None

    def prepare(self, plan: ExecutionPlan, documents: dict[UUID, bytes]) -> ExecutionReceipt:
        self._request(plan, "PUT", "/draft", payload=plan.model_dump_json().encode())
        for original in plan.documents:
            self._request(
                plan,
                "PUT",
                f"/uploads/{original.document_id}",
                content=documents[original.document_id],
            )
        return self.reconcile(plan)

    def dispatch(self, plan: ExecutionPlan) -> ExecutionReceipt:
        return self._receipt(plan, self._request(plan, "POST", "/submit"))

    def reconcile(self, plan: ExecutionPlan) -> ExecutionReceipt:
        return self._receipt(plan, self._request(plan, "GET", "/status"))
